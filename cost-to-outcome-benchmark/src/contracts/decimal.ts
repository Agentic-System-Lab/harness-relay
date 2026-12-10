/**
 * Exact rational arithmetic backed by BigInt.
 *
 * Spec §8.1 & §10.2 and Presentation §7.1 forbid floating-point rounding or
 * epsilon thresholds when comparing monetary costs, Pareto dominance, or
 * budget limits (C <= L). All authoritative comparisons use Rational and
 * convert to `number` only for display/charting.
 */

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x === 0n ? 1n : x;
}

export type DecimalString = string;

export class Rational {
  readonly num: bigint;
  readonly den: bigint;

  private constructor(num: bigint, den: bigint) {
    if (den === 0n) throw new Error('Division by zero in Rational');
    if (num === 0n) {
      this.num = 0n;
      this.den = 1n;
      return;
    }
    const sign = den < 0n ? -1n : 1n;
    const n = num * sign;
    const d = den * sign;
    const g = gcd(n, d);
    this.num = n / g;
    this.den = d / g;
  }

  static readonly ZERO = new Rational(0n, 1n);
  static readonly ONE = new Rational(1n, 1n);
  static readonly MILLION = new Rational(1_000_000n, 1n);

  static fromFraction(num: bigint | number, den: bigint | number = 1n): Rational {
    const n = typeof num === 'bigint' ? num : BigInt(Math.trunc(num));
    const d = typeof den === 'bigint' ? den : BigInt(Math.trunc(den));
    return new Rational(n, d);
  }

  static parse(value: string | number | bigint | Rational): Rational {
    if (value instanceof Rational) return value;
    if (typeof value === 'bigint') return new Rational(value, 1n);
    const raw = typeof value === 'number' ? String(value) : value.trim();
    if (!raw || raw === 'NaN' || raw === 'Infinity' || raw === '-Infinity') {
      throw new Error(`Invalid decimal value: "${value}"`);
    }
    if (raw.includes('/')) {
      const parts = raw.split('/');
      if (parts.length !== 2) throw new Error(`Invalid rational literal: "${value}"`);
      return new Rational(BigInt(parts[0].trim()), BigInt(parts[1].trim()));
    }
    const m = raw.match(/^([+-])?(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/);
    if (!m) throw new Error(`Invalid decimal string: "${value}"`);
    const sign = m[1] === '-' ? -1n : 1n;
    const intPart = m[2];
    const fracPart = m[3] ?? '';
    const exp = m[4] ? Number.parseInt(m[4], 10) : 0;
    const digits = BigInt(intPart + fracPart) * sign;
    const scale = exp - fracPart.length;
    if (scale >= 0) {
      return new Rational(digits * 10n ** BigInt(scale), 1n);
    }
    return new Rational(digits, 10n ** BigInt(-scale));
  }

  add(other: Rational): Rational {
    return new Rational(this.num * other.den + other.num * this.den, this.den * other.den);
  }

  sub(other: Rational): Rational {
    return new Rational(this.num * other.den - other.num * this.den, this.den * other.den);
  }

  mul(other: Rational): Rational {
    return new Rational(this.num * other.num, this.den * other.den);
  }

  div(other: Rational): Rational {
    if (other.num === 0n) throw new Error('Division by zero in Rational.div');
    return new Rational(this.num * other.den, this.den * other.num);
  }

  neg(): Rational {
    return new Rational(-this.num, this.den);
  }

  abs(): Rational {
    return this.num < 0n ? this.neg() : this;
  }

  cmp(other: Rational): -1 | 0 | 1 {
    const diff = this.num * other.den - other.num * this.den;
    if (diff < 0n) return -1;
    if (diff > 0n) return 1;
    return 0;
  }

  eq(other: Rational): boolean {
    return this.num === other.num && this.den === other.den;
  }

  lt(other: Rational): boolean {
    return this.cmp(other) < 0;
  }

  lte(other: Rational): boolean {
    return this.cmp(other) <= 0;
  }

  gt(other: Rational): boolean {
    return this.cmp(other) > 0;
  }

  gte(other: Rational): boolean {
    return this.cmp(other) >= 0;
  }

  isZero(): boolean {
    return this.num === 0n;
  }

  isNegative(): boolean {
    return this.num < 0n;
  }

  isPositive(): boolean {
    return this.num > 0n;
  }

  static min(a: Rational, b: Rational): Rational {
    return a.lte(b) ? a : b;
  }

  static max(a: Rational, b: Rational): Rational {
    return a.gte(b) ? a : b;
  }

  /**
   * Exact rational representation when denominator has prime factors other than 2 and 5,
   * or exact finite decimal string when terminating.
   */
  toExactString(): string {
    if (this.den === 1n) return this.num.toString();
    let d = this.den;
    let p2 = 0;
    let p5 = 0;
    while (d % 2n === 0n) {
      d /= 2n;
      p2++;
    }
    while (d % 5n === 0n) {
      d /= 5n;
      p5++;
    }
    if (d === 1n) {
      return this.toDecimalString(Math.max(p2, p5));
    }
    return `${this.num.toString()}/${this.den.toString()}`;
  }

  /** Decimal string rounded half-up to `maxDecimals` fractional digits (for display/wire decimal_string). */
  toDecimalString(maxDecimals = 12): DecimalString {
    const negative = this.num < 0n;
    const absNum = negative ? -this.num : this.num;
    const scale = 10n ** BigInt(maxDecimals);
    // Half-up rounding: floor((absNum * scale * 2 + den) / (2 * den))
    const scaled = (absNum * scale * 2n + this.den) / (2n * this.den);
    const intPart = scaled / scale;
    const fracPart = scaled % scale;
    const sign = negative && scaled !== 0n ? '-' : '';
    if (fracPart === 0n) return `${sign}${intPart.toString()}`;
    const fracStr = fracPart.toString().padStart(maxDecimals, '0').replace(/0+$/, '');
    return `${sign}${intPart.toString()}.${fracStr}`;
  }

  /** IEEE-754 number for charting and display only (never for dominance or budget comparisons). */
  toNumber(): number {
    if (this.num === 0n) return 0;
    return Number(this.toDecimalString(15));
  }
}

export function parseNonNegativeDecimal(input: string): Rational | null {
  try {
    const r = Rational.parse(input);
    if (r.isNegative()) return null;
    return r;
  } catch {
    return null;
  }
}

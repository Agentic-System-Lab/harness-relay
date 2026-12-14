/*
 * Deterministic L3 baseline checker for cloud-bound inputs (SPLIT §5.6, §6.1, §10).
 *
 * Pure, linear-time (no catastrophic backtracking on hostile inputs), and fail-closed:
 * returns ONLY `{ verdict: 'pass' | 'deny', categories }` — NEVER raw matched values.
 */
import { CLOUD_CHECK_CATEGORIES, type CheckVerdict, type CloudCheckCategory } from '../extensions/contracts';

const ALLOWED_CLOUD_CHECK_CATEGORIES = new Set<string>(CLOUD_CHECK_CATEGORIES);

export type BaselineCategory = 'credential' | 'national-id' | 'tax-id' | 'payment-card';

export interface BaselineResult {
  readonly verdict: 'pass' | 'deny';
  readonly categories: readonly BaselineCategory[];
}

// ---------------------------------------------------------------------------
// Taiwan National ID & New ARC (1 letter + 9 digits, official MOI checksum)
// ---------------------------------------------------------------------------

const TW_ID_LETTER: Readonly<Record<string, number>> = {
  A: 10,
  B: 11,
  C: 12,
  D: 13,
  E: 14,
  F: 15,
  G: 16,
  H: 17,
  I: 34,
  J: 18,
  K: 19,
  L: 20,
  M: 21,
  N: 22,
  O: 35,
  P: 23,
  Q: 24,
  R: 25,
  S: 26,
  T: 27,
  U: 28,
  V: 29,
  W: 32,
  X: 30,
  Y: 31,
  Z: 33,
};

const TW_ID_WEIGHTS = [8, 7, 6, 5, 4, 3, 2, 1, 1] as const;

/**
 * Validates a Taiwan National ID (2nd char `1` or `2`) or New ARC format (2nd char `8` or `9`)
 * using the official weighted mod-10 checksum.
 */
export function isValidTwNationalId(value: string): boolean {
  if (value.length !== 10) return false;
  const letterCode = TW_ID_LETTER[value[0]!];
  if (letterCode === undefined) return false;
  const second = value[1]!;
  if (second !== '1' && second !== '2' && second !== '8' && second !== '9') return false;

  let sum = Math.floor(letterCode / 10) + (letterCode % 10) * 9;
  for (let i = 0; i < 9; i++) {
    const code = value.charCodeAt(i + 1) - 48;
    if (code < 0 || code > 9) return false;
    sum += code * TW_ID_WEIGHTS[i]!;
  }
  return sum % 10 === 0;
}

// ---------------------------------------------------------------------------
// Taiwan Business Tax ID (統一編號, 8 digits, MOF mod-10 / mod-5 rules)
// ---------------------------------------------------------------------------

const TW_TAX_WEIGHTS = [1, 2, 1, 2, 1, 2, 4, 1] as const;

/**
 * Validates a Taiwan Business Tax ID (統一編號 / BAN, 8 digits) with the official `[1,2,1,2,1,2,4,1]`
 * digit-sum weights, supporting both the legacy mod-10 rule and the MOF 2023 mod-5 update
 * (including the 7th-digit `7` secondary checksum). Rejects all-zero `00000000`.
 */
export function isValidTwTaxId(value: string): boolean {
  if (value.length !== 8) return false;
  let sum = 0;
  let allZero = true;
  let seventh = 0;
  for (let i = 0; i < 8; i++) {
    const d = value.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (d !== 0) allZero = false;
    if (i === 6) seventh = d;
    const prod = d * TW_TAX_WEIGHTS[i]!;
    sum += Math.floor(prod / 10) + (prod % 10);
  }
  if (allZero) return false;
  // Every multiple of 10 is also a multiple of 5; the 7th-digit `7` rule allows (sum + 1) % 5 === 0.
  return sum % 5 === 0 || (seventh === 7 && (sum + 1) % 5 === 0);
}

// ---------------------------------------------------------------------------
// Payment card Luhn validator (13–19 digits)
// ---------------------------------------------------------------------------

/** Validates a 13–19 digit payment card number using the Luhn mod-10 checksum. */
export function isValidLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  let allZero = true;
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = digits.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (d !== 0) allZero = false;
    let add = d;
    if (dbl) {
      add = d * 2;
      if (add > 9) add -= 9;
    }
    sum += add;
    dbl = !dbl;
  }
  return !allZero && sum % 10 === 0;
}

// ---------------------------------------------------------------------------
// Linear-time character helpers & scanners
// ---------------------------------------------------------------------------

function isDigit(c: number): boolean {
  return c >= 48 && c <= 57;
}

function isUpper(c: number): boolean {
  return c >= 65 && c <= 90;
}

function isLower(c: number): boolean {
  return c >= 97 && c <= 122;
}

function isWordChar(c: number): boolean {
  return isDigit(c) || isUpper(c) || isLower(c) || c === 95; // _
}

function isTokenBodyChar(c: number): boolean {
  // [A-Za-z0-9._~+/-]
  return isWordChar(c) || c === 46 || c === 126 || c === 43 || c === 47 || c === 45;
}

function isHexChar(c: number): boolean {
  return isDigit(c) || (c >= 65 && c <= 70) || (c >= 97 && c <= 102);
}

function isBase64UrlSegment(s: string, minLen: number): boolean {
  if (s.length < minLen) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (!isWordChar(c) && c !== 45) return false;
  }
  return true;
}

function isJwtToken(tok: string): boolean {
  if (!tok.startsWith('eyJ')) return false;
  const dot1 = tok.indexOf('.');
  if (dot1 < 8) return false;
  const dot2 = tok.indexOf('.', dot1 + 1);
  if (dot2 < dot1 + 9) return false;
  if (tok.indexOf('.', dot2 + 1) !== -1) return false;
  const p1 = tok.slice(0, dot1);
  const p2 = tok.slice(dot1 + 1, dot2);
  const p3 = tok.slice(dot2 + 1);
  return p2.startsWith('eyJ') && isBase64UrlSegment(p1, 8) && isBase64UrlSegment(p2, 8) && isBase64UrlSegment(p3, 8);
}

function isUuid(tok: string): boolean {
  if (tok.length !== 36) return false;
  for (let i = 0; i < 36; i++) {
    const c = tok.charCodeAt(i);
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      if (c !== 45) return false;
    } else if (!isHexChar(c)) {
      return false;
    }
  }
  return true;
}

function allIn(s: string, start: number, allowUnderscore: boolean, allowDash: boolean): boolean {
  for (let i = start; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (isDigit(c) || isUpper(c) || isLower(c)) continue;
    if (allowUnderscore && c === 95) continue;
    if (allowDash && c === 45) continue;
    return false;
  }
  return true;
}

function hasKnownKeyPrefix(tok: string): boolean {
  // OpenAI / Anthropic / project keys: sk-..., sk-ant-..., sk-proj-...
  if (tok.startsWith('sk-') && tok.length >= 19 && allIn(tok, 3, true, true)) return true;
  // GitHub classic & fine-grained PATs
  if (
    (tok.startsWith('ghp_') || tok.startsWith('gho_') || tok.startsWith('ghu_') || tok.startsWith('ghs_') || tok.startsWith('ghr_')) &&
    tok.length >= 24 &&
    allIn(tok, 4, false, false)
  ) {
    return true;
  }
  if (tok.startsWith('github_pat_') && tok.length >= 31 && allIn(tok, 11, true, false)) return true;
  // AWS access key IDs
  if ((tok.startsWith('AKIA') || tok.startsWith('ASIA')) && tok.length === 20) {
    let ok = true;
    for (let i = 4; i < 20; i++) {
      const c = tok.charCodeAt(i);
      if (!isDigit(c) && !isUpper(c)) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  // Slack tokens
  if (
    (tok.startsWith('xoxb-') || tok.startsWith('xoxp-') || tok.startsWith('xoxa-') || tok.startsWith('xoxr-') || tok.startsWith('xoxs-')) &&
    tok.length >= 15 &&
    allIn(tok, 5, false, true)
  ) {
    return true;
  }
  // Google API keys
  if (tok.startsWith('AIza') && tok.length >= 34 && allIn(tok, 4, true, true)) return true;
  // GitLab / npm / xAI tokens
  if (tok.startsWith('glpat-') && tok.length >= 26 && allIn(tok, 6, true, true)) return true;
  if (tok.startsWith('npm_') && tok.length >= 34 && allIn(tok, 4, false, false)) return true;
  if (tok.startsWith('xai-') && tok.length >= 24 && allIn(tok, 4, true, true)) return true;
  return false;
}

const ASCII_COUNTS = new Int32Array(128);

function isHighEntropySecret(tok: string, afterUrlScheme: boolean): boolean {
  if (afterUrlScheme) return false;
  if (tok.length < 24 || tok.length > 256) return false;
  if (tok.startsWith('/') || tok.startsWith('./') || tok.startsWith('../') || tok.startsWith('//')) return false;
  if (isUuid(tok)) return false;

  let upper = 0;
  let lower = 0;
  let digits = 0;
  ASCII_COUNTS.fill(0);

  for (let i = 0; i < tok.length; i++) {
    const c = tok.charCodeAt(i);
    if (c >= 128) return false;
    ASCII_COUNTS[c] = ASCII_COUNTS[c]! + 1;
    if (isUpper(c)) upper++;
    else if (isLower(c)) lower++;
    else if (isDigit(c)) digits++;
  }

  if (upper < 2 || lower < 2 || digits < 2) return false;

  let entropy = 0;
  const len = tok.length;
  for (let c = 0; c < 128; c++) {
    const count = ASCII_COUNTS[c]!;
    if (count > 0) {
      const p = count / len;
      entropy -= p * Math.log2(p);
    }
  }

  return entropy >= 4.3 || (digits >= 4 && entropy >= 3.9);
}

function hasPemPrivateKey(text: string): boolean {
  const marker = '-----BEGIN ';
  let pos = 0;
  while (pos < text.length) {
    const idx = text.indexOf(marker, pos);
    if (idx === -1) return false;
    const after = idx + marker.length;
    const end = text.indexOf('-----', after);
    if (end !== -1 && end - after <= 48) {
      const label = text.slice(after, end);
      if (label.endsWith('PRIVATE KEY') || label.endsWith('PRIVATE KEY BLOCK')) {
        let validLabel = true;
        for (let i = 0; i < label.length; i++) {
          const c = label.charCodeAt(i);
          if (!isUpper(c) && c !== 32) {
            validLabel = false;
            break;
          }
        }
        if (validLabel) return true;
      }
    }
    pos = after;
  }
  return false;
}

function hasCredential(text: string): boolean {
  if (hasPemPrivateKey(text)) return true;

  let prevWasBearer = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    if (!isTokenBodyChar(text.charCodeAt(i))) {
      // Only horizontal whitespace preserves `Bearer <token>` adjacency.
      const c = text.charCodeAt(i);
      if (c !== 32 && c !== 9) prevWasBearer = false;
      i++;
      continue;
    }

    const start = i;
    while (i < n && isTokenBodyChar(text.charCodeAt(i))) i++;
    // Include up to two trailing `=` base64 padding chars.
    let eqs = 0;
    while (i < n && eqs < 2 && text.charCodeAt(i) === 61) {
      i++;
      eqs++;
    }

    // Trim trailing sentence punctuation (`.`).
    let end = i;
    while (end > start && text.charCodeAt(end - 1) === 46) end--;
    const tok = text.slice(start, end);
    if (!tok) {
      prevWasBearer = false;
      continue;
    }

    const afterUrlScheme = start >= 3 && text.slice(start - 3, start) === '://';

    if (prevWasBearer) {
      if (isJwtToken(tok) || (tok.length >= 20 && !afterUrlScheme)) return true;
    }

    if (hasKnownKeyPrefix(tok) || isJwtToken(tok) || isHighEntropySecret(tok, afterUrlScheme)) {
      return true;
    }

    // Also inspect `/`-separated segments so credentials embedded in URL paths or slash-prefixed strings
    // (e.g. `https://api.example.com/sk-ant-api03-...` or `foo/sk-1234567890...`) cannot bypass token detection.
    if (tok.includes('/')) {
      const segments = tok.split('/');
      const firstIdx = afterUrlScheme ? 1 : 0;
      for (let s = firstIdx; s < segments.length; s++) {
        const seg = segments[s]!;
        if (!seg) continue;
        if (hasKnownKeyPrefix(seg) || isJwtToken(seg) || isHighEntropySecret(seg, false)) {
          return true;
        }
      }
    }

    prevWasBearer = tok.length === 6 && tok.toLowerCase() === 'bearer';
  }
  return false;
}

function hasTwNationalId(text: string): boolean {
  const n = text.length;
  for (let i = 0; i <= n - 10; i++) {
    const c = text.charCodeAt(i);
    if (!isUpper(c) && !isLower(c)) continue;
    if (i > 0 && isWordChar(text.charCodeAt(i - 1))) continue;
    const second = text.charCodeAt(i + 1);
    if (second !== 49 && second !== 50 && second !== 56 && second !== 57) continue; // 1, 2, 8, 9
    if (i + 10 < n && isWordChar(text.charCodeAt(i + 10))) continue;
    const candidate = isLower(c) ? String.fromCharCode(c - 32) + text.slice(i + 1, i + 10) : text.slice(i, i + 10);
    if (isValidTwNationalId(candidate)) return true;
  }
  return false;
}

const TAX_LABEL_ZH = ['統編', '統一編號', '營利事業統一編號', '稅籍編號'] as const;
const TAX_LABEL_EN = ['tax id', 'tax-id', 'tax_id', 'taxid', 'ubn', 'ban', 'vat', 'gui'] as const;

function hasTaxIdContext(text: string, digitStart: number): boolean {
  const windowStart = Math.max(0, digitStart - 32);
  let lineStart = windowStart;
  for (let k = digitStart - 1; k >= windowStart; k--) {
    const c = text.charCodeAt(k);
    if (c === 10 || c === 13) {
      lineStart = k + 1;
      break;
    }
  }
  const before = text.slice(lineStart, digitStart);
  for (const zh of TAX_LABEL_ZH) {
    if (before.includes(zh)) return true;
  }
  const lower = before.toLowerCase();
  for (const en of TAX_LABEL_EN) {
    let at = lower.indexOf(en);
    while (at !== -1) {
      const leftOk = at === 0 || !isWordChar(lower.charCodeAt(at - 1));
      const rightIdx = at + en.length;
      const rightOk = rightIdx >= lower.length || !isWordChar(lower.charCodeAt(rightIdx));
      if (leftOk && rightOk) return true;
      at = lower.indexOf(en, at + 1);
    }
  }
  return false;
}

function hasTwTaxId(text: string): boolean {
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (!isDigit(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    while (i < n && isDigit(text.charCodeAt(i))) i++;
    if (i - start !== 8) continue;
    const leftOk = start === 0 || !isWordChar(text.charCodeAt(start - 1));
    const rightOk = i === n || !isWordChar(text.charCodeAt(i));
    if (!leftOk || !rightOk) continue;
    if (hasTaxIdContext(text, start) && isValidTwTaxId(text.slice(start, i))) return true;
  }
  return false;
}

function hasPaymentCard(text: string): boolean {
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (!isDigit(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    const leftBlocked = start > 0 && isWordChar(text.charCodeAt(start - 1));
    let digits = '';
    let sepChar = 0;
    let mixedSep = false;
    let lastDigitEnd = start;

    while (i < n) {
      const c = text.charCodeAt(i);
      if (isDigit(c)) {
        if (digits.length <= 20) digits += text[i]!;
        i++;
        lastDigitEnd = i;
      } else if ((c === 32 || c === 45) && i + 1 < n && isDigit(text.charCodeAt(i + 1))) {
        if (sepChar === 0) sepChar = c;
        else if (sepChar !== c) mixedSep = true;
        i++;
      } else {
        break;
      }
    }

    const rightBlocked = lastDigitEnd < n && isWordChar(text.charCodeAt(lastDigitEnd));
    if (!leftBlocked && !rightBlocked && !mixedSep && digits.length >= 13 && digits.length <= 19) {
      if (isValidLuhn(digits)) return true;
    }
  }
  return false;
}

/**
 * Runs deterministic L3 baseline checks on cloud-bound text.
 * Pure, linear-time, and never includes matched values in the returned result.
 */
export function checkBaseline(text: string): BaselineResult {
  const categories: BaselineCategory[] = [];
  if (hasCredential(text)) categories.push('credential');
  if (hasTwNationalId(text)) categories.push('national-id');
  if (hasTwTaxId(text)) categories.push('tax-id');
  if (hasPaymentCard(text)) categories.push('payment-card');
  if (categories.length > 0) {
    return { verdict: 'deny', categories };
  }
  return { verdict: 'pass', categories: [] };
}

// ---------------------------------------------------------------------------
// Cloud send gate composition (modelled in `bend/privacy.bend`, `cloud_send_allowed`)
// ---------------------------------------------------------------------------

export interface CloudSendDecisionInput {
  readonly capabilityReady: boolean;
  readonly baseline: BaselineResult;
  readonly checkerVerdict: CheckVerdict | 'error' | undefined;
}

export interface CloudSendDecision {
  readonly allowed: boolean;
  readonly categories: readonly CloudCheckCategory[];
}

/**
 * Decides whether a cloud-workspace input may leave this computer (SPLIT §5.6).
 * Allowed ONLY when the `local-first.cloud-bridge` capability is ready AND the core baseline check
 * passes AND the in-enclave `CloudInputChecker` explicitly returns `{ verdict: 'pass' }`.
 */
export function evaluateCloudSend(input: CloudSendDecisionInput): CloudSendDecision {
  if (!input.capabilityReady) {
    return { allowed: false, categories: ['checker-error'] };
  }
  if (input.baseline.verdict !== 'pass') {
    return { allowed: false, categories: [...input.baseline.categories] };
  }
  if (!input.checkerVerdict || input.checkerVerdict === 'error' || typeof input.checkerVerdict !== 'object') {
    return { allowed: false, categories: ['checker-error'] };
  }
  if (input.checkerVerdict.verdict !== 'pass') {
    const raw = (input.checkerVerdict as { categories?: unknown }).categories;
    if (!Array.isArray(raw)) {
      return { allowed: false, categories: ['checker-error'] };
    }
    const safe: CloudCheckCategory[] = [];
    for (const item of raw) {
      if (typeof item === 'string' && ALLOWED_CLOUD_CHECK_CATEGORIES.has(item)) {
        const cat = item as CloudCheckCategory;
        if (!safe.includes(cat)) safe.push(cat);
      }
    }
    return { allowed: false, categories: safe.length > 0 ? safe : ['checker-error'] };
  }
  return { allowed: true, categories: [] };
}

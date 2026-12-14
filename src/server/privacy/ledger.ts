/*
 * Minimal append-only privacy egress ledger (HYB §3.5; SPLIT §6.1, §8.3, §10).
 *
 * Records ONLY metadata and an HMAC-SHA256 payload fingerprint:
 *   `{ at, channel, decision, bytes, payloadHmac, categories? }`
 * Raw payload text or matched secret/PII values are NEVER stored and are actively rejected if present.
 */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export type LedgerDecision = 'allow' | 'deny';

export interface PrivacyLedgerEntry {
  readonly at: number;
  readonly channel: string;
  readonly decision: LedgerDecision;
  readonly bytes: number;
  readonly payloadHmac: string;
  readonly categories?: readonly string[];
}

export interface PrivacyLedgerRecordInput {
  readonly channel: string;
  readonly decision: LedgerDecision;
  /** Ephemeral payload used solely to compute `bytes` and `payloadHmac`; never persisted. */
  readonly payload: string | Uint8Array;
  readonly categories?: readonly string[];
  readonly at?: number;
}

export interface PrivacyLedgerOptions {
  /** HMAC-SHA256 key (at least 16 bytes). Defaults to an ephemeral 32-byte key when omitted. */
  readonly hmacKey?: string | Uint8Array;
  /** Optional append-only JSONL backing file path (created with mode 0600). */
  readonly filePath?: string;
}

const ALLOWED_ENTRY_KEYS = new Set(['at', 'channel', 'decision', 'bytes', 'payloadHmac', 'categories']);
const ALLOWED_INPUT_KEYS = new Set(['channel', 'decision', 'payload', 'categories', 'at']);
const HEX_SHA256_RE = /^[0-9a-f]{64}$/;

function toBytes(payload: string | Uint8Array): Buffer {
  return typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);
}

/** Validates that a parsed or supplied entry conforms strictly to the minimal schema with no raw payload fields. */
export function isValidLedgerEntry(value: unknown): value is PrivacyLedgerEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const obj = value as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_ENTRY_KEYS.has(key)) return false;
  }
  if (typeof obj.at !== 'number' || !Number.isFinite(obj.at) || obj.at < 0) return false;
  if (typeof obj.channel !== 'string' || !obj.channel.trim()) return false;
  if (obj.decision !== 'allow' && obj.decision !== 'deny') return false;
  if (typeof obj.bytes !== 'number' || !Number.isInteger(obj.bytes) || obj.bytes < 0) return false;
  if (typeof obj.payloadHmac !== 'string' || !HEX_SHA256_RE.test(obj.payloadHmac)) return false;
  if (obj.categories !== undefined) {
    if (!Array.isArray(obj.categories) || !obj.categories.every((c) => typeof c === 'string' && c.length > 0)) {
      return false;
    }
  }
  return true;
}

export class PrivacyLedger {
  private readonly key: Buffer;
  private readonly filePath?: string;
  private readonly memory: PrivacyLedgerEntry[] = [];

  constructor(options: PrivacyLedgerOptions = {}) {
    if (options.hmacKey !== undefined) {
      const k = toBytes(options.hmacKey);
      if (k.length < 16) throw new Error('PrivacyLedger hmacKey must be at least 16 bytes');
      this.key = k;
    } else {
      this.key = randomBytes(32);
    }
    this.filePath = options.filePath;
    if (this.filePath) {
      mkdirSync(dirname(this.filePath), { recursive: true, mode: 0o700 });
    }
  }

  /** Computes the HMAC-SHA256 hex digest of a payload under this ledger's key. */
  hmac(payload: string | Uint8Array): string {
    return createHmac('sha256', this.key).update(toBytes(payload)).digest('hex');
  }

  /** Appends a minimal ledger record. Throws if unexpected fields (such as raw content keys) are provided. */
  record(input: PrivacyLedgerRecordInput): PrivacyLedgerEntry {
    for (const key of Object.keys(input as unknown as Record<string, unknown>)) {
      if (!ALLOWED_INPUT_KEYS.has(key)) {
        throw new Error(`PrivacyLedger rejects disallowed field "${key}"`);
      }
    }
    const channel = input.channel?.trim();
    if (!channel) throw new Error('PrivacyLedger requires a non-empty channel');
    if (input.decision !== 'allow' && input.decision !== 'deny') {
      throw new Error(`PrivacyLedger invalid decision "${String(input.decision)}"`);
    }

    const buf = toBytes(input.payload);
    const categories = input.categories?.length ? Object.freeze([...new Set(input.categories)]) : undefined;
    const entry: PrivacyLedgerEntry = Object.freeze({
      at: input.at ?? Date.now(),
      channel,
      decision: input.decision,
      bytes: buf.length,
      payloadHmac: this.hmac(buf),
      ...(categories ? { categories } : {}),
    });

    if (!isValidLedgerEntry(entry)) {
      throw new Error('PrivacyLedger entry failed schema validation');
    }

    if (this.filePath) {
      appendFileSync(this.filePath, `${JSON.stringify(entry)}\n`, { encoding: 'utf8', mode: 0o600 });
    } else {
      this.memory.push(entry);
    }
    return entry;
  }

  /** Reads all entries in append order. Rejects any line that contains disallowed/raw payload fields. */
  entries(): readonly PrivacyLedgerEntry[] {
    if (!this.filePath) return [...this.memory];
    if (!existsSync(this.filePath)) return [];
    const content = readFileSync(this.filePath, 'utf8');
    const out: PrivacyLedgerEntry[] = [];
    for (const line of content.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw new Error('PrivacyLedger contains corrupted JSONL line');
      }
      if (!isValidLedgerEntry(parsed)) {
        throw new Error('PrivacyLedger entry violates minimal schema (possible raw payload field)');
      }
      out.push(Object.freeze(parsed));
    }
    return out;
  }

  /** Verifies that `payload` matches an entry's recorded byte length and HMAC-SHA256 in constant time. */
  verifyPayload(entry: PrivacyLedgerEntry, payload: string | Uint8Array): boolean {
    if (!isValidLedgerEntry(entry)) return false;
    const buf = toBytes(payload);
    if (buf.length !== entry.bytes) return false;
    const expected = this.hmac(buf);
    return timingSafeEqual(Buffer.from(entry.payloadHmac, 'utf8'), Buffer.from(expected, 'utf8'));
  }
}

/*
 * Digest-bound approval for controlled exports and bridge sends (SPLIT §6.1, §8.3, §10).
 *
 * Every user approval is cryptographically bound to the exact `(payload, destination, mode)` triple
 * via SHA-256 and carries a finite expiry. Verification fails closed if the approval has expired or
 * if the destination, mode, or payload changed by even one byte. Modelled in `bend/privacy.bend`
 * (`approval_valid`).
 */
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';

export interface ApprovalBinding {
  readonly payload: string;
  readonly destination: string;
  readonly mode: string;
}

export interface DigestApproval {
  readonly id: string;
  readonly digest: string;
  readonly destination: string;
  readonly mode: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export type ApprovalFailureReason = 'expired' | 'destination-mismatch' | 'mode-mismatch' | 'digest-mismatch';

export type ApprovalVerifyResult = { readonly ok: true } | { readonly ok: false; readonly reason: ApprovalFailureReason };

export interface IssueApprovalOptions {
  /** Time-to-live in milliseconds (default: 5 minutes). Must be positive. */
  readonly ttlMs?: number;
  /** Issuance timestamp in ms since epoch (default: `Date.now()`). */
  readonly now?: number;
  /** Optional explicit approval ID (default: random UUID). */
  readonly id?: string;
}

const DEFAULT_APPROVAL_TTL_MS = 5 * 60_000;
/** Hard upper bound on digest-bound M3 approval lifetime (30 minutes). */
export const MAX_APPROVAL_TTL_MS = 30 * 60_000;
const DIGEST_DOMAIN = 'harness-relay:privacy-approval:v1';

/**
 * Computes a domain-separated, length-prefixed SHA-256 digest binding `(payload, destination, mode)`.
 */
export function approvalDigest(binding: ApprovalBinding): string {
  const hash = createHash('sha256');
  const writePart = (value: string) => {
    const bytes = Buffer.from(value, 'utf8');
    hash.update(String(bytes.length), 'ascii');
    hash.update(':', 'ascii');
    hash.update(bytes);
    hash.update('\0', 'ascii');
  };
  hash.update(DIGEST_DOMAIN, 'ascii');
  hash.update('\0', 'ascii');
  writePart(binding.mode);
  writePart(binding.destination);
  writePart(binding.payload);
  return hash.digest('hex');
}

/** Issues a digest-bound approval record without retaining the raw payload. */
export function issueApproval(binding: ApprovalBinding, options: IssueApprovalOptions = {}): DigestApproval {
  const ttlMs = options.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > MAX_APPROVAL_TTL_MS) {
    throw new Error(`Approval ttlMs must be a positive finite number at most ${MAX_APPROVAL_TTL_MS} ms`);
  }
  const issuedAt = options.now ?? Date.now();
  return Object.freeze({
    id: options.id ?? randomUUID(),
    digest: approvalDigest(binding),
    destination: binding.destination,
    mode: binding.mode,
    issuedAt,
    expiresAt: issuedAt + ttlMs,
  });
}

function equalHexConstantTime(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Verifies a digest-bound approval against the actual `(payload, destination, mode)` being sent.
 * Fails closed on expiry, clock rollback before issuance, destination/mode mismatch, or payload tampering.
 */
export function verifyApproval(approval: DigestApproval, binding: ApprovalBinding, now: number = Date.now()): ApprovalVerifyResult {
  if (
    !Number.isFinite(now) ||
    !Number.isFinite(approval.issuedAt) ||
    !Number.isFinite(approval.expiresAt) ||
    approval.expiresAt <= approval.issuedAt ||
    now < approval.issuedAt ||
    now >= approval.expiresAt
  ) {
    return { ok: false, reason: 'expired' };
  }
  if (approval.destination !== binding.destination) {
    return { ok: false, reason: 'destination-mismatch' };
  }
  if (approval.mode !== binding.mode) {
    return { ok: false, reason: 'mode-mismatch' };
  }
  const expected = approvalDigest(binding);
  if (!equalHexConstantTime(approval.digest, expected)) {
    return { ok: false, reason: 'digest-mismatch' };
  }
  return { ok: true };
}

/*
 * PA-13 online and air-gapped license activation channel (SPLIT §6.1; LIC §4.1, §10 PA-13).
 *
 * Strictly enforces:
 * - Pinned licensing origin (`ACTIVATION_HOST`) — never user-overridable.
 * - Exact 5-key allowlisted JSON payload (`ACTIVATION_KEYS`): missing or extra keys fail closed.
 * - Must execute outside any private turn, with zero query parameters, zero cookies, and zero
 *   workspace headers, and with redirects disabled (`redirect: 'error'`).
 * - Minimal ledger recording (HMAC fingerprint + byte length only — NEVER stores `activation_code`).
 * - Identical 5-key schema for air-gapped offline activation request files.
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`.
 */
import { PrivacyRefusal } from './channels';
import type { PrivacyLedger } from './ledger';

/** Pinned licensing service origin (PA-13). Never overridden by env or user configuration. */
export const ACTIVATION_HOST = 'https://license.harnessrelay.app';
/** Pinned licensing activation endpoint pathname (PA-13). */
export const ACTIVATION_PATH = '/v1/activate';
/** Maximum UTF-8 byte length for each individual activation payload string field. */
export const ACTIVATION_FIELD_MAX_BYTES = 256;

/** Exact 5-key allowlist for online and air-gapped license activation payloads (PA-13). */
export const ACTIVATION_KEYS = ['activation_code', 'install_public_key', 'pop_signature', 'product', 'kid'] as const;

export type ActivationKey = (typeof ACTIVATION_KEYS)[number];

export interface ActivationPayload {
  readonly activation_code: string;
  readonly install_public_key: string;
  readonly pop_signature: string;
  readonly product: string;
  readonly kid: string;
}

export interface ActivationContext {
  readonly inPrivateTurn: boolean;
  readonly url: string;
  readonly hasQuery: boolean;
  readonly hasCookie: boolean;
  readonly hasWorkspaceHeader: boolean;
}

export interface BuildActivationRequestContext {
  readonly inPrivateTurn: boolean;
  readonly ledger?: PrivacyLedger;
  /** Optional explicit URL override tested against `ACTIVATION_HOST` (defaults to `${ACTIVATION_HOST}/v1/activate`). */
  readonly url?: string;
  readonly hasQuery?: boolean;
  readonly hasCookie?: boolean;
  readonly hasWorkspaceHeader?: boolean;
}

export interface ActivationRequest {
  readonly url: string;
  readonly method: 'POST';
  readonly redirect: 'error';
  readonly headers: { readonly 'Content-Type': 'application/json' };
  readonly body: string;
}

const ACTIVATION_KEY_SET = new Set<string>(ACTIVATION_KEYS);
const DEFAULT_ACTIVATION_URL = `${ACTIVATION_HOST}${ACTIVATION_PATH}`;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function safePayloadForHmac(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

/**
 * Strictly validates an activation payload against the exact 5-key PA-13 schema.
 * Rejects any missing key, extra key, non-plain object, or blank value with `PrivacyRefusal`.
 */
export function validateActivationPayload(raw: unknown): ActivationPayload {
  if (!isPlainObject(raw)) {
    throw new PrivacyRefusal('activation', 'Activation payload must be a plain JSON object');
  }

  const keys = Object.keys(raw);
  for (const key of keys) {
    if (!ACTIVATION_KEY_SET.has(key)) {
      throw new PrivacyRefusal('activation', `Activation payload contains disallowed key "${key}"`);
    }
  }

  const validated = {} as Record<ActivationKey, string>;
  for (const key of ACTIVATION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) {
      throw new PrivacyRefusal('activation', `Activation payload is missing required key "${key}"`);
    }
    const value = raw[key];
    if (typeof value !== 'string' || !value.trim()) {
      throw new PrivacyRefusal('activation', `Activation payload field "${key}" must be a non-empty string`);
    }
    const trimmed = value.trim();
    if (Buffer.byteLength(trimmed, 'utf8') > ACTIVATION_FIELD_MAX_BYTES) {
      throw new PrivacyRefusal(
        'activation',
        `Activation payload field "${key}" exceeds maximum length of ${ACTIVATION_FIELD_MAX_BYTES} bytes`,
      );
    }
    validated[key] = trimmed;
  }

  if (keys.length !== ACTIVATION_KEYS.length) {
    throw new PrivacyRefusal('activation', `Activation payload must contain exactly ${ACTIVATION_KEYS.length} keys`);
  }

  return Object.freeze(validated) as ActivationPayload;
}

/**
 * Enforces PA-13 transport and context invariants (modelled in `bend/privacy.bend`,
 * `activation_request_valid`):
 * - Must run outside any private turn (`!inPrivateTurn`)
 * - Destination origin must equal `ACTIVATION_HOST` (no credentials, no hash)
 * - Zero query parameters, zero cookies, zero workspace headers
 */
export function validateActivationContext(ctx: ActivationContext): void {
  if (ctx.inPrivateTurn) {
    throw new PrivacyRefusal('activation', 'License activation is forbidden during a private turn');
  }
  let parsed: URL;
  try {
    parsed = new URL(ctx.url);
  } catch {
    throw new PrivacyRefusal('activation', 'Activation URL is invalid');
  }
  if (
    parsed.origin !== ACTIVATION_HOST ||
    parsed.pathname !== ACTIVATION_PATH ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.hash !== '' ||
    ctx.url.includes('#')
  ) {
    throw new PrivacyRefusal('activation', `Activation destination must be pinned to ${DEFAULT_ACTIVATION_URL}`);
  }
  if (ctx.hasQuery || parsed.search !== '' || ctx.url.includes('?')) {
    throw new PrivacyRefusal('activation', 'Activation requests must not carry query parameters');
  }
  if (ctx.hasCookie) {
    throw new PrivacyRefusal('activation', 'Activation requests must not carry cookies');
  }
  if (ctx.hasWorkspaceHeader) {
    throw new PrivacyRefusal('activation', 'Activation requests must not carry workspace headers');
  }
}

/**
 * Validates payload & PA-13 context, builds the strict activation HTTP request (`redirect: 'error'`),
 * and records an HMAC-only entry in `ledger` when supplied (never logging raw `activation_code`).
 */
export function buildActivationRequest(payload: unknown, ctx: BuildActivationRequestContext): ActivationRequest {
  const url = ctx.url ?? DEFAULT_ACTIVATION_URL;
  const checkCtx: ActivationContext = {
    inPrivateTurn: ctx.inPrivateTurn,
    url,
    hasQuery: ctx.hasQuery ?? false,
    hasCookie: ctx.hasCookie ?? false,
    hasWorkspaceHeader: ctx.hasWorkspaceHeader ?? false,
  };

  try {
    validateActivationContext(checkCtx);
    const validPayload = validateActivationPayload(payload);
    const body = JSON.stringify(validPayload);
    ctx.ledger?.record({ channel: 'activation', decision: 'allow', payload: body });
    return Object.freeze({
      url,
      method: 'POST',
      redirect: 'error',
      headers: Object.freeze({ 'Content-Type': 'application/json' }),
      body,
    });
  } catch (err) {
    ctx.ledger?.record({ channel: 'activation', decision: 'deny', payload: safePayloadForHmac(payload) });
    throw err;
  }
}

/** Serializes an air-gapped activation request file after validating the exact 5-key PA-13 schema. */
export function buildAirGappedActivationFile(payload: unknown): string {
  const valid = validateActivationPayload(payload);
  return `${JSON.stringify(valid, null, 2)}\n`;
}

/** Parses and strictly validates an air-gapped activation request file against the exact 5-key PA-13 schema. */
export function parseAirGappedActivationFile(json: string): ActivationPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new PrivacyRefusal('activation', 'Air-gapped activation file is not valid JSON');
  }
  return validateActivationPayload(parsed);
}

/*
 * Dedicated sealed listener contract & closed operation allowlist (SPLIT §5.4, §8.3, §10 — Core PR C4).
 *
 * - Enforces a strict Content-Security-Policy (`SEALED_CSP`) for sealed UI responses.
 * - Requires the sealed listener to bind ONLY to loopback (`127.0.0.1`, `::1`, `[::1]`, `localhost`) on a
 *   valid port strictly distinct from the main listener's port (`validateSealedBind`).
 * - Rejects any reverse-proxy or Tailscale forwarding headers (`hasForwardedHeaders`).
 * - Enforces a closed operation allowlist (`sealedOperationAllowed`) across read/nav, runtime-gated
 *   mutations, M3 export approvals, and unconditionally forbidden operations.
 * - Guarantees that on the main listener, `/api/sealed` and `/api/sealed/*` always return 404
 *   (`isMainListenerSealedPath`, wired in `src/server/app.ts`).
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`.
 */

export const SEALED_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'";

const LOOPBACK_BIND_HOSTS = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

export type SealedBindValidationResult =
  | { readonly ok: true; readonly host: string; readonly port: number }
  | { readonly ok: false; readonly reason: 'non-loopback' | 'invalid-port' | 'same-port'; readonly detail: string };

/**
 * Validates that the sealed listener binds strictly to loopback on a valid port distinct from `mainPort`.
 */
export function validateSealedBind(host: string, port: number, mainPort: number): SealedBindValidationResult {
  const normalizedHost = host.trim().toLowerCase();
  if (!LOOPBACK_BIND_HOSTS.has(normalizedHost)) {
    return {
      ok: false,
      reason: 'non-loopback',
      detail: `Sealed listener must bind to loopback only (got "${host}")`,
    };
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return {
      ok: false,
      reason: 'invalid-port',
      detail: `Sealed listener port must be an integer in 1..65535 (got ${String(port)})`,
    };
  }
  if (port === mainPort) {
    return {
      ok: false,
      reason: 'same-port',
      detail: `Sealed listener port (${port}) must not share the main listener port (${mainPort})`,
    };
  }
  return { ok: true, host: normalizedHost, port };
}

const EXACT_FORWARDED_HEADERS = new Set(['forwarded', 'via', 'x-real-ip']);

/**
 * Returns `true` if any reverse-proxy or Tailscale forwarding header is present (case-insensitive).
 * Any request carrying these headers MUST be refused on the sealed listener (SPLIT §5.4).
 */
export function hasForwardedHeaders(headers: Record<string, string | undefined> | Headers): boolean {
  const isForbiddenHeader = (rawKey: string): boolean => {
    const key = rawKey.trim().toLowerCase();
    return EXACT_FORWARDED_HEADERS.has(key) || key.startsWith('x-forwarded-') || key.startsWith('tailscale-');
  };

  if (typeof Headers !== 'undefined' && headers instanceof Headers) {
    for (const [key] of headers.entries()) {
      if (isForbiddenHeader(key)) return true;
    }
    return false;
  }

  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (isForbiddenHeader(key)) return true;
  }
  return false;
}

/** Read and navigation operations allowed on the sealed listener in every entitlement/runtime state (SPLIT §8.3). */
export const SEALED_READ_OPERATIONS = ['login', 'view', 'download', 'navigate'] as const;

/** Mutating private-workspace operations requiring `local-first.sealed-runtime` to be `'ready'` (SPLIT §8.3). */
export const SEALED_MUTATION_OPERATIONS = ['create-private-chat', 'send', 'stop-turn', 'upload-attachment'] as const;

/** M3 export approval requiring both `local-first.sealed-runtime` and `local-first.export` to be `'ready'` (SPLIT §8.3). */
export const SEALED_M3_OPERATIONS = ['m3-approve'] as const;

/** Operations unconditionally forbidden in ALL states (SPLIT §8.3). */
export const SEALED_FORBIDDEN_OPERATIONS = [
  'convert-plain',
  'branch-out',
  'task-share',
  'gateway',
  'suggestions',
  'memory',
  'share',
  'tailscale',
] as const;

export const SEALED_OPERATIONS = [
  ...SEALED_READ_OPERATIONS,
  ...SEALED_MUTATION_OPERATIONS,
  ...SEALED_M3_OPERATIONS,
  ...SEALED_FORBIDDEN_OPERATIONS,
] as const;

export type SealedOperation = (typeof SEALED_OPERATIONS)[number];

const READ_OP_SET = new Set<string>(SEALED_READ_OPERATIONS);
const MUTATION_OP_SET = new Set<string>(SEALED_MUTATION_OPERATIONS);
const M3_OP_SET = new Set<string>(SEALED_M3_OPERATIONS);

export interface SealedOperationOptions {
  readonly onSealedListener: boolean;
  readonly runtimeReady: boolean;
  readonly exportReady: boolean;
}

/**
 * Pure closed allowlist for sealed domain operations (modelled in `bend/privacy.bend`,
 * `sealed_operation_allowed`). Anything off the sealed listener, unknown, forbidden, or missing
 * required capability readiness returns `false`.
 */
export function sealedOperationAllowed(op: SealedOperation | string, opts: SealedOperationOptions): boolean {
  if (!opts.onSealedListener) return false;
  if (READ_OP_SET.has(op)) return true;
  if (MUTATION_OP_SET.has(op)) return opts.runtimeReady === true;
  if (M3_OP_SET.has(op)) return opts.runtimeReady === true && opts.exportReady === true;
  return false;
}

/**
 * Returns `true` for `/api/sealed` and `/api/sealed/*`, which must always answer 404 on the main listener
 * (SPLIT §5.4).
 */
export function isMainListenerSealedPath(path: string): boolean {
  const clean = (path.split('?')[0] ?? '').toLowerCase();
  return clean === '/api/sealed' || clean.startsWith('/api/sealed/');
}

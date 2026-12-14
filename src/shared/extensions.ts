/*
 * Open-core extension contract shared between server and client (SPLIT §5.3, §6.2, §8.2).
 *
 * Capabilities can only enable commercial features; they never weaken or disable any privacy invariant
 * or refusal path (I1, I7). Community builds register no commercial modules, so every capability
 * resolves to `{ status: 'absent' }`.
 */

/** Semver version of the core extension contract. */
export const EXTENSION_API_VERSION = '1.0.0';

/** Commercial capability IDs for local-first (SPLIT §8.2). */
export const LOCAL_FIRST_CAPABILITIES = [
  'local-first.private-workspace',
  'local-first.sealed-runtime',
  'local-first.cloud-bridge',
  'local-first.export',
  'local-first.ledger-view',
] as const;

export type CapabilityId = (typeof LOCAL_FIRST_CAPABILITIES)[number];

export type CapabilityLockReason = 'no-license' | 'expired' | 'invalid' | 'not-in-plan';

export type CapabilityUnhealthyReason = 'platform' | 'attestation' | 'runtime-down' | 'version' | 'integrity';

export type CapabilityState =
  | { readonly status: 'absent' }
  | { readonly status: 'locked'; readonly reason: CapabilityLockReason }
  | { readonly status: 'unhealthy'; readonly reason: CapabilityUnhealthyReason }
  | { readonly status: 'ready' };

export type EntitlementGrant = 'active' | 'none' | 'expired' | 'invalid' | 'not-in-plan';

export type LicenseTier = 'trial' | 'personal' | 'team';

/**
 * Declarative manifest registered by a commercial module (SPLIT §6.2).
 * Deliberately carries NO network-requirement field: commercial modules cannot request
 * outbound network openings through the manifest.
 */
export interface CommercialModuleManifest {
  readonly module_id: string;
  readonly line: string;
  readonly min_tier: string;
  readonly capabilities: readonly CapabilityId[];
  readonly platforms: readonly string[];
  readonly extension_api: string;
}

/** Whether `id` is a known local-first capability ID. */
export function isLocalFirstCapability(id: string): id is CapabilityId {
  return (LOCAL_FIRST_CAPABILITIES as readonly string[]).includes(id);
}

/**
 * Tier satisfaction rules (LIC §3.2):
 * - `personal` satisfies `personal`
 * - `team` satisfies `personal` and `team`
 * - `trial` satisfies `trial` and `personal` (never `team`)
 * - any unrecognized tier fails closed (`false`).
 */
export function tierSatisfies(granted: string, minTier: string): boolean {
  switch (granted) {
    case 'team':
      return minTier === 'team' || minTier === 'personal' || minTier === 'trial';
    case 'personal':
      return minTier === 'personal' || minTier === 'trial';
    case 'trial':
      return minTier === 'trial' || minTier === 'personal';
    default:
      return false;
  }
}

interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
}

const SEMVER_PART = /^(?:0|[1-9]\d*)$/;

function parsePart(s: string): number | undefined {
  if (!SEMVER_PART.test(s)) return undefined;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : undefined;
}

function parseSemver(version: string): Semver | undefined {
  const parts = version.split('.');
  if (parts.length !== 3) return undefined;
  const major = parsePart(parts[0]!);
  const minor = parsePart(parts[1]!);
  const patch = parsePart(parts[2]!);
  if (major === undefined || minor === undefined || patch === undefined) return undefined;
  return { major, minor, patch };
}

function compareSemver(a: Semver, b: Semver): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

function matchesToken(token: string, core: Semver): boolean {
  if (!token) return false;

  // Caret range: ^MAJOR.MINOR.PATCH
  if (token.startsWith('^')) {
    const min = parseSemver(token.slice(1));
    if (!min || compareSemver(core, min) < 0) return false;
    if (min.major > 0) return core.major === min.major;
    if (min.minor > 0) return core.major === 0 && core.minor === min.minor;
    return core.major === 0 && core.minor === 0 && core.patch === min.patch;
  }

  // Tilde range: ~MAJOR.MINOR.PATCH
  if (token.startsWith('~')) {
    const min = parseSemver(token.slice(1));
    if (!min || compareSemver(core, min) < 0) return false;
    return core.major === min.major && core.minor === min.minor;
  }

  // Comparison operators: >=, <=, >, <, =
  for (const op of ['>=', '<=', '>', '<', '='] as const) {
    if (token.startsWith(op)) {
      const target = parseSemver(token.slice(op.length));
      if (!target) return false;
      const cmp = compareSemver(core, target);
      if (op === '>=') return cmp >= 0;
      if (op === '<=') return cmp <= 0;
      if (op === '>') return cmp > 0;
      if (op === '<') return cmp < 0;
      return cmp === 0;
    }
  }

  // Pinned-major wildcards: 1.x, 1.*, 1.0.x, 1.0.* (bare `*` or `x` is rejected fail-closed).
  const parts = token.split('.');
  if (parts.length === 2 && (parts[1] === 'x' || parts[1] === '*')) {
    const major = parsePart(parts[0]!);
    return major !== undefined && core.major === major;
  }
  if (parts.length === 3 && (parts[2] === 'x' || parts[2] === '*')) {
    const major = parsePart(parts[0]!);
    const minor = parsePart(parts[1]!);
    return major !== undefined && minor !== undefined && core.major === major && core.minor === minor;
  }

  // Exact version: MAJOR.MINOR.PATCH
  const exact = parseSemver(token);
  return exact !== undefined && compareSemver(core, exact) === 0;
}

/**
 * Pure, strict semver compatibility check for a module's `extension_api` range against the core
 * extension API version. Supports exact (`1.0.0`), caret (`^1.0.0`), tilde (`~1.0.0`), space-separated
 * comparator sets (`>=1.0.0 <2.0.0`), and pinned-major wildcards (`1.x`, `1.0.x`). Fails closed on
 * empty, malformed, unpinned wildcard (`*`), or prerelease strings.
 */
export function isExtensionApiCompatible(manifestRange: string, coreVersion: string = EXTENSION_API_VERSION): boolean {
  const core = parseSemver(coreVersion.trim());
  if (!core) return false;
  const trimmed = manifestRange.trim();
  if (!trimmed) return false;
  const tokens = trimmed.split(/\s+/);
  if (!tokens.length) return false;
  return tokens.every((tok) => matchesToken(tok, core));
}

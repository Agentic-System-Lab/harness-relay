/*
 * Server-side open-core extension SPI, append-only commercial module registry, and offline Ed25519
 * entitlement verification (SPLIT §5.3, §6.2; LIC §3.2, §4.3–4.6).
 *
 * Both the public core and private commercial modules may import this file. Core privacy invariants
 * never import `extensions/server.ts`; they read only frozen registry snapshots and `EntitlementService`.
 */
import { createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import {
  isLocalFirstCapability,
  tierSatisfies,
  type CapabilityId,
  type CommercialModuleManifest,
  type EntitlementGrant,
} from '../../shared/extensions';

// ---------------------------------------------------------------------------
// Local-first server SPI (SPLIT §6.2)
// ---------------------------------------------------------------------------

export interface SealedRunRequest {
  readonly conversationId: string;
  readonly projectId: string;
  readonly workDir: string;
  readonly readOnly: boolean;
}

/**
 * Declarative plan returned by `RuntimeProvider.prepareRun()`.
 * Contains only declarations for the core's attester and sealed launcher to verify;
 * deliberately has no inference endpoint URL for the server to connect to (SPLIT §5.5).
 */
export interface SealedRunPlan {
  readonly profile: string;
  readonly holderPid: number;
  readonly inferencePid: number;
  readonly workDir: string;
  readonly mounts: readonly string[];
  readonly stdioChannel?: string;
}

export interface RuntimeHealthResult {
  readonly ok: boolean;
  readonly reason?: 'attestation' | 'runtime-down';
}

export interface RuntimeProvider {
  prepareRun(req: SealedRunRequest): Promise<SealedRunPlan>;
  healthCheck(): Promise<RuntimeHealthResult>;
}

export const CLOUD_CHECK_CATEGORIES = [
  'credential',
  'national-id',
  'tax-id',
  'payment-card',
  'vault-entity',
  'other-l3',
  'checker-error',
] as const;

export type CloudCheckCategory = (typeof CLOUD_CHECK_CATEGORIES)[number];

/** Verdict returned by `CloudInputChecker.check()`: never carries raw matched values (SPLIT §5.6). */
export type CheckVerdict = { readonly verdict: 'pass' } | { readonly verdict: 'deny'; readonly categories: readonly CloudCheckCategory[] };

export interface CloudInputCheckRequest {
  readonly text: string;
  readonly projectId: string;
  readonly maxBytes?: number;
}

export interface CloudInputChecker {
  check(req: CloudInputCheckRequest): Promise<CheckVerdict>;
}

export interface ExportProposalRequest {
  readonly projectId: string;
  readonly conversationId: string;
  readonly destination: string;
  readonly mode: string;
  readonly fields: Readonly<Record<string, string>>;
}

export interface ExportProposal {
  readonly payload: string;
  readonly destination: string;
  readonly mode: string;
  readonly digest: string;
}

export interface ExportProvider {
  propose(req: ExportProposalRequest): Promise<ExportProposal>;
}

export interface VaultEntryMasked {
  readonly id: string;
  readonly masked: string;
  readonly category: 'vault-entity' | 'other-l3';
}

export interface VaultProvider {
  add(projectId: string, term: string, category?: 'vault-entity' | 'other-l3'): VaultEntryMasked;
  remove(projectId: string, entityId: string): boolean;
  listMasked(projectId: string): readonly VaultEntryMasked[];
  count(projectId: string): number;
}

export interface LocalFirstProviders {
  readonly runtime?: RuntimeProvider;
  readonly cloudInput?: CloudInputChecker;
  readonly exports?: ExportProvider;
  readonly vault?: VaultProvider;
}

// ---------------------------------------------------------------------------
// Append-only, freezeable CommercialModuleRegistry (SPLIT §6.2, I2)
// ---------------------------------------------------------------------------

export class CommercialModuleRegistry {
  private frozen = false;
  private readonly manifests = new Map<string, CommercialModuleManifest>();
  private readonly byCapability = new Map<CapabilityId, CommercialModuleManifest>();
  private localFirstProviders: {
    runtime?: RuntimeProvider;
    cloudInput?: CloudInputChecker;
    exports?: ExportProvider;
    vault?: VaultProvider;
  } = {};

  /** Register a commercial module manifest. Throws if frozen, invalid, or duplicate. */
  module(manifest: CommercialModuleManifest): void {
    if (this.frozen) throw new Error('CommercialModuleRegistry is frozen');
    if ('network' in (manifest as unknown as Record<string, unknown>)) {
      throw new Error('CommercialModuleManifest must not declare a network field');
    }
    const id = manifest.module_id?.trim();
    if (!id) throw new Error('CommercialModuleManifest requires a non-empty module_id');
    if (!manifest.line?.trim()) throw new Error(`Manifest "${id}" requires a non-empty line`);
    if (!manifest.min_tier?.trim()) throw new Error(`Manifest "${id}" requires a non-empty min_tier`);
    if (!manifest.extension_api?.trim()) throw new Error(`Manifest "${id}" requires a non-empty extension_api`);
    if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
      throw new Error(`Manifest "${id}" must declare at least one capability`);
    }
    if (!Array.isArray(manifest.platforms)) {
      throw new Error(`Manifest "${id}" must declare platforms`);
    }
    if (this.manifests.has(id)) {
      throw new Error(`Duplicate commercial module_id: "${id}"`);
    }
    for (const cap of manifest.capabilities) {
      if (!isLocalFirstCapability(cap)) throw new Error(`Unknown capability "${String(cap)}" in manifest "${id}"`);
      const existing = this.byCapability.get(cap);
      if (existing) {
        throw new Error(`Duplicate capability "${cap}" already registered by module "${existing.module_id}"`);
      }
    }
    const copy: CommercialModuleManifest = Object.freeze({
      module_id: id,
      line: manifest.line.trim(),
      min_tier: manifest.min_tier.trim(),
      capabilities: Object.freeze([...new Set(manifest.capabilities)]),
      platforms: Object.freeze([...new Set(manifest.platforms.map((p) => p.trim()).filter(Boolean))]),
      extension_api: manifest.extension_api.trim(),
    });
    this.manifests.set(id, copy);
    for (const cap of copy.capabilities) this.byCapability.set(cap, copy);
  }

  /** Register local-first capability providers. Throws if frozen or any slot is already registered. */
  localFirst(providers: LocalFirstProviders): void {
    if (this.frozen) throw new Error('CommercialModuleRegistry is frozen');
    if (providers.runtime) {
      if (this.localFirstProviders.runtime) throw new Error('Duplicate localFirst runtime provider registration');
      this.localFirstProviders.runtime = providers.runtime;
    }
    if (providers.cloudInput) {
      if (this.localFirstProviders.cloudInput) throw new Error('Duplicate localFirst cloudInput provider registration');
      this.localFirstProviders.cloudInput = providers.cloudInput;
    }
    if (providers.exports) {
      if (this.localFirstProviders.exports) throw new Error('Duplicate localFirst exports provider registration');
      this.localFirstProviders.exports = providers.exports;
    }
    if (providers.vault) {
      if (this.localFirstProviders.vault) throw new Error('Duplicate localFirst vault provider registration');
      this.localFirstProviders.vault = providers.vault;
    }
  }

  /** Freeze the registry before the server begins listening; any later registration throws. */
  freeze(): void {
    this.frozen = true;
    Object.freeze(this.localFirstProviders);
  }

  isFrozen(): boolean {
    return this.frozen;
  }

  modules(): readonly CommercialModuleManifest[] {
    return [...this.manifests.values()];
  }

  manifestFor(capability: CapabilityId): CommercialModuleManifest | undefined {
    return this.byCapability.get(capability);
  }

  providers(): Readonly<LocalFirstProviders> {
    return this.frozen ? this.localFirstProviders : { ...this.localFirstProviders };
  }
}

// ---------------------------------------------------------------------------
// EntitlementService + Community default + Offline Ed25519 verification
// ---------------------------------------------------------------------------

export interface EntitlementService {
  grant(line: string, minTier: string): EntitlementGrant;
}

/** Community default entitlement service: fails closed with `'none'` for every line. */
export class CommunityEntitlementService implements EntitlementService {
  grant(_line: string, _minTier: string): EntitlementGrant {
    return 'none';
  }
}

export type LicenseTerm = 'perpetual' | 'subscription' | 'trial';

export interface LicenseGrantRecord {
  readonly line: string;
  readonly tier: string;
  readonly term: LicenseTerm;
  readonly updates_until?: string;
  readonly expires_at?: string;
  readonly grace_days?: number;
  readonly seats?: number;
}

export interface LicensePayload {
  readonly schema_version: 1;
  readonly issuer: string;
  readonly audience: string;
  readonly kid: string;
  readonly license_id: string;
  readonly activation_id: string;
  readonly revision: number;
  readonly installation_key_hash: string;
  readonly issued_at: string;
  readonly grants: readonly LicenseGrantRecord[];
}

export interface ParsedLicenseEnvelope {
  readonly kid: string;
  readonly payloadBytes: Buffer;
  readonly signatureBytes: Buffer;
}

const ENVELOPE_HEADER = 'RELAY-LICENSE-1';
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const DAY_MS = 86_400_000;

/** Formats a signed `RELAY-LICENSE-1` offline license envelope (LIC §4.3). */
export function formatLicenseEnvelope(kid: string, payloadBytes: Uint8Array, signatureBytes: Uint8Array): string {
  const payload = Buffer.from(payloadBytes).toString('base64url');
  const sig = Buffer.from(signatureBytes).toString('base64url');
  return `${ENVELOPE_HEADER}\nkid: ${kid}\npayload: ${payload}\nsig: ${sig}`;
}

/**
 * Parses a `RELAY-LICENSE-1` envelope without decoding JSON so the raw payload bytes can be
 * Ed25519-verified first (LIC §4.3). Returns `undefined` on any malformed input.
 */
export function parseLicenseEnvelope(token: string): ParsedLicenseEnvelope | undefined {
  const lines = token
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length !== 4 || lines[0] !== ENVELOPE_HEADER) return undefined;

  const fields = new Map<string, string>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]!;
    const sep = line.indexOf(':');
    if (sep <= 0) return undefined;
    const key = line.slice(0, sep).trim();
    const val = line.slice(sep + 1).trim();
    if (!val || fields.has(key)) return undefined;
    fields.set(key, val);
  }

  const kid = fields.get('kid');
  const payloadB64 = fields.get('payload');
  const sigB64 = fields.get('sig');
  if (!kid || !payloadB64 || !sigB64 || fields.size !== 3) return undefined;
  if (!BASE64URL_RE.test(payloadB64) || !BASE64URL_RE.test(sigB64)) return undefined;

  const payloadBytes = Buffer.from(payloadB64, 'base64url');
  const signatureBytes = Buffer.from(sigB64, 'base64url');
  // Ed25519 signatures are always exactly 64 bytes.
  if (payloadBytes.length === 0 || signatureBytes.length !== 64) return undefined;
  // Reject non-canonical base64url encodings.
  if (payloadBytes.toString('base64url') !== payloadB64 || signatureBytes.toString('base64url') !== sigB64) {
    return undefined;
  }
  return { kid, payloadBytes, signatureBytes };
}

function parseIsoMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function isValidGrantRecord(g: unknown): g is LicenseGrantRecord {
  if (!g || typeof g !== 'object' || Array.isArray(g)) return false;
  const rec = g as Record<string, unknown>;
  if (typeof rec.line !== 'string' || !rec.line.trim()) return false;
  if (typeof rec.tier !== 'string' || !rec.tier.trim()) return false;
  if (rec.term !== 'perpetual' && rec.term !== 'subscription' && rec.term !== 'trial') return false;
  if (rec.updates_until !== undefined && parseIsoMs(rec.updates_until) === undefined) return false;
  if (rec.expires_at !== undefined && parseIsoMs(rec.expires_at) === undefined) return false;
  if (rec.grace_days !== undefined && (typeof rec.grace_days !== 'number' || !Number.isFinite(rec.grace_days) || rec.grace_days < 0)) {
    return false;
  }
  if (rec.seats !== undefined && (typeof rec.seats !== 'number' || !Number.isInteger(rec.seats) || rec.seats < 1)) {
    return false;
  }
  // Subscription and trial grants must carry an explicit expiry timestamp.
  if ((rec.term === 'subscription' || rec.term === 'trial') && rec.expires_at === undefined) return false;
  return true;
}

function parseLicensePayload(bytes: Buffer, expectedKid: string): LicensePayload | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    return undefined;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const p = raw as Record<string, unknown>;
  if (p.schema_version !== 1) return undefined;
  if (typeof p.issuer !== 'string' || !p.issuer.trim()) return undefined;
  if (typeof p.audience !== 'string' || !p.audience.trim()) return undefined;
  if (typeof p.kid !== 'string' || p.kid !== expectedKid) return undefined;
  if (typeof p.license_id !== 'string' || !p.license_id.trim()) return undefined;
  if (typeof p.activation_id !== 'string' || !p.activation_id.trim()) return undefined;
  if (typeof p.revision !== 'number' || !Number.isInteger(p.revision) || p.revision < 0) return undefined;
  if (typeof p.installation_key_hash !== 'string' || !p.installation_key_hash.trim()) return undefined;
  if (parseIsoMs(p.issued_at) === undefined) return undefined;
  if (!Array.isArray(p.grants) || !p.grants.every(isValidGrantRecord)) return undefined;
  return p as unknown as LicensePayload;
}

function equalConstantTime(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function resolvePublicKey(keys: Readonly<Record<string, string | KeyObject>>, kid: string): KeyObject | undefined {
  const entry = Object.prototype.hasOwnProperty.call(keys, kid) ? keys[kid] : undefined;
  if (!entry) return undefined;
  try {
    const keyObj = typeof entry === 'string' ? createPublicKey(entry) : entry;
    return keyObj.asymmetricKeyType === 'ed25519' ? keyObj : undefined;
  } catch {
    return undefined;
  }
}

export interface OfflineEntitlementOptions {
  /** Pinned Ed25519 public keys keyed by `kid`. */
  readonly publicKeys: Readonly<Record<string, string | KeyObject>>;
  /** Signed `RELAY-LICENSE-1` license token, or omitted/null when unlicensed. */
  readonly token?: string | null;
  /** Optional dynamic reader for the current `RELAY-LICENSE-1` token (takes precedence over static `token`). */
  readonly readToken?: () => string | null;
  /** Optional local installation public-key SHA-256 hash; when set, token must match it. */
  readonly installationKeyHash?: string;
  /** Optional expected issuer (`payload.issuer`); when set, token must match it. */
  readonly expectedIssuer?: string;
  /** Optional expected audience (`payload.audience`); when set, token must match it. */
  readonly expectedAudience?: string;
  /** Clock function (defaults to `Date.now`). */
  readonly now?: () => number;
  /** Optional monotonic high-water mark (LIC §4.6: effective now = max(clock, highWaterMark)). */
  readonly highWaterMarkMs?: number;
  /** Optional build date (ms since epoch) used to check perpetual `updates_until`. */
  readonly buildDateMs?: number;
  /** Optional extra security-patch grace days for perpetual `updates_until` (default 0). */
  readonly securityGraceDays?: number;
  /** Default grace period in days for subscription grants when `grace_days` is omitted (default 30, LIC §4.6). */
  readonly defaultSubscriptionGraceDays?: number;
}

/**
 * Offline Ed25519 entitlement verifier (SPLIT §6.2; LIC §4.3–4.6).
 * Fails closed on any missing key, bad signature, schema mismatch, parse error, or unrecognized tier.
 * Never performs network I/O.
 */
export class OfflineEntitlementService implements EntitlementService {
  private readonly publicKeys: Readonly<Record<string, string | KeyObject>>;
  private readonly token: string | null;
  private readonly readTokenFn?: () => string | null;
  private readonly installationKeyHash?: string;
  private readonly expectedIssuer?: string;
  private readonly expectedAudience?: string;
  private readonly nowFn: () => number;
  private readonly highWaterMarkMs: number;
  private readonly buildDateMs?: number;
  private readonly securityGraceDays: number;
  private readonly defaultSubscriptionGraceDays: number;

  constructor(options: OfflineEntitlementOptions) {
    this.publicKeys = { ...options.publicKeys };
    this.token = options.token?.trim() ? options.token : null;
    this.readTokenFn = options.readToken;
    this.installationKeyHash = options.installationKeyHash;
    this.expectedIssuer = options.expectedIssuer;
    this.expectedAudience = options.expectedAudience;
    this.nowFn = options.now ?? Date.now;
    this.highWaterMarkMs = options.highWaterMarkMs ?? 0;
    this.buildDateMs = options.buildDateMs;
    this.securityGraceDays = options.securityGraceDays ?? 0;
    this.defaultSubscriptionGraceDays = options.defaultSubscriptionGraceDays ?? 30;
  }

  private verifyPayload(): { status: 'none' } | { status: 'invalid' } | { status: 'ok'; payload: LicensePayload } {
    const rawToken = this.readTokenFn ? this.readTokenFn() : this.token;
    const token = rawToken?.trim() ? rawToken : null;
    if (!token) return { status: 'none' };
    const env = parseLicenseEnvelope(token);
    if (!env) return { status: 'invalid' };
    const pubKey = resolvePublicKey(this.publicKeys, env.kid);
    if (!pubKey) return { status: 'invalid' };
    try {
      const ok = verify(null, env.payloadBytes, pubKey, env.signatureBytes);
      if (!ok) return { status: 'invalid' };
    } catch {
      return { status: 'invalid' };
    }
    const payload = parseLicensePayload(env.payloadBytes, env.kid);
    if (!payload) return { status: 'invalid' };
    if (this.installationKeyHash !== undefined && !equalConstantTime(payload.installation_key_hash, this.installationKeyHash)) {
      return { status: 'invalid' };
    }
    if (this.expectedIssuer !== undefined && payload.issuer !== this.expectedIssuer) {
      return { status: 'invalid' };
    }
    if (this.expectedAudience !== undefined && payload.audience !== this.expectedAudience) {
      return { status: 'invalid' };
    }
    return { status: 'ok', payload };
  }

  private isGrantActive(grant: LicenseGrantRecord, effectiveNowMs: number): boolean {
    if (!Number.isFinite(effectiveNowMs)) return false;
    if (!Number.isFinite(this.securityGraceDays) || this.securityGraceDays < 0) return false;
    if (!Number.isFinite(this.defaultSubscriptionGraceDays) || this.defaultSubscriptionGraceDays < 0) return false;

    if (grant.term === 'perpetual') {
      if (grant.updates_until !== undefined) {
        if (this.buildDateMs === undefined || !Number.isFinite(this.buildDateMs)) return false;
        const untilMs = parseIsoMs(grant.updates_until);
        if (untilMs === undefined) return false;
        if (this.buildDateMs > untilMs + this.securityGraceDays * DAY_MS) return false;
      }
      if (grant.expires_at !== undefined) {
        const expMs = parseIsoMs(grant.expires_at);
        if (expMs === undefined) return false;
        if (effectiveNowMs > expMs) return false;
      }
      return true;
    }

    const expMs = parseIsoMs(grant.expires_at);
    if (expMs === undefined) return false;

    if (grant.term === 'trial') {
      // Trial grants have no grace period (LIC §4.6).
      return effectiveNowMs <= expMs;
    }

    // Subscription grants stay `'active'` through their grace period (SPLIT §6.2; LIC §4.6).
    const graceDays = grant.grace_days ?? this.defaultSubscriptionGraceDays;
    if (!Number.isFinite(graceDays) || graceDays < 0) return false;
    return effectiveNowMs <= expMs + graceDays * DAY_MS;
  }

  grant(line: string, minTier: string): EntitlementGrant {
    const verified = this.verifyPayload();
    if (verified.status === 'none') return 'none';
    if (verified.status === 'invalid') return 'invalid';

    const effectiveNowMs = Math.max(this.nowFn(), this.highWaterMarkMs);
    const matchingLine = verified.payload.grants.filter((g) => g.line === line);
    if (matchingLine.length === 0) return 'not-in-plan';

    let sawExpiredMatchingTier = false;
    for (const g of matchingLine) {
      if (!tierSatisfies(g.tier, minTier)) continue;
      if (this.isGrantActive(g, effectiveNowMs)) return 'active';
      sawExpiredMatchingTier = true;
    }
    return sawExpiredMatchingTier ? 'expired' : 'not-in-plan';
  }
}

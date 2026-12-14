/*
 * Commercial capability resolution (SPLIT §6.1, §6.2, §8.2; I1, I7).
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`. It reads only the frozen
 * `CommercialModuleRegistry` snapshot and `EntitlementService` contract.
 *
 * A capability is `'ready'` if and only if ALL five conditions hold simultaneously:
 *   1. A manifest declaring the capability is registered and its `extension_api` matches the core API version
 *      (`absent` if unregistered, `unhealthy: 'version'` if incompatible).
 *   2. Package / ASAR / native commercial binary integrity passes (`unhealthy: 'integrity'` if tampered or unverified).
 *   3. `EntitlementService.grant(manifest.line, manifest.min_tier)` is `'active'`
 *      (otherwise `locked` with the exact reason).
 *   4. The current platform is in `manifest.platforms` AND passes the core platform gate
 *      (otherwise `unhealthy: 'platform'`).
 *   5. Capability health / attestation passes (otherwise `unhealthy: 'attestation' | 'runtime-down'`).
 *
 * Monotonicity (I1, I7): capabilities may only enable commercial features; they NEVER weaken or bypass
 * any privacy refusal path (`channels.ts`, `egressGate.ts`, `membership.ts`, `baseline.ts`).
 */
import {
  EXTENSION_API_VERSION,
  LOCAL_FIRST_CAPABILITIES,
  isExtensionApiCompatible,
  type CapabilityId,
  type CapabilityState,
  type CommercialModuleManifest,
  type EntitlementGrant,
} from '../../shared/extensions';
import type { CommercialModuleRegistry, EntitlementService, LocalFirstProviders } from '../extensions/contracts';

export type CapabilityHealth = { readonly ok: true } | { readonly ok: false; readonly reason: 'attestation' | 'runtime-down' };

export interface ResolveCapabilityInput {
  readonly capability: CapabilityId;
  readonly manifest: CommercialModuleManifest | undefined;
  readonly coreApiVersion?: string;
  /** Whether package, ASAR/fuses, code-sign, and native commercial binary integrity passed (defaults to true when omitted). */
  readonly integrityVerified?: boolean;
  readonly grant: EntitlementGrant;
  readonly platform: string;
  readonly platformGatePassed: boolean;
  readonly health: CapabilityHealth;
}

/**
 * Pure capability state resolution (modelled in `bend/privacy.bend`, `capability_state`).
 * Evaluates all five `ready` preconditions in strict order and fails closed on every failure mode.
 */
export function resolveCapability(input: ResolveCapabilityInput): CapabilityState {
  const { capability, manifest, grant, platform, platformGatePassed, health } = input;
  const coreVersion = input.coreApiVersion ?? EXTENSION_API_VERSION;
  const integrityVerified = input.integrityVerified ?? true;

  // 1. Registered & extension_api compatible.
  if (!manifest || !manifest.capabilities.includes(capability)) {
    return { status: 'absent' };
  }
  if (!isExtensionApiCompatible(manifest.extension_api, coreVersion)) {
    return { status: 'unhealthy', reason: 'version' };
  }

  // 2. Package / ASAR / native binary integrity must pass before entitlement or runtime execution.
  if (!integrityVerified) {
    return { status: 'unhealthy', reason: 'integrity' };
  }

  // 3. Active entitlement for (manifest.line, manifest.min_tier).
  switch (grant) {
    case 'none':
      return { status: 'locked', reason: 'no-license' };
    case 'expired':
      return { status: 'locked', reason: 'expired' };
    case 'invalid':
      return { status: 'locked', reason: 'invalid' };
    case 'not-in-plan':
      return { status: 'locked', reason: 'not-in-plan' };
    case 'active':
      break;
  }

  // 4. Current platform in manifest.platforms AND passes core platform gate.
  if (!manifest.platforms.includes(platform) || !platformGatePassed) {
    return { status: 'unhealthy', reason: 'platform' };
  }

  // 5. Health / attestation passes.
  if (!health.ok) {
    return { status: 'unhealthy', reason: health.reason };
  }

  return { status: 'ready' };
}

/** Whether a capability state is ready. */
export function isCapabilityReady(state: CapabilityState): boolean {
  return state.status === 'ready';
}

/**
 * Pure gate for creating/using local-first private workspaces (modelled in `bend/privacy.bend`,
 * `private_workspace_allowed`). Fails closed in community-core (`absent`), unlicensed (`locked`),
 * or tampered/unhealthy states.
 */
export function privateWorkspaceAllowed(state: CapabilityState): boolean {
  return state.status === 'ready';
}

export interface CapabilitiesServiceOptions {
  readonly registry: CommercialModuleRegistry;
  readonly entitlements: EntitlementService;
  readonly platform?: string;
  /** Optional package / ASAR / native commercial binary integrity gate (throws or returns false -> `unhealthy: 'integrity'`). */
  readonly integrityCheck?: (capability: CapabilityId, manifest: CommercialModuleManifest) => boolean | Promise<boolean>;
  /** When true, missing `integrityCheck` fails closed as `unhealthy: 'integrity'` instead of defaulting to verified. */
  readonly requireIntegrityCheck?: boolean;
  /** Core platform gate (defaults to `defaultPlatformGate`: `local-first.sealed-runtime` Linux-only; native-engine capabilities on `linux | darwin | win32`). */
  readonly platformGate?: (platform: string, capability: CapabilityId) => boolean;
  /** Optional capability health / attestation probe. */
  readonly healthCheck?: (capability: CapabilityId, providers: Readonly<LocalFirstProviders>) => Promise<CapabilityHealth>;
  readonly coreApiVersion?: string;
}

/**
 * Core platform gate for commercial capabilities (SPLIT §5.5, XPLAT v1.2):
 * - `local-first.sealed-runtime` requires Linux (`linux-netns` with kernel >= 5.3 pidfd attestation);
 *   macOS (`macos-vz`) and Windows (`wsl-netns`) remain fail-closed until their VM/WSL attesters ship.
 * - `local-first.cloud-bridge`, `local-first.export`, and `local-first.ledger-view` execute inside the
 *   compiled native engine and are supported on `linux`, `darwin`, and `win32` (never unknown platforms).
 */
export function defaultPlatformGate(platform: string, capability: CapabilityId): boolean {
  if (capability === 'local-first.sealed-runtime') {
    return platform === 'linux';
  }
  return platform === 'linux' || platform === 'darwin' || platform === 'win32';
}

async function defaultHealthCheck(capability: CapabilityId, providers: Readonly<LocalFirstProviders>): Promise<CapabilityHealth> {
  switch (capability) {
    case 'local-first.private-workspace':
      return { ok: true };
    case 'local-first.sealed-runtime': {
      if (!providers.runtime) return { ok: false, reason: 'runtime-down' };
      const res = await providers.runtime.healthCheck();
      return res.ok ? { ok: true } : { ok: false, reason: res.reason ?? 'runtime-down' };
    }
    case 'local-first.cloud-bridge':
      return providers.cloudInput ? { ok: true } : { ok: false, reason: 'runtime-down' };
    case 'local-first.export':
      return providers.exports ? { ok: true } : { ok: false, reason: 'runtime-down' };
    case 'local-first.ledger-view':
      return { ok: true };
  }
}

export class CapabilitiesService {
  private readonly registry: CommercialModuleRegistry;
  private readonly entitlements: EntitlementService;
  private readonly platform: string;
  private readonly integrityCheck?: (capability: CapabilityId, manifest: CommercialModuleManifest) => boolean | Promise<boolean>;
  private readonly requireIntegrityCheck: boolean;
  private readonly platformGate: (platform: string, capability: CapabilityId) => boolean;
  private readonly healthCheck: (capability: CapabilityId, providers: Readonly<LocalFirstProviders>) => Promise<CapabilityHealth>;
  private readonly coreApiVersion: string;

  constructor(options: CapabilitiesServiceOptions) {
    this.registry = options.registry;
    this.entitlements = options.entitlements;
    this.platform = options.platform ?? process.platform;
    this.integrityCheck = options.integrityCheck;
    this.requireIntegrityCheck = Boolean(options.requireIntegrityCheck);
    this.platformGate = options.platformGate ?? defaultPlatformGate;
    this.healthCheck = options.healthCheck ?? defaultHealthCheck;
    this.coreApiVersion = options.coreApiVersion ?? EXTENSION_API_VERSION;
  }

  async state(capability: CapabilityId): Promise<CapabilityState> {
    const manifest = this.registry.manifestFor(capability);
    if (!manifest) return { status: 'absent' };

    let integrityVerified = !this.requireIntegrityCheck;
    if (this.integrityCheck) {
      try {
        integrityVerified = Boolean(await this.integrityCheck(capability, manifest));
      } catch {
        integrityVerified = false;
      }
    }

    let grant: EntitlementGrant;
    try {
      grant = this.entitlements.grant(manifest.line, manifest.min_tier);
    } catch {
      grant = 'invalid';
    }

    let platformGatePassed = false;
    try {
      platformGatePassed = Boolean(this.platformGate(this.platform, capability));
    } catch {
      platformGatePassed = false;
    }

    // Short-circuit health check when earlier gates already failed (avoids touching runtime when tampered/unlicensed/wrong platform).
    const preCheck = resolveCapability({
      capability,
      manifest,
      coreApiVersion: this.coreApiVersion,
      integrityVerified,
      grant,
      platform: this.platform,
      platformGatePassed,
      health: { ok: true },
    });
    if (preCheck.status !== 'ready') return preCheck;

    let health: CapabilityHealth;
    try {
      health = await this.healthCheck(capability, this.registry.providers());
    } catch {
      health = { ok: false, reason: 'runtime-down' };
    }

    return resolveCapability({
      capability,
      manifest,
      coreApiVersion: this.coreApiVersion,
      integrityVerified,
      grant,
      platform: this.platform,
      platformGatePassed,
      health,
    });
  }

  async isReady(capability: CapabilityId): Promise<boolean> {
    return isCapabilityReady(await this.state(capability));
  }

  async all(): Promise<Record<CapabilityId, CapabilityState>> {
    const entries = await Promise.all(LOCAL_FIRST_CAPABILITIES.map(async (cap) => [cap, await this.state(cap)] as const));
    return Object.fromEntries(entries) as Record<CapabilityId, CapabilityState>;
  }
}

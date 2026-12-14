/*
 * Privacy runtime bootstrap (SPLIT §5.3, §5.4, §6.2).
 *
 * Assembles the core privacy runtime BEFORE the HTTP server begins listening:
 * - Instantiates `CommercialModuleRegistry`, invokes the supplied extension registrar (e.g.
 *   `registerCommercialModules` from `src/server/extensions/server.ts`, passed by the server
 *   composition root `src/server/index.ts`), and freezes the registry so no later code may register
 *   modules or providers.
 * - Builds `EntitlementService` (`CommunityEntitlementService` by default, or
 *   `OfflineEntitlementService` when offline license options are provided), `CapabilitiesService`,
 *   and `PrivacyLedger`.
 * - Validates optional `sealedDir` against `dataDir` via `validateDomainSeparation()` and computes
 *   instance-wide constraints via `instancePrivacyConstraints()`.
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server` directly.
 */
import {
  CommercialModuleRegistry,
  CommunityEntitlementService,
  OfflineEntitlementService,
  type EntitlementService,
  type OfflineEntitlementOptions,
} from '../extensions/contracts';
import { CapabilitiesService, type CapabilitiesServiceOptions } from './capabilities';
import {
  buildDomainPaths,
  ensureSealedDir,
  instancePrivacyConstraints,
  validateDomainSeparation,
  type DomainPaths,
  type DomainSeparationOptions,
  type InstancePrivacyConstraints,
  type ValidatedDomainRoots,
} from './domains';
import { PrivacyLedger, type PrivacyLedgerOptions } from './ledger';

export interface PrivacyRuntimeOptions {
  /** Standard storage domain root (`DATA_DIR`). Required when `sealedDir` is configured. */
  readonly dataDir?: string;
  /** Optional dedicated sealed domain root (`RELAY_SEALED_DIR`). Validated via `validateDomainSeparation()`. */
  readonly sealedDir?: string;
  /** Options forwarded to `validateDomainSeparation()`. */
  readonly domainOptions?: DomainSeparationOptions;
  /**
   * Extension registrar invoked once before `registry.freeze()`.
   * The server composition root (`src/server/index.ts`) passes `registerCommercialModules`
   * from `src/server/extensions/server.ts`; omitted in community/minimal setups (no-op).
   */
  readonly register?: (registry: CommercialModuleRegistry) => void;
  /** Optional explicit `EntitlementService` (takes precedence over `offlineEntitlement`). */
  readonly entitlements?: EntitlementService;
  /** Optional offline Ed25519 verification options used to build `OfflineEntitlementService`. */
  readonly offlineEntitlement?: OfflineEntitlementOptions;
  /** Optional platform override (defaults to `process.platform`). */
  readonly platform?: string;
  /** Optional package / ASAR / native binary integrity gate override. */
  readonly integrityCheck?: CapabilitiesServiceOptions['integrityCheck'];
  /** Optional core platform gate override. */
  readonly platformGate?: CapabilitiesServiceOptions['platformGate'];
  /** Optional capability health probe override. */
  readonly healthCheck?: CapabilitiesServiceOptions['healthCheck'];
  /** Optional core extension API version override. */
  readonly coreApiVersion?: string;
  /** Optional `PrivacyLedger` options (HMAC key / backing file). */
  readonly ledger?: PrivacyLedgerOptions;
}

export interface PrivacyRuntime {
  readonly registry: CommercialModuleRegistry;
  readonly entitlements: EntitlementService;
  readonly capabilities: CapabilitiesService;
  readonly ledger: PrivacyLedger;
  readonly standardPaths?: DomainPaths;
  readonly sealedPaths?: DomainPaths;
  readonly domainRoots?: ValidatedDomainRoots;
  readonly constraints: InstancePrivacyConstraints;
}

/**
 * Bootstraps and freezes the privacy runtime before the server listens (SPLIT §6.2).
 */
export function bootstrapPrivacyRuntime(opts: PrivacyRuntimeOptions = {}): PrivacyRuntime {
  let domainRoots: ValidatedDomainRoots | undefined;
  let standardPaths: DomainPaths | undefined;
  let sealedPaths: DomainPaths | undefined;

  if (opts.sealedDir !== undefined) {
    const separated = validateDomainSeparation(opts.dataDir ?? '', opts.sealedDir, opts.domainOptions);
    // Verify (or create with 0o700) the sealed root itself — passing the raw path so symlinks are rejected.
    const ensuredSealedRoot = ensureSealedDir(opts.sealedDir);
    domainRoots = Object.freeze({ standardRoot: separated.standardRoot, sealedRoot: ensuredSealedRoot });
    standardPaths = buildDomainPaths(domainRoots.standardRoot, false);
    sealedPaths = buildDomainPaths(domainRoots.sealedRoot, true);
  } else if (opts.dataDir?.trim()) {
    standardPaths = buildDomainPaths(opts.dataDir, false);
  }

  const constraints = instancePrivacyConstraints(Boolean(opts.sealedDir));

  const registry = new CommercialModuleRegistry();
  if (opts.register) {
    opts.register(registry);
  }
  registry.freeze();

  const entitlements: EntitlementService =
    opts.entitlements ??
    (opts.offlineEntitlement ? new OfflineEntitlementService(opts.offlineEntitlement) : new CommunityEntitlementService());

  const capabilities = new CapabilitiesService({
    registry,
    entitlements,
    ...(opts.platform !== undefined ? { platform: opts.platform } : {}),
    ...(opts.integrityCheck !== undefined ? { integrityCheck: opts.integrityCheck } : {}),
    ...(opts.platformGate !== undefined ? { platformGate: opts.platformGate } : {}),
    ...(opts.healthCheck !== undefined ? { healthCheck: opts.healthCheck } : {}),
    ...(opts.coreApiVersion !== undefined ? { coreApiVersion: opts.coreApiVersion } : {}),
  });

  const ledger = new PrivacyLedger(opts.ledger);

  return Object.freeze({
    registry,
    entitlements,
    capabilities,
    ledger,
    ...(standardPaths ? { standardPaths } : {}),
    ...(sealedPaths ? { sealedPaths } : {}),
    ...(domainRoots ? { domainRoots } : {}),
    constraints,
  });
}

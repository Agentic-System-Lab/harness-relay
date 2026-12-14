/*
 * Dual storage domains (SPLIT §5.4, §10 — Core PR C3).
 *
 * Separates the standard storage domain (`DATA_DIR`) from the sealed storage domain (`RELAY_SEALED_DIR`):
 * - `DomainPaths` injects every storage root at instance level rather than sharing globals.
 * - `validateDomainSeparation` guarantees via `overlaps()` (with real-path resolution) that standard and
 *   sealed directories never coincide, nest, or share a symlinked ancestor, and blocks `storesDir`
 *   overrides outside explicit non-production tests.
 * - `ensureSealedDir` creates the sealed root with `0o700` on POSIX and verifies owner-only permissions.
 * - `checkReaderVersion` fails closed whenever the persisted `min_reader_version` exceeds the core reader.
 * - `disabledChannelService` structurally closes every forbidden service channel in the sealed domain by
 *   replacing it with a Proxy whose every method call throws `PrivacyRefusal`.
 * - `instancePrivacyConstraints` enforces SPLIT §5.4: while any sealed domain exists on the instance,
 *   full access and unsandboxed CLIs are disabled instance-wide.
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`.
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { overlaps, realPath } from '../protect';
import { PrivacyRefusal } from './channels';

export const MIN_READER_VERSION = 1;

export interface DomainPaths {
  readonly root: string;
  readonly db: string;
  readonly repos: string;
  readonly attachments: string;
  readonly worktrees: string;
  readonly sessions: string;
  readonly agentHomes: string;
  readonly sealed: boolean;
}

/**
 * Deterministically builds all storage subpaths for a domain root.
 */
export function buildDomainPaths(root: string, sealed: boolean): DomainPaths {
  const trimmed = root.trim();
  if (!trimmed) {
    throw new PrivacyRefusal('sealed-domain', 'Domain root path must be non-empty');
  }
  const base = resolve(trimmed);
  return Object.freeze({
    root: base,
    db: join(base, sealed ? 'sealed.db' : 'relay.db'),
    repos: join(base, 'repos'),
    attachments: join(base, 'attachments'),
    worktrees: join(base, 'worktrees'),
    sessions: join(base, 'sessions'),
    agentHomes: join(base, 'agent-homes'),
    sealed,
  });
}

export interface DomainSeparationOptions {
  /** Test-only override path; refused in production and whenever `allowTestStoresDir !== true`. */
  readonly storesDir?: string;
  /** Must be explicitly `true` (and not in production) to allow `storesDir`. */
  readonly allowTestStoresDir?: boolean;
  /** Override for `process.env.NODE_ENV` (primarily for unit tests). */
  readonly nodeEnv?: string;
}

export interface ValidatedDomainRoots {
  readonly standardRoot: string;
  readonly sealedRoot: string;
}

/**
 * Validates that the standard and sealed storage domains do not overlap (including across symlinks)
 * and that the test-only `storesDir` override is never active in production or without explicit opt-in.
 * Throws `PrivacyRefusal` on any violation.
 */
export function validateDomainSeparation(standardDir: string, sealedDir: string, opts: DomainSeparationOptions = {}): ValidatedDomainRoots {
  const std = standardDir.trim();
  const sealed = sealedDir.trim();
  if (!std || !sealed) {
    throw new PrivacyRefusal('sealed-domain', 'Both standardDir and sealedDir must be non-empty paths');
  }

  if (opts.storesDir !== undefined) {
    const env = opts.nodeEnv ?? process.env.NODE_ENV;
    if (env === 'production' || opts.allowTestStoresDir !== true) {
      throw new PrivacyRefusal('sealed-domain', 'storesDir override is forbidden outside explicit non-production tests');
    }
  }

  const standardRoot = realPath(resolve(std));
  const sealedRoot = realPath(resolve(sealed));
  if (overlaps(standardRoot, sealedRoot)) {
    throw new PrivacyRefusal(
      'sealed-domain',
      `Sealed domain directory (${sealedRoot}) must not equal, lie inside, or contain standard data directory (${standardRoot})`,
    );
  }

  return Object.freeze({ standardRoot, sealedRoot });
}

/**
 * Ensures the sealed domain directory exists with owner-only (`0o700`) permissions on POSIX.
 * Refuses symlinks, non-directories, wrong owner, or group/world-accessible modes.
 */
export function ensureSealedDir(sealedDir: string): string {
  const trimmed = sealedDir.trim();
  if (!trimmed) {
    throw new PrivacyRefusal('sealed-domain', 'Sealed directory path must be non-empty');
  }
  const resolved = resolve(trimmed);

  if (existsSync(resolved)) {
    const lstat = lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw new PrivacyRefusal('sealed-domain', `Sealed directory must not be a symbolic link: ${resolved}`);
    }
    if (!lstat.isDirectory()) {
      throw new PrivacyRefusal('sealed-domain', `Sealed directory path is not a directory: ${resolved}`);
    }
  } else {
    mkdirSync(resolved, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      chmodSync(resolved, 0o700);
    }
  }

  if (process.platform !== 'win32') {
    const st = statSync(resolved);
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      throw new PrivacyRefusal('sealed-domain', `Sealed directory is not owned by the current user: ${resolved}`);
    }
    const mode = st.mode & 0o777;
    if ((mode & 0o077) !== 0 || (mode & 0o700) !== 0o700) {
      throw new PrivacyRefusal(
        'sealed-domain',
        `Sealed directory must have owner-only 0700 permissions (got 0${mode.toString(8)}): ${resolved}`,
      );
    }
  }

  return realPath(resolved);
}

export type ReaderVersionResult = { readonly ok: true } | { readonly ok: false; readonly required: number; readonly current: number };

/**
 * Verifies the persisted domain `min_reader_version` against the running core reader version.
 * Fails closed when the stored version is higher than current or when either version is invalid.
 */
export function checkReaderVersion(storedMinVersion: number, currentVersion: number = MIN_READER_VERSION): ReaderVersionResult {
  if (
    !Number.isInteger(storedMinVersion) ||
    storedMinVersion < 1 ||
    !Number.isInteger(currentVersion) ||
    currentVersion < 1 ||
    storedMinVersion > currentVersion
  ) {
    return { ok: false, required: storedMinVersion, current: currentVersion };
  }
  return { ok: true };
}

/**
 * Every cross-chat, network, or external channel service that must be structurally closed in the sealed domain
 * (SPLIT §5.4).
 */
export const FORBIDDEN_SEALED_SERVICES = [
  'suggestions',
  'memory',
  'push',
  'alerts',
  'agentsView',
  'meeting',
  'outbox',
  'gateway',
  'share',
  'scheduler',
  'jobs',
  'preview',
] as const;

export type ForbiddenSealedService = (typeof FORBIDDEN_SEALED_SERVICES)[number];

/**
 * Structural channel closure for the sealed domain: returns a Proxy whose every method call or mutation
 * immediately throws `PrivacyRefusal`.
 */
export function disabledChannelService<T extends object = Record<string, (...args: unknown[]) => never>>(
  name: ForbiddenSealedService | string,
): T {
  const refuse = (member?: string | symbol): never => {
    const target = member !== undefined ? `${name}.${String(member)}` : name;
    throw new PrivacyRefusal('sealed-domain', `Channel service "${target}" is disabled in the sealed domain`);
  };

  return new Proxy(Object.freeze({}), {
    get(_target, prop) {
      // Avoid breaking Promise resolution / await when a service object is returned from an async factory.
      if (prop === 'then') return undefined;
      if (prop === Symbol.toStringTag) return `DisabledSealedService(${name})`;
      return (..._args: unknown[]) => refuse(prop);
    },
    apply() {
      return refuse();
    },
    construct() {
      return refuse('constructor');
    },
    set(_target, prop) {
      return refuse(prop);
    },
    deleteProperty(_target, prop) {
      return refuse(prop);
    },
  }) as unknown as T;
}

const PAIR_ID_RE = /^[0-9a-f]{32}$/;

/** Generates a 128-bit cryptographically random hex pairing identifier (`pairId`, SPLIT §5.4). */
export function generatePairId(): string {
  return randomBytes(16).toString('hex');
}

/** Validates a 128-bit lowercase hex pairing identifier. */
export function isValidPairId(id: unknown): id is string {
  return typeof id === 'string' && PAIR_ID_RE.test(id);
}

export interface InstancePrivacyConstraints {
  readonly allowFullAccess: boolean;
  readonly allowUnsandboxedCli: boolean;
}

/**
 * Enforces SPLIT §5.4 instance-wide constraint: while a sealed domain exists on this instance,
 * Full access and unsandboxed CLI execution are refused everywhere on the instance.
 */
export function instancePrivacyConstraints(hasSealedDomain: boolean): InstancePrivacyConstraints {
  if (hasSealedDomain) {
    return Object.freeze({ allowFullAccess: false, allowUnsandboxedCli: false });
  }
  return Object.freeze({ allowFullAccess: true, allowUnsandboxedCli: true });
}

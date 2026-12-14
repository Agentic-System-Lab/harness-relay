/*
 * Sealed launch specification builder & pre-write recheck (SPLIT §5.5, §10 — Core PR C5).
 *
 * - Builds an immutable, fail-closed `SealedLaunchSpec` only after `attestSealedRuntime()` succeeds.
 * - Refuses any `SealedRunPlan` carrying a provider-reported network address or endpoint (SPLIT §5.5:
 *   "伺服器不連 provider 回報的任何位址").
 * - Applies an explicit seccomp policy denying `ptrace`, `process_vm_readv`, `process_vm_writev`, `setns`,
 *   `unshare`, and `AF_UNIX` sockets, drops all capabilities, sets `noNewPrivs: true`, closes inherited FDs
 *   from FD 3 (`closeRangeFromFd: 3`), and strictly allowlists + scrubs environment variables.
 * - Provides `verifyPreWriteRecheck()` to re-verify network, mounts, namespace inodes, and open FDs
 *   immediately before writing any turn content.
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`.
 */
import { posix } from 'node:path';
import type { SealedRunPlan } from '../extensions/contracts';
import {
  findForbiddenEnvKeys,
  verifyMountInfo,
  verifyNamespaceInodes,
  verifyProcNetDev,
  verifyProcNetRoute,
  type AttestationResult,
  type NamespaceInodes,
} from './attest';
import { PrivacyRefusal } from './channels';

export const SEALED_SECCOMP_DENIED_SYSCALLS = ['ptrace', 'process_vm_readv', 'process_vm_writev', 'setns', 'unshare'] as const;

export const SEALED_SECCOMP_DENIED_SOCKET_DOMAINS = ['AF_UNIX'] as const;

export interface SealedLaunchOptions {
  readonly allowedEnvKeys: readonly string[];
  readonly rawEnv: Record<string, string | undefined>;
}

export interface SealedLaunchSpec {
  readonly profile: string;
  readonly holderPid: number;
  readonly inferencePid: number;
  readonly workDir: string;
  readonly noNewPrivs: true;
  readonly capabilities: readonly [];
  readonly closeRangeFromFd: 3;
  readonly seccompDeniedSyscalls: readonly (typeof SEALED_SECCOMP_DENIED_SYSCALLS)[number][];
  readonly seccompDeniedSocketDomains: readonly (typeof SEALED_SECCOMP_DENIED_SOCKET_DOMAINS)[number][];
  readonly mounts: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

const ALLOWED_PLAN_KEYS = new Set(['profile', 'holderPid', 'inferencePid', 'workDir', 'mounts', 'stdioChannel']);

const FORBIDDEN_ENDPOINT_FIELD_RE = /(url|host|addr|address|endpoint|port|socket|network|connect|ip)/i;
const NETWORK_VALUE_RE = /(?:^|\b)(?:https?|wss?|tcp|udp|unix|ipc):\/\/|\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/i;
const ALLOWED_STDIO_CHANNEL_RE = /^(?:stdio|fd:\d+|sealed-stdio:[a-zA-Z0-9._-]+)$/;

function normalizePosix(p: string): string {
  const n = posix.normalize(p);
  return n.length > 1 && n.endsWith('/') ? n.slice(0, -1) : n;
}

function assertSafePlan(plan: SealedRunPlan): void {
  const record = plan as unknown as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!ALLOWED_PLAN_KEYS.has(key)) {
      if (FORBIDDEN_ENDPOINT_FIELD_RE.test(key)) {
        throw new PrivacyRefusal('sealed-runtime', `SealedRunPlan must not supply provider network field "${key}"`);
      }
      throw new PrivacyRefusal('sealed-runtime', `SealedRunPlan contains unexpected field "${key}"`);
    }
  }

  if (typeof plan.profile !== 'string' || !plan.profile.trim()) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan requires a non-empty profile');
  }
  if (!Number.isInteger(plan.holderPid) || plan.holderPid < 1) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan requires a valid positive holderPid');
  }
  if (!Number.isInteger(plan.inferencePid) || plan.inferencePid < 1) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan requires a valid positive inferencePid');
  }
  if (typeof plan.workDir !== 'string' || !plan.workDir.startsWith('/') || plan.workDir.split('/').includes('..')) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan requires a normalized absolute POSIX workDir');
  }
  if (!Array.isArray(plan.mounts)) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan requires a mounts array');
  }
  for (const m of plan.mounts) {
    if (typeof m !== 'string' || !m.startsWith('/') || m.split('/').includes('..')) {
      throw new PrivacyRefusal('sealed-runtime', `SealedRunPlan contains invalid mount path "${String(m)}"`);
    }
  }
  const normWorkDir = normalizePosix(plan.workDir);
  const workDirCovered = plan.mounts.some((m) => {
    const normMount = normalizePosix(m);
    if (normMount === '/') return normWorkDir === '/';
    return normWorkDir === normMount || normWorkDir.startsWith(`${normMount}/`);
  });
  if (!workDirCovered) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan workDir must be covered by a declared mount in plan.mounts');
  }
  if (plan.stdioChannel !== undefined) {
    if (typeof plan.stdioChannel !== 'string' || !ALLOWED_STDIO_CHANNEL_RE.test(plan.stdioChannel)) {
      throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan stdioChannel must match the strict stdio/fd/sealed-stdio allowlist');
    }
  }
  if (NETWORK_VALUE_RE.test(plan.workDir) || plan.mounts.some((m) => NETWORK_VALUE_RE.test(m))) {
    throw new PrivacyRefusal('sealed-runtime', 'SealedRunPlan must not embed network endpoints');
  }
}

/**
 * Builds an immutable `SealedLaunchSpec` after verifying attestation passed, the plan supplies no
 * provider-reported network address, and the allowlisted environment passes `verifySealedEnv()`.
 */
export function buildSealedLaunchSpec(plan: SealedRunPlan, attestation: AttestationResult, opts: SealedLaunchOptions): SealedLaunchSpec {
  if (!attestation.ok) {
    throw new PrivacyRefusal('sealed-runtime', `Sealed launch refused (${attestation.reason}): ${attestation.detail}`);
  }

  assertSafePlan(plan);

  const filteredEnv: Record<string, string> = {};
  for (const key of opts.allowedEnvKeys) {
    if (!Object.prototype.hasOwnProperty.call(opts.rawEnv, key)) continue;
    const val = opts.rawEnv[key];
    if (typeof val === 'string') {
      filteredEnv[key] = val;
    }
  }

  const badEnv = findForbiddenEnvKeys(filteredEnv);
  if (badEnv.length > 0) {
    throw new PrivacyRefusal(
      'sealed-runtime',
      `Sealed launch refused: allowlisted environment includes forbidden variables (${badEnv.join(', ')})`,
    );
  }

  return Object.freeze({
    profile: plan.profile.trim(),
    holderPid: plan.holderPid,
    inferencePid: plan.inferencePid,
    workDir: plan.workDir,
    noNewPrivs: true as const,
    capabilities: Object.freeze([] as const),
    closeRangeFromFd: 3 as const,
    seccompDeniedSyscalls: Object.freeze([...SEALED_SECCOMP_DENIED_SYSCALLS]),
    seccompDeniedSocketDomains: Object.freeze([...SEALED_SECCOMP_DENIED_SOCKET_DOMAINS]),
    mounts: Object.freeze([...plan.mounts]),
    env: Object.freeze(filteredEnv),
  });
}

export interface PreWriteSnapshot {
  readonly procNetDev: string | null;
  readonly procNetRoute: string | null;
  readonly mountInfo: string | null;
  readonly allowedMountPrefixes: readonly string[];
  readonly forbiddenMountSubstrings?: readonly string[];
  readonly xdgRuntimeDir?: string;
  readonly nsInodes: NamespaceInodes | null;
  readonly openFds: readonly number[] | null;
}

export type PreWriteRecheckResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'network' | 'mounts' | 'namespaces' | 'fds'; readonly detail: string };

function normalizeFds(fds: readonly number[] | null): number[] | null {
  if (!Array.isArray(fds)) return null;
  const unique = new Set<number>();
  for (const fd of fds) {
    if (!Number.isInteger(fd) || fd < 0) return null;
    unique.add(fd);
  }
  return [...unique].sort((a, b) => a - b);
}

/**
 * Re-verifies network isolation, mounts, namespace inodes, and open FDs right before writing turn content
 * (SPLIT §5.5 step 4). Fails closed on any drift or unreadable snapshot.
 */
export function verifyPreWriteRecheck(baseline: PreWriteSnapshot, current: PreWriteSnapshot): PreWriteRecheckResult {
  if (
    current.procNetDev === null ||
    !verifyProcNetDev(current.procNetDev) ||
    current.procNetRoute === null ||
    !verifyProcNetRoute(current.procNetRoute)
  ) {
    return {
      ok: false,
      reason: 'network',
      detail: 'Pre-write recheck failed: network namespace no longer loopback-only or unreadable',
    };
  }

  if (
    baseline.mountInfo === null ||
    current.mountInfo === null ||
    !verifyMountInfo(current.mountInfo, baseline.allowedMountPrefixes, baseline.forbiddenMountSubstrings, {
      ...(baseline.xdgRuntimeDir !== undefined ? { xdgRuntimeDir: baseline.xdgRuntimeDir } : {}),
    })
  ) {
    return {
      ok: false,
      reason: 'mounts',
      detail: 'Pre-write recheck failed: mount namespace drifted outside allowlist or unreadable',
    };
  }

  if (!verifyNamespaceInodes(baseline.nsInodes, current.nsInodes)) {
    return {
      ok: false,
      reason: 'namespaces',
      detail: 'Pre-write recheck failed: namespace inodes unreadable or changed since baseline',
    };
  }

  const baseFds = normalizeFds(baseline.openFds);
  const currFds = normalizeFds(current.openFds);
  if (!baseFds || !currFds || baseFds.length !== currFds.length || baseFds.some((fd, i) => fd !== currFds[i])) {
    return {
      ok: false,
      reason: 'fds',
      detail: 'Pre-write recheck failed: open file descriptor set unreadable or changed since baseline',
    };
  }

  return { ok: true };
}

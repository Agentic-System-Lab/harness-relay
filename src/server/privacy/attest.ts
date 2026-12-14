/*
 * Linux runtime attestation (SPLIT §5.5, §10, §12 v1.3 — Core PR C5).
 *
 * Pure, cross-platform testable verifiers over Linux `/proc` snapshots plus a live Linux `/proc` reader:
 * - Platform gate: Linux kernel >= 5.3 (for `pidfd_open`); non-Linux or older kernels fail with `'platform'`.
 * - Network isolation: `/proc/net/dev` has only `lo`; `/proc/net/route` has zero routes to non-`lo` devices.
 * - Mount isolation: `/proc/<pid>/mountinfo` stays strictly within `allowedMountPrefixes` and never exposes
 *   `/run`, `docker.sock`, `XDG_RUNTIME_DIR`, or caller-supplied forbidden paths (such as host `DATA_DIR`).
 * - Environment scrubbing: rejects `LD_*`, `*_PROXY` (case-insensitive), `NODE_OPTIONS`, `PYTHONPATH`,
 *   `PYTHONSTARTUP`, `PERL5OPT`, `RUBYOPT`, and every cloud model key in `MODEL_KEY_VARS`.
 * - Namespace binding: verifies `user`, `pid`, `net`, and `mnt` namespace inodes are readable and unchanged
 *   before and after full attestation (v1.3: unreadable `/proc` fails with `'attestation'`).
 *
 * INVARIANT (SPLIT §6.1): This module NEVER imports `../extensions/server`.
 */
import { readFileSync, readlinkSync } from 'node:fs';
import { posix } from 'node:path';
import { MODEL_KEY_VARS } from '../agentEnv';

const MIN_LINUX_MAJOR = 5;
const MIN_LINUX_MINOR = 3;

const FORBIDDEN_EXACT_ENV_KEYS = new Set([
  'NODE_OPTIONS',
  'PYTHONPATH',
  'PYTHONSTARTUP',
  'PERL5OPT',
  'RUBYOPT',
  ...MODEL_KEY_VARS.map((k) => k.toUpperCase()),
]);

export type PlatformCheckResult = { readonly ok: true } | { readonly ok: false; readonly reason: 'platform'; readonly detail: string };

/**
 * Checks whether the host OS and kernel support Linux `pidfd_open` (Linux >= 5.3).
 */
export function checkLinuxPlatform(platform: NodeJS.Platform, kernelRelease: string): PlatformCheckResult {
  if (platform !== 'linux') {
    return {
      ok: false,
      reason: 'platform',
      detail: `Sealed runtime requires Linux (got "${platform}")`,
    };
  }
  const match = /^(\d+)\.(\d+)/.exec(kernelRelease.trim());
  if (!match) {
    return {
      ok: false,
      reason: 'platform',
      detail: `Unable to parse Linux kernel version from "${kernelRelease}"`,
    };
  }
  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major < MIN_LINUX_MAJOR || (major === MIN_LINUX_MAJOR && minor < MIN_LINUX_MINOR)) {
    return {
      ok: false,
      reason: 'platform',
      detail: `Linux kernel >= ${MIN_LINUX_MAJOR}.${MIN_LINUX_MINOR} required for pidfd_open (got "${kernelRelease}")`,
    };
  }
  return { ok: true };
}

/**
 * Parses `/proc/net/dev` and returns `true` ONLY when the standard two-line header is present
 * (`Inter-|` on line 0 and `face |` on line 1), at least one interface follows, and every listed
 * network interface is `lo`. Never skips arbitrary later lines containing `|`.
 */
export function verifyProcNetDev(content: string): boolean {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 3) return false;
  if (!lines[0]!.includes('Inter-|') || !lines[1]!.includes('face |')) return false;

  let count = 0;
  for (let i = 2; i < lines.length; i++) {
    const line = lines[i]!;
    const colon = line.indexOf(':');
    if (colon <= 0) return false;
    const iface = line.slice(0, colon).trim();
    if (iface !== 'lo') return false;
    count++;
  }
  return count > 0;
}

/**
 * Parses `/proc/net/route` and returns `true` ONLY when the header is present and there are ZERO routes
 * pointing to any non-loopback interface (only header or `lo` rows).
 */
export function verifyProcNetRoute(content: string): boolean {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return false;
  if (!/^Iface\b/.test(lines[0]!)) return false;

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i]!.split(/\s+/);
    const iface = cols[0];
    if (!iface || iface !== 'lo') return false;
  }
  return true;
}

/** Unescapes octal sequences (`\040`, `\134`, etc.) as emitted by Linux `/proc/<pid>/mountinfo`. */
function unescapeMountField(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_m, oct: string) => String.fromCharCode(parseInt(oct, 8)));
}

function normalizePosixMountPath(raw: string): string | null {
  if (!raw.startsWith('/')) return null;
  if (raw.split('/').includes('..')) return null;
  const norm = posix.normalize(raw);
  if (!norm.startsWith('/')) return null;
  return norm.length > 1 && norm.endsWith('/') ? norm.slice(0, -1) : norm;
}

function pathMatchesPrefix(target: string, prefix: string): boolean {
  // Root prefix `'/'` matches ONLY `'/'` itself, never arbitrary subdirectories.
  if (prefix === '/') return target === '/';
  return target === prefix || target.startsWith(`${prefix}/`);
}

const FORBIDDEN_MOUNT_FS_TYPES = new Set([
  'virtiofs',
  '9p',
  'nfs',
  'nfs4',
  'cifs',
  'smb3',
  'fuse.sshfs',
  'fuse.gvfsd-fuse',
  'afs',
  'ceph',
  'glusterfs',
  'lustre',
  'davfs',
  'vboxsf',
  'vmhgfs',
]);

export interface VerifyMountInfoOptions {
  /** Optional resolved `$XDG_RUNTIME_DIR` path to forbid across mount points, fs roots, and mount sources. */
  readonly xdgRuntimeDir?: string;
}

function violatesForbiddenPath(normPath: string, normalizedForbidden: readonly string[]): boolean {
  if (normPath === '/run' || normPath.startsWith('/run/')) return true;
  if (normPath === '/var/run' || normPath.startsWith('/var/run/')) return true;
  if (normPath.includes('docker.sock')) return true;
  if (normPath.includes('XDG_RUNTIME_DIR')) return true;

  for (const bad of normalizedForbidden) {
    if (bad.startsWith('/')) {
      const badNorm = normalizePosixMountPath(bad);
      if (!badNorm) return true;
      if (badNorm === '/' || pathMatchesPrefix(normPath, badNorm)) return true;
    } else if (normPath.includes(bad)) {
      return true;
    }
  }
  return false;
}

function violatesForbiddenSource(source: string, normalizedForbidden: readonly string[]): boolean {
  if (source.startsWith('/')) {
    const norm = normalizePosixMountPath(source);
    if (!norm) return true;
    return violatesForbiddenPath(norm, normalizedForbidden);
  }
  if (source.includes('/run/') || source.includes('/var/run') || source.includes('docker.sock') || source.includes('XDG_RUNTIME_DIR')) {
    return true;
  }
  for (const bad of normalizedForbidden) {
    if (bad.startsWith('/')) {
      const badNorm = normalizePosixMountPath(bad);
      if (!badNorm) return true;
      if (badNorm !== '/' && source.includes(badNorm)) return true;
    } else if (source.includes(bad)) {
      return true;
    }
  }
  return false;
}

/**
 * Parses `/proc/<pid>/mountinfo` and rejects any mount entry that:
 * - is malformed, non-absolute, or contains `..` traversal in fs root (`fields[3]`) or mount point (`fields[4]`);
 * - uses a network or host-sharing filesystem type (`virtiofs`, `9p`, `nfs`, `cifs`, `fuse.sshfs`, etc.);
 * - exposes `/run`, `/var/run`, `docker.sock`, `XDG_RUNTIME_DIR` (literal or resolved `xdgRuntimeDir`), or any
 *   caller-supplied forbidden path/substring via mount point (`fields[4]`), fs root (`fields[3]`), or mount
 *   source (`fields[sepIndex + 2]`);
 * - places the mount point outside `allowedMountPrefixes`.
 */
export function verifyMountInfo(
  content: string,
  allowedMountPrefixes: readonly string[],
  forbiddenSubstrings: readonly string[] = [],
  options: VerifyMountInfoOptions = {},
): boolean {
  if (allowedMountPrefixes.length === 0) return false;

  const allowedPrefixes: string[] = [];
  for (const rawPrefix of allowedMountPrefixes) {
    const norm = normalizePosixMountPath(rawPrefix.trim());
    if (!norm) return false;
    allowedPrefixes.push(norm);
  }

  const normalizedForbidden = forbiddenSubstrings.map((s) => s.trim()).filter((s) => s.length > 0);
  if (options.xdgRuntimeDir !== undefined) {
    const trimmedXdg = options.xdgRuntimeDir.trim();
    if (trimmedXdg) {
      const normXdg = normalizePosixMountPath(trimmedXdg);
      if (!normXdg) return false;
      normalizedForbidden.push(normXdg);
    }
  }

  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length === 0) return false;

  for (const line of lines) {
    const fields = line.split(' ');
    // mountinfo has at least 6 fields before `-` and 3 fields after `-`.
    const sepIndex = fields.indexOf('-');
    if (sepIndex < 6 || fields.length < sepIndex + 4) return false;

    const rawFsRoot = unescapeMountField(fields[3]!);
    const fsRoot = normalizePosixMountPath(rawFsRoot);
    if (!fsRoot) return false;

    const rawMountPoint = unescapeMountField(fields[4]!);
    const mountPoint = normalizePosixMountPath(rawMountPoint);
    if (!mountPoint) return false;

    const fsType = unescapeMountField(fields[sepIndex + 1]!)
      .trim()
      .toLowerCase();
    if (!fsType || FORBIDDEN_MOUNT_FS_TYPES.has(fsType)) return false;

    const mountSource = unescapeMountField(fields[sepIndex + 2]!);

    if (violatesForbiddenPath(mountPoint, normalizedForbidden)) return false;
    if (violatesForbiddenPath(fsRoot, normalizedForbidden)) return false;
    if (violatesForbiddenSource(mountSource, normalizedForbidden)) return false;

    if (!allowedPrefixes.some((prefix) => pathMatchesPrefix(mountPoint, prefix))) {
      return false;
    }
  }

  return true;
}

/**
 * Returns every forbidden environment variable name present (defined) in `env`, without reading values.
 */
export function findForbiddenEnvKeys(env: Record<string, string | undefined>): string[] {
  const bad: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (upper.startsWith('LD_') || upper.endsWith('_PROXY') || FORBIDDEN_EXACT_ENV_KEYS.has(upper)) {
      bad.push(key);
    }
  }
  return bad;
}

/**
 * Verifies that `env` contains none of `LD_*`, `*_PROXY` (case-insensitive), `NODE_OPTIONS`,
 * `PYTHONPATH`, `PYTHONSTARTUP`, `PERL5OPT`, `RUBYOPT`, or any cloud model key in `MODEL_KEY_VARS`.
 */
export function verifySealedEnv(env: Record<string, string | undefined>): boolean {
  return findForbiddenEnvKeys(env).length === 0;
}

export interface NamespaceInodes {
  readonly user: string;
  readonly pid: string;
  readonly net: string;
  readonly mnt: string;
}

const REQUIRED_NAMESPACES = ['user', 'pid', 'net', 'mnt'] as const;

/**
 * Verifies both namespace snapshots exist (procfs readable) and all four namespace inodes
 * (`user`, `pid`, `net`, `mnt`) are non-empty and identical.
 */
export function verifyNamespaceInodes(before: NamespaceInodes | null | undefined, after: NamespaceInodes | null | undefined): boolean {
  if (!before || !after) return false;
  for (const ns of REQUIRED_NAMESPACES) {
    const a = before[ns]?.trim();
    const b = after[ns]?.trim();
    if (!a || !b || a !== b) return false;
  }
  return true;
}

export interface AttestationSnapshot {
  readonly platform: NodeJS.Platform;
  readonly kernelRelease: string;
  readonly procNetDev: string | null;
  readonly procNetRoute: string | null;
  readonly mountInfo: string | null;
  readonly allowedMountPrefixes: readonly string[];
  readonly forbiddenMountSubstrings?: readonly string[];
  /** Optional resolved `$XDG_RUNTIME_DIR` path forbidden across mount entries. */
  readonly xdgRuntimeDir?: string;
  readonly env: Record<string, string | undefined>;
  readonly nsBefore: NamespaceInodes | null;
  readonly nsAfter: NamespaceInodes | null;
}

export type AttestationResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: 'platform' | 'attestation'; readonly detail: string };

/**
 * Full sealed runtime attestation (modelled in `bend/privacy.bend`, `attestation_ok`).
 * Checks platform first (`reason: 'platform'`), then procfs network, mounts, env, and namespace inodes
 * (`reason: 'attestation'`). Fails closed on every unreadable or invalid field.
 */
export function attestSealedRuntime(input: AttestationSnapshot): AttestationResult {
  const plat = checkLinuxPlatform(input.platform, input.kernelRelease);
  if (!plat.ok) return plat;

  if (input.procNetDev === null || !verifyProcNetDev(input.procNetDev)) {
    return {
      ok: false,
      reason: 'attestation',
      detail: 'Network interface attestation failed: /proc/net/dev unreadable or contains non-loopback interfaces',
    };
  }

  if (input.procNetRoute === null || !verifyProcNetRoute(input.procNetRoute)) {
    return {
      ok: false,
      reason: 'attestation',
      detail: 'Routing table attestation failed: /proc/net/route unreadable or contains non-loopback routes',
    };
  }

  if (
    input.mountInfo === null ||
    !verifyMountInfo(input.mountInfo, input.allowedMountPrefixes, input.forbiddenMountSubstrings, {
      ...(input.xdgRuntimeDir !== undefined ? { xdgRuntimeDir: input.xdgRuntimeDir } : {}),
    })
  ) {
    return {
      ok: false,
      reason: 'attestation',
      detail: 'Mount table attestation failed: /proc/<pid>/mountinfo unreadable or contains disallowed mounts',
    };
  }

  const badEnv = findForbiddenEnvKeys(input.env);
  if (badEnv.length > 0) {
    return {
      ok: false,
      reason: 'attestation',
      detail: `Environment attestation failed: forbidden variables present (${badEnv.join(', ')})`,
    };
  }

  if (!verifyNamespaceInodes(input.nsBefore, input.nsAfter)) {
    return {
      ok: false,
      reason: 'attestation',
      detail: 'Namespace inode attestation failed: /proc/<pid>/ns unreadable or changed during attestation',
    };
  }

  return { ok: true };
}

/**
 * Live Linux `/proc/<pid>/ns/*` reader. Returns `null` if `pid` is invalid or any namespace link cannot be read
 * (v1.3: unreadable `/proc` fails closed as `unhealthy(attestation)`).
 */
export function readProcNamespaceInodes(pid: number): NamespaceInodes | null {
  if (!Number.isInteger(pid) || pid < 1) return null;
  try {
    return Object.freeze({
      user: readlinkSync(`/proc/${pid}/ns/user`),
      pid: readlinkSync(`/proc/${pid}/ns/pid`),
      net: readlinkSync(`/proc/${pid}/ns/net`),
      mnt: readlinkSync(`/proc/${pid}/ns/mnt`),
    });
  } catch {
    return null;
  }
}

export interface LiveProcSnapshot {
  readonly procNetDev: string | null;
  readonly procNetRoute: string | null;
  readonly mountInfo: string | null;
  readonly nsInodes: NamespaceInodes | null;
}

/**
 * Reads a live Linux `/proc/<pid>` snapshot for attestation or pre-write recheck.
 * Any unreadable file yields `null` so the attester fails closed.
 */
export function readLiveProcSnapshot(pid: number): LiveProcSnapshot {
  if (!Number.isInteger(pid) || pid < 1) {
    return { procNetDev: null, procNetRoute: null, mountInfo: null, nsInodes: null };
  }
  const safeRead = (path: string): string | null => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  };
  return {
    procNetDev: safeRead(`/proc/${pid}/net/dev`),
    procNetRoute: safeRead(`/proc/${pid}/net/route`),
    mountInfo: safeRead(`/proc/${pid}/mountinfo`),
    nsInodes: readProcNamespaceInodes(pid),
  };
}

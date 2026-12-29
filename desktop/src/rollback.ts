/**
 * Desktop app update rollback: keeps a recoverable snapshot of the previous version and its database
 * before each update so the user can roll back cleanly if the new version has issues (from Settings,
 * the tray menu, or a post-update startup failure dialog).
 *
 * - macOS: keeps the swapped-out `.app` bundle (`.<name>.previous`) beside the installed app; rolling
 *   back verifies its signature/Team ID/bundle ID/version and swaps it back atomically.
 * - Linux: copies the previous AppImage into `userData/rollback/previous.AppImage` with its SHA-256
 *   before replacing; rolling back verifies the SHA-256 and places it back (restoring versioned names).
 * - Windows: caches each verified NSIS `.exe` installer as `current-installer.exe` so the next update
 *   promotes it to `previous-installer.exe` for offline rollback; on a first upgrade from a build that
 *   had not cached its own installer yet, rolling back falls back to fetching the previous release's
 *   official signed `.exe` from Mirror / GitHub (checked by SHA-256 + Authenticode publisher CN).
 * - Database: after stopping the server during an update, snapshots `relay.db` into
 *   `dataDir/rollback/pre-update.db` (protected from agents by `protectedReads()`). On rollback, if
 *   the SQLite `PRAGMA user_version` has not advanced, the live database is left untouched so new
 *   conversations are preserved; if it has advanced (or on crash-on-launch recovery), the user can
 *   restore the pre-update snapshot after saving a safety copy (`before-rollback-*.db`) first.
 *
 * Nothing here imports Electron, so every rule and file operation is unit-tested in Vitest.
 */
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { RELEASES_PAGE } from '../../site/assets/downloads.js';
import { parseVersion } from '../../scripts/release';
import type { RollbackOffer } from '../../src/shared/types';
import type { StartError } from './supervisor';
import { macStaging, sha256Of, UpdateError, writable } from './update';

export type RollbackPlatformKind = 'mac' | 'win' | 'linux';

export interface RollbackDbSnapshot {
  /** Native path (or WSL POSIX path when `runtime === 'wsl'`) to `pre-update.db`. */
  file: string;
  /** Runtime whose database was snapshotted. */
  runtime: 'native' | 'wsl';
  /** SQLite `PRAGMA user_version` of `relay.db` before the new version started. */
  schemaVersion: number;
}

export interface RollbackRecord {
  format: 1;
  /** The previous release version (e.g. `2026-12-28.1`). */
  previousVersion: string;
  /** The previous version's semver (`app.getVersion()`). */
  previousSemver: string;
  /** The version updated to (e.g. `2026-12-29.1`). */
  updatedToVersion: string;
  /** The semver updated to. */
  updatedToSemver: string;
  /** Epoch ms when the update was applied. */
  updatedAt: number;
  /** Platform mechanism used for this backup. */
  kind: RollbackPlatformKind;
  /**
   * Local backup path when available (pinned by `validateRollbackRecord`):
   * - mac: `.<name>.previous` beside the app
   * - linux: `userData/rollback/previous.AppImage`
   * - win: `userData/rollback/previous-installer.exe` (undefined on first upgrade -> online fallback)
   */
  backupPath?: string;
  /** Lowercase hex SHA-256 of `backupPath` (linux AppImage, win installer). */
  backupSha256?: string;
  /** Linux: path of the AppImage before the update (restores version-named filenames). */
  previousAppImagePath?: string;
  /** Pre-update database snapshot. */
  dbSnapshot?: RollbackDbSnapshot;
  /**
   * Set to `true` when the update finishes; cleared once the new version's server reaches `running`.
   * While `true`, a server startup failure offers one-click rollback right from the error dialog.
   */
  pendingVerification?: boolean;
}

/** Metadata for Windows' cached installer of the currently installed version. */
export interface CurrentWinInstallerMeta {
  version: string;
  semver: string;
  sha256: string;
  assetName: string;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const PLAIN_FILE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SQLITE_MAGIC = 'SQLite format 3\0';

/** Replaces any non-filename-safe character with `_` so version strings never traverse paths. */
export function sanitizeVersionSegment(version: string): string {
  const safe = version.replace(/[^A-Za-z0-9._-]/g, '_');
  return safe && !/^\.+$/.test(safe) ? safe : 'unknown';
}

// --- Paths ----------------------------------------------------------------------------------

export function rollbackDir(userData: string): string {
  return join(userData, 'rollback');
}

/** GitHub release page for a given tag (falls back to the releases index when not a release tag). */
export function releaseTagPage(version: string): string {
  return parseVersion(version).ok ? `${RELEASES_PAGE}/tag/${version}` : RELEASES_PAGE;
}

export function rollbackStateFile(userData: string): string {
  return join(rollbackDir(userData), 'state.json');
}

export function currentWinInstallerMetaFile(userData: string): string {
  return join(rollbackDir(userData), 'current-installer.json');
}

export function currentWinInstallerFile(userData: string): string {
  return join(rollbackDir(userData), 'current-installer.exe');
}

export function previousWinInstallerFile(userData: string): string {
  return join(rollbackDir(userData), 'previous-installer.exe');
}

export function previousAppImageFile(userData: string): string {
  return join(rollbackDir(userData), 'previous.AppImage');
}

export function dbRollbackDir(dataDir: string): string {
  return join(dataDir, 'rollback');
}

export function preUpdateDbFile(dataDir: string): string {
  return join(dbRollbackDir(dataDir), 'pre-update.db');
}

// --- Atomic JSON persistence ----------------------------------------------------------------

function writeJsonAtomic(file: string, data: unknown): void {
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}

function isPlainString(v: unknown): v is string {
  return typeof v === 'string' && v.trim().length > 0;
}

function parseDbSnapshot(raw: unknown): RollbackDbSnapshot | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const s = raw as Record<string, unknown>;
  if (!isPlainString(s.file)) return undefined;
  if (s.runtime !== 'native' && s.runtime !== 'wsl') return undefined;
  if (typeof s.schemaVersion !== 'number' || !Number.isInteger(s.schemaVersion) || s.schemaVersion < 0) return undefined;
  return {
    file: s.file,
    runtime: s.runtime,
    schemaVersion: s.schemaVersion,
  };
}

export function parseRollbackState(text: string | undefined): RollbackRecord | undefined {
  if (!text) return undefined;
  let raw: Record<string, unknown>;
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    raw = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if (raw.format !== 1) return undefined;
  if (raw.kind !== 'mac' && raw.kind !== 'win' && raw.kind !== 'linux') return undefined;
  if (
    !isPlainString(raw.previousVersion) ||
    !isPlainString(raw.previousSemver) ||
    !isPlainString(raw.updatedToVersion) ||
    !isPlainString(raw.updatedToSemver)
  ) {
    return undefined;
  }
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || raw.updatedAt <= 0) return undefined;
  const sha = typeof raw.backupSha256 === 'string' ? raw.backupSha256.toLowerCase() : undefined;
  if (sha !== undefined && !SHA256_HEX.test(sha)) return undefined;
  const dbSnapshot = parseDbSnapshot(raw.dbSnapshot);
  return {
    format: 1,
    previousVersion: raw.previousVersion.trim(),
    previousSemver: raw.previousSemver.trim(),
    updatedToVersion: raw.updatedToVersion.trim(),
    updatedToSemver: raw.updatedToSemver.trim(),
    updatedAt: Math.floor(raw.updatedAt),
    kind: raw.kind,
    ...(isPlainString(raw.backupPath) ? { backupPath: raw.backupPath } : {}),
    ...(sha ? { backupSha256: sha } : {}),
    ...(isPlainString(raw.previousAppImagePath) ? { previousAppImagePath: raw.previousAppImagePath } : {}),
    ...(dbSnapshot ? { dbSnapshot } : {}),
    ...(raw.pendingVerification === true ? { pendingVerification: true } : {}),
  };
}

export function loadRollbackState(userData: string): RollbackRecord | undefined {
  try {
    return parseRollbackState(readFileSync(rollbackStateFile(userData), 'utf8'));
  } catch {
    return undefined;
  }
}

export function saveRollbackState(userData: string, record: RollbackRecord): void {
  writeJsonAtomic(rollbackStateFile(userData), record);
}

export function clearRollbackState(userData: string): void {
  rmSync(rollbackStateFile(userData), { force: true });
}

// --- Validation & Offer ---------------------------------------------------------------------

export type RollbackValidation = { valid: true; offline: boolean } | { valid: false; reason: string };

/**
 * Checks whether `record` applies to the currently running app and can actually be executed on this
 * system. Stale records (e.g. after the user already rolled back, or installed another version by hand)
 * and tampered backup paths outside the expected locations fail validation so they are never executed.
 */
export function validateRollbackRecord(
  record: RollbackRecord | undefined,
  o: {
    platform: NodeJS.Platform;
    packaged: boolean;
    currentVersion: string;
    currentSemver: string;
    userData?: string;
    macApp?: string;
    appImage?: string;
    canWrite?: (dir: string) => boolean;
    exists?: (path: string) => boolean;
  },
): RollbackValidation {
  if (!record) return { valid: false, reason: 'no-record' };
  if (!o.packaged) return { valid: false, reason: 'not-packaged' };
  const matchesRunning = record.updatedToVersion === o.currentVersion || record.updatedToSemver === o.currentSemver;
  if (!matchesRunning) return { valid: false, reason: 'version-mismatch' };
  if (record.previousVersion === o.currentVersion || record.previousSemver === o.currentSemver) {
    return { valid: false, reason: 'same-version' };
  }
  const checkExists = o.exists ?? existsSync;
  const checkWrite = o.canWrite ?? writable;

  if (o.platform === 'darwin') {
    if (record.kind !== 'mac' || !o.macApp) return { valid: false, reason: 'platform-mismatch' };
    const expectedPrev = macStaging(o.macApp).previous;
    if (record.backupPath !== expectedPrev) return { valid: false, reason: 'backup-path-mismatch' };
    if (!checkExists(expectedPrev)) return { valid: false, reason: 'backup-missing' };
    if (!checkWrite(dirname(o.macApp))) return { valid: false, reason: 'read-only' };
    return { valid: true, offline: true };
  }
  if (o.platform === 'linux') {
    if (record.kind !== 'linux' || !o.appImage) return { valid: false, reason: 'platform-mismatch' };
    if (!record.backupPath || !record.backupSha256) return { valid: false, reason: 'backup-missing' };
    if (o.userData && record.backupPath !== previousAppImageFile(o.userData)) {
      return { valid: false, reason: 'backup-path-mismatch' };
    }
    if (!checkExists(record.backupPath)) return { valid: false, reason: 'backup-missing' };
    if (!checkWrite(dirname(o.appImage))) return { valid: false, reason: 'read-only' };
    return { valid: true, offline: true };
  }
  if (o.platform === 'win32') {
    if (record.kind !== 'win') return { valid: false, reason: 'platform-mismatch' };
    const expectedWinPrev = o.userData ? previousWinInstallerFile(o.userData) : undefined;
    const pinnedMatch = !expectedWinPrev || record.backupPath === expectedWinPrev;
    const hasLocal = Boolean(record.backupPath && pinnedMatch && record.backupSha256 && checkExists(record.backupPath));
    if (hasLocal) return { valid: true, offline: true };
    // First upgrade from a build that did not cache its own installer: can roll back by fetching that
    // release tag's signed installer from Mirror / GitHub.
    if (parseVersion(record.previousVersion).ok) return { valid: true, offline: false };
    return { valid: false, reason: 'no-installer-source' };
  }
  return { valid: false, reason: 'unsupported-platform' };
}

export function toRollbackOffer(record: RollbackRecord, o: { offline: boolean; schemaChanged?: boolean }): RollbackOffer {
  return {
    version: record.previousVersion,
    updatedAt: record.updatedAt,
    offline: o.offline,
    ...(o.schemaChanged ? { schemaChanged: true } : {}),
  };
}

/**
 * Whether a server startup failure right after an update should offer one-click rollback in the error
 * dialog. Never fires for `port-in-use` (another instance/server holds the port) or after the new
 * version has already passed verification once.
 */
export function shouldOfferCrashRollback(o: { record: RollbackRecord | undefined; error: StartError; alreadyPrompted: boolean }): boolean {
  if (!o.record?.pendingVerification || o.alreadyPrompted) return false;
  return o.error.kind === 'exited' || o.error.kind === 'timeout';
}

// --- SQLite user_version inspection (header + streaming WAL with checksum verification) -----

/** SQLite WAL cumulative checksum over an 8-byte-aligned slice of `buf`. */
function walChecksum(buf: Buffer, start: number, len: number, s0: number, s1: number, bigEndian: boolean): [number, number] {
  let a = s0 >>> 0;
  let b = s1 >>> 0;
  const end = start + len;
  for (let i = start; i < end; i += 8) {
    const x0 = bigEndian ? buf.readUInt32BE(i) : buf.readUInt32LE(i);
    const x1 = bigEndian ? buf.readUInt32BE(i + 4) : buf.readUInt32LE(i + 4);
    a = (a + x0 + b) >>> 0;
    b = (b + x1 + a) >>> 0;
  }
  return [a, b];
}

/**
 * Reads SQLite's `PRAGMA user_version` directly from `dbFile` (and any non-empty `-wal` file beside it)
 * without opening a SQLite connection or taking advisory locks. Returns `undefined` when the file is
 * missing or not a valid SQLite 3 database.
 */
export function readSqliteUserVersion(dbFile: string): number | undefined {
  let fd: number | undefined;
  let header: Buffer;
  try {
    fd = openSync(dbFile, 'r');
    header = Buffer.alloc(100);
    const n = readSync(fd, header, 0, 100, 0);
    if (n < 100) return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
  if (header.subarray(0, 16).toString('latin1') !== SQLITE_MAGIC) return undefined;
  const rawPageSize = header.readUInt16BE(16);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  let userVersion = header.readUInt32BE(60);

  // If a non-empty WAL exists (e.g. after an ungraceful exit), stream-scan for a newer committed page-1 frame.
  const walFile = `${dbFile}-wal`;
  try {
    const st = statSync(walFile);
    if (st.size >= 32 + 24 + 100) {
      const walVersion = readUserVersionFromWal(walFile, st.size, pageSize);
      if (walVersion !== undefined) userVersion = walVersion;
    }
  } catch {
    /* no WAL */
  }
  return userVersion;
}

/**
 * Streams a SQLite WAL file one frame at a time (constant memory regardless of WAL size), verifies
 * the header checksum, frame salts, and cumulative frame checksums per the SQLite WAL specification,
 * and returns the latest committed page-1 `user_version` (offset 60..63), or `undefined`.
 */
function readUserVersionFromWal(walFile: string, fileSize: number, expectedPageSize: number): number | undefined {
  let fd: number | undefined;
  try {
    fd = openSync(walFile, 'r');
    const hdr = Buffer.alloc(32);
    if (readSync(fd, hdr, 0, 32, 0) < 32) return undefined;
    const magic = hdr.readUInt32BE(0);
    if (magic !== 0x377f0682 && magic !== 0x377f0683) return undefined;
    const bigEndian = magic === 0x377f0683;
    const [hdrS0, hdrS1] = walChecksum(hdr, 0, 24, 0, 0, bigEndian);
    if (hdrS0 !== hdr.readUInt32BE(24) || hdrS1 !== hdr.readUInt32BE(28)) return undefined;

    const walPageSize = hdr.readUInt32BE(8);
    const pageSize = walPageSize >= 512 && walPageSize <= 65536 ? walPageSize : expectedPageSize;
    if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0) return undefined;
    const salt1 = hdr.readUInt32BE(16);
    const salt2 = hdr.readUInt32BE(20);
    const frameSize = 24 + pageSize;
    const frameBuf = Buffer.alloc(frameSize);

    let s0 = hdrS0;
    let s1 = hdrS1;
    let pendingPage1Version: number | undefined;
    let committedPage1Version: number | undefined;
    for (let off = 32; off + frameSize <= fileSize; off += frameSize) {
      if (readSync(fd, frameBuf, 0, frameSize, off) < frameSize) break;
      if (frameBuf.readUInt32BE(8) !== salt1 || frameBuf.readUInt32BE(12) !== salt2) break;
      [s0, s1] = walChecksum(frameBuf, 0, 8, s0, s1, bigEndian);
      [s0, s1] = walChecksum(frameBuf, 24, pageSize, s0, s1, bigEndian);
      if (s0 !== frameBuf.readUInt32BE(16) || s1 !== frameBuf.readUInt32BE(20)) break;

      const pgno = frameBuf.readUInt32BE(0);
      const dbSizeAfterCommit = frameBuf.readUInt32BE(4);
      if (pgno === 1 && frameBuf.subarray(24, 40).toString('latin1') === SQLITE_MAGIC) {
        pendingPage1Version = frameBuf.readUInt32BE(84);
      }
      if (dbSizeAfterCommit > 0 && pendingPage1Version !== undefined) {
        committedPage1Version = pendingPage1Version;
        pendingPage1Version = undefined;
      }
    }
    return committedPage1Version;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/** Whether the live database's schema version has moved past the pre-update snapshot's schema version. */
export function hasSchemaAdvanced(currentSchema: number | undefined, snapshotSchema: number | undefined): boolean {
  return currentSchema !== undefined && snapshotSchema !== undefined && currentSchema > snapshotSchema;
}

// --- Native DB Snapshot / Restore -----------------------------------------------------------

function copyFileAtomic(src: string, dest: string, mode = 0o600): void {
  mkdirSync(dirname(dest), { recursive: true, mode: 0o700 });
  const tmp = `${dest}.tmp`;
  copyFileSync(src, tmp);
  try {
    chmodSync(tmp, mode);
  } catch {
    /* Windows ignores POSIX chmod bits */
  }
  renameSync(tmp, dest);
}

/**
 * Takes a pre-update snapshot of `relay.db` into `dataDir/rollback/pre-update.db` (protected from
 * agents by `protectedReads()`). Call only after the server has stopped cleanly so the WAL has been
 * checkpointed.
 */
export function snapshotNativeDb(o: { dataDir: string }): RollbackDbSnapshot | undefined {
  const dbFile = join(o.dataDir, 'relay.db');
  if (!existsSync(dbFile)) return undefined;
  const schemaVersion = readSqliteUserVersion(dbFile);
  if (schemaVersion === undefined) return undefined;

  const snapDir = dbRollbackDir(o.dataDir);
  mkdirSync(snapDir, { recursive: true, mode: 0o700 });
  const snapFile = preUpdateDbFile(o.dataDir);
  copyFileAtomic(dbFile, snapFile, 0o600);

  // Copy non-empty WAL/SHM if present (e.g. server was killed without checkpointing); otherwise clear stale copies.
  const walSrc = `${dbFile}-wal`;
  const walDest = `${snapFile}-wal`;
  const shmSrc = `${dbFile}-shm`;
  const shmDest = `${snapFile}-shm`;
  const hasWal = existsSync(walSrc) && statSync(walSrc).size > 0;
  if (hasWal) {
    copyFileAtomic(walSrc, walDest, 0o600);
    if (existsSync(shmSrc)) copyFileAtomic(shmSrc, shmDest, 0o600);
    else rmSync(shmDest, { force: true });
  } else {
    rmSync(walDest, { force: true });
    rmSync(shmDest, { force: true });
  }

  return {
    file: snapFile,
    runtime: 'native',
    schemaVersion,
  };
}

/**
 * Restores the pinned pre-update native DB snapshot (`dataDir/rollback/pre-update.db`) back to
 * `dataDir/relay.db`. Always saves a safety copy of the live `relay.db` first
 * (`dataDir/rollback/before-rollback-<ver>-<ts>.db`) so conversations created on the newer version
 * are never silently lost. Throws `UpdateError('replace', ...)` on failure.
 */
export function restoreNativeDb(o: { dataDir: string; snapshot: RollbackDbSnapshot; updatedToVersion: string; now?: number }): {
  safetyBackupPath?: string;
} {
  if (o.snapshot.runtime !== 'native') {
    throw new UpdateError('replace', 'restoreNativeDb called with non-native snapshot');
  }
  const expectedSnap = preUpdateDbFile(o.dataDir);
  if (resolve(o.snapshot.file) !== resolve(expectedSnap)) {
    throw new UpdateError('replace', 'pre-update database snapshot path does not match expected rollback location');
  }
  if (!existsSync(expectedSnap) || readSqliteUserVersion(expectedSnap) === undefined) {
    throw new UpdateError('replace', 'pre-update database snapshot is missing or invalid');
  }
  const dbFile = join(o.dataDir, 'relay.db');
  const snapDir = dbRollbackDir(o.dataDir);
  try {
    mkdirSync(snapDir, { recursive: true, mode: 0o700 });

    let safetyBackupPath: string | undefined;
    if (existsSync(dbFile)) {
      const safeVer = sanitizeVersionSegment(o.updatedToVersion);
      const stamp = Math.floor(o.now ?? Date.now());
      safetyBackupPath = join(snapDir, `before-rollback-${safeVer}-${stamp}.db`);
      copyFileAtomic(dbFile, safetyBackupPath, 0o600);
      const liveWal = `${dbFile}-wal`;
      if (existsSync(liveWal) && statSync(liveWal).size > 0) {
        copyFileAtomic(liveWal, `${safetyBackupPath}-wal`, 0o600);
      }
    }

    copyFileAtomic(expectedSnap, dbFile, 0o600);
    const snapWal = `${expectedSnap}-wal`;
    const snapShm = `${expectedSnap}-shm`;
    if (existsSync(snapWal) && statSync(snapWal).size > 0) {
      copyFileAtomic(snapWal, `${dbFile}-wal`, 0o600);
      if (existsSync(snapShm)) copyFileAtomic(snapShm, `${dbFile}-shm`, 0o600);
      else rmSync(`${dbFile}-shm`, { force: true });
    } else {
      rmSync(`${dbFile}-wal`, { force: true });
      rmSync(`${dbFile}-shm`, { force: true });
    }
    return { ...(safetyBackupPath ? { safetyBackupPath } : {}) };
  } catch (err) {
    throw err instanceof UpdateError ? err : new UpdateError('replace', (err as Error).message);
  }
}

// --- Linux AppImage Backup & Rollback -------------------------------------------------------

/** Copies the running AppImage into `userData/rollback/previous.AppImage` and returns its path + SHA-256. */
export async function backupAppImage(currentAppImage: string, userData: string): Promise<{ backupPath: string; sha256: string }> {
  const dest = previousAppImageFile(userData);
  copyFileAtomic(currentAppImage, dest, 0o755);
  const sha256 = await sha256Of(dest);
  return { backupPath: dest, sha256 };
}

/**
 * Verifies the backed-up AppImage against its expected SHA-256 and copies it to a hidden staging file
 * beside the running AppImage so placing it is an atomic rename on the same volume.
 */
export async function stageRollbackAppImage(o: {
  backupPath: string;
  expectedSha256: string;
  currentAppImage: string;
  previousAppImagePath?: string;
}): Promise<{ staged: string; target: string }> {
  if (!existsSync(o.backupPath)) throw new UpdateError('replace', 'previous AppImage backup is missing');
  const got = await sha256Of(o.backupPath);
  if (got !== o.expectedSha256.toLowerCase()) {
    throw new UpdateError('checksum', `expected ${o.expectedSha256}, got ${got}`);
  }
  const dir = dirname(o.currentAppImage);
  let target = o.currentAppImage;
  if (o.previousAppImagePath) {
    const prevBase = basename(o.previousAppImagePath);
    if (PLAIN_FILE_NAME.test(prevBase) && resolve(o.previousAppImagePath) === resolve(dir, prevBase)) {
      target = join(dir, prevBase);
    }
  }
  const staged = join(dir, `.${basename(target)}.rollback`);
  try {
    copyFileAtomic(o.backupPath, staged, 0o755);
  } catch (err) {
    rmSync(staged, { force: true });
    throw new UpdateError('replace', (err as Error).message);
  }
  return { staged, target };
}

// --- Windows Installer Cache ----------------------------------------------------------------

export function loadCurrentWinInstallerMeta(userData: string): CurrentWinInstallerMeta | undefined {
  try {
    const raw = JSON.parse(readFileSync(currentWinInstallerMetaFile(userData), 'utf8')) as Record<string, unknown>;
    if (
      !raw ||
      typeof raw !== 'object' ||
      !isPlainString(raw.version) ||
      !isPlainString(raw.semver) ||
      !isPlainString(raw.assetName) ||
      typeof raw.sha256 !== 'string' ||
      !SHA256_HEX.test(raw.sha256.toLowerCase())
    ) {
      return undefined;
    }
    return {
      version: raw.version.trim(),
      semver: raw.semver.trim(),
      sha256: raw.sha256.toLowerCase(),
      assetName: raw.assetName.trim(),
    };
  } catch {
    return undefined;
  }
}

/**
 * Updates Windows' local installer cache during an update from `currentVersion` to `nextVersion`:
 * 1. If `current-installer.exe` matches the currently running version (by version + SHA-256), promotes
 *    it to `previous-installer.exe` so rolling back from `nextVersion` works completely offline.
 * 2. Saves a verified copy of `nextInstaller` as `current-installer.exe` + `current-installer.json` so
 *    the *next* update will have `nextVersion` cached offline.
 */
export async function cacheWindowsInstallers(o: {
  userData: string;
  currentVersion: string;
  currentSemver: string;
  nextVersion: string;
  nextSemver: string;
  nextInstaller: string;
  nextSha256: string;
  nextAssetName: string;
}): Promise<{ previousPath?: string; previousSha256?: string }> {
  const curFile = currentWinInstallerFile(o.userData);
  const prevFile = previousWinInstallerFile(o.userData);
  const curMeta = loadCurrentWinInstallerMeta(o.userData);

  let previousPath: string | undefined;
  let previousSha256: string | undefined;
  if (curMeta && (curMeta.version === o.currentVersion || curMeta.semver === o.currentSemver) && existsSync(curFile)) {
    const actualSha = await sha256Of(curFile);
    if (actualSha === curMeta.sha256) {
      copyFileAtomic(curFile, prevFile, 0o600);
      previousPath = prevFile;
      previousSha256 = curMeta.sha256;
    }
  }
  if (!previousPath) {
    rmSync(prevFile, { force: true });
  }

  copyFileAtomic(o.nextInstaller, curFile, 0o600);
  writeJsonAtomic(currentWinInstallerMetaFile(o.userData), {
    version: o.nextVersion,
    semver: o.nextSemver,
    sha256: o.nextSha256.toLowerCase(),
    assetName: o.nextAssetName,
  } satisfies CurrentWinInstallerMeta);

  return { ...(previousPath ? { previousPath, previousSha256 } : {}) };
}

/** Verifies a cached Windows rollback installer against its expected SHA-256. */
export async function verifyCachedWindowsInstaller(file: string, expectedSha256: string): Promise<void> {
  if (!existsSync(file)) throw new UpdateError('replace', 'cached previous installer is missing');
  const got = await sha256Of(file);
  if (got !== expectedSha256.toLowerCase()) {
    throw new UpdateError('checksum', `expected ${expectedSha256}, got ${got}`);
  }
}

/**
 * After rolling back on Windows with a verified installer file, records it as `current-installer.exe`
 * so the next forward update immediately has this version cached offline.
 */
export function recordRolledBackWindowsInstaller(o: {
  userData: string;
  version: string;
  semver: string;
  installerPath: string;
  sha256: string;
  assetName: string;
}): void {
  const curFile = currentWinInstallerFile(o.userData);
  copyFileAtomic(o.installerPath, curFile, 0o600);
  writeJsonAtomic(currentWinInstallerMetaFile(o.userData), {
    version: o.version,
    semver: o.semver,
    sha256: o.sha256.toLowerCase(),
    assetName: o.assetName,
  } satisfies CurrentWinInstallerMeta);
  rmSync(previousWinInstallerFile(o.userData), { force: true });
}

// --- Cleanup of stale artifacts -------------------------------------------------------------

/**
 * Removes rollback artifacts that do not belong to a valid rollback record for the running version
 * (e.g. right after rolling back, or after a manual reinstall). Preserves `current-installer.exe` on
 * Windows when it matches the currently running version so future updates keep offline rollback ready,
 * and preserves `before-rollback-*.db` safety copies in `dataDir/rollback/`.
 */
export function cleanupStaleRollbackArtifacts(o: {
  userData: string;
  dataDir?: string;
  currentVersion: string;
  currentSemver: string;
}): void {
  clearRollbackState(o.userData);
  rmSync(previousAppImageFile(o.userData), { force: true });
  rmSync(previousWinInstallerFile(o.userData), { force: true });
  rmSync(join(rollbackDir(o.userData), 'pre-update-desktop.json'), { force: true });
  if (o.dataDir) {
    const preDb = preUpdateDbFile(o.dataDir);
    rmSync(preDb, { force: true });
    rmSync(`${preDb}-wal`, { force: true });
    rmSync(`${preDb}-shm`, { force: true });
  }
  const curMeta = loadCurrentWinInstallerMeta(o.userData);
  if (curMeta && curMeta.version !== o.currentVersion && curMeta.semver !== o.currentSemver) {
    rmSync(currentWinInstallerFile(o.userData), { force: true });
    rmSync(currentWinInstallerMetaFile(o.userData), { force: true });
  }
}

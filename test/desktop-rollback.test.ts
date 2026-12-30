import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../src/server/db';
import { agentFolders, protectedReads, relayRollbackDir } from '../src/server/protect';
import { serverEnv } from '../desktop/src/env';
import { parsePrefs } from '../desktop/src/prefs';
import {
  backupAppImage,
  cacheWindowsInstallers,
  cleanupStaleRollbackArtifacts,
  clearRollbackState,
  currentWinInstallerFile,
  currentWinInstallerMetaFile,
  hasSchemaAdvanced,
  loadCurrentWinInstallerMeta,
  loadRollbackState,
  parseRollbackState,
  preUpdateDbFile,
  previousAppImageFile,
  previousWinInstallerFile,
  readSqliteUserVersion,
  recordRolledBackWindowsInstaller,
  restoreNativeDb,
  rollbackDir,
  sanitizeVersionSegment,
  saveRollbackState,
  shouldOfferCrashRollback,
  snapshotNativeDb,
  stageRollbackAppImage,
  toRollbackOffer,
  validateRollbackRecord,
  verifyCachedWindowsInstaller,
  type RollbackRecord,
} from '../desktop/src/rollback';
import {
  chatUpdate,
  fetchReleaseByTag,
  macStaging,
  removeAppImageLeftovers,
  removeMacLeftovers,
  rollbackMacApp,
  swapMacApp,
  undoRollbackMacApp,
  UpdateError,
} from '../desktop/src/update';
import { DEFAULT_UPDATE_SOURCE } from '../desktop/src/updateSource';
import {
  cleanupStaleWslRollbackSnapshot,
  readWslDbSchemaVersion,
  restoreWslDb,
  snapshotWslDb,
  WSL_DATA_DIR,
  WSL_READ_SCHEMA_NODE,
  type WslHost,
} from '../desktop/src/wsl';

const temps: string[] = [];
function tempDir(prefix = 'relay-rollback-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('rollback manifest persistence, validation, and path pinning', () => {
  it('saves, loads, and clears a valid RollbackRecord atomically', () => {
    const userData = tempDir();
    expect(loadRollbackState(userData)).toBeUndefined();

    const record: RollbackRecord = {
      format: 1,
      previousVersion: '2026-12-28.1',
      previousSemver: '2026.12.28-1',
      updatedToVersion: '2026-12-29.1',
      updatedToSemver: '2026.12.29-1',
      updatedAt: 1735450000000,
      kind: 'mac',
      backupPath: '/Applications/.Harness Relay.app.previous',
      pendingVerification: true,
    };
    saveRollbackState(userData, record);
    expect(loadRollbackState(userData)).toEqual(record);

    clearRollbackState(userData);
    expect(loadRollbackState(userData)).toBeUndefined();
  });

  it('rejects malformed or corrupt manifest JSON', () => {
    expect(parseRollbackState(undefined)).toBeUndefined();
    expect(parseRollbackState('{not json')).toBeUndefined();
    expect(parseRollbackState(JSON.stringify({ format: 2 }))).toBeUndefined();
    expect(parseRollbackState(JSON.stringify({ format: 1, kind: 'bsd' }))).toBeUndefined();
    expect(
      parseRollbackState(
        JSON.stringify({
          format: 1,
          kind: 'linux',
          previousVersion: '2026-12-28',
          previousSemver: '2026.12.28',
          updatedToVersion: '2026-12-29',
          updatedToSemver: '2026.12.29',
          updatedAt: 1000,
          backupSha256: 'not-a-hex-sha',
        }),
      ),
    ).toBeUndefined();
  });

  it('validates macOS, Linux, and Windows (offline & online fallback) records and pins backup paths to userData/rollback', () => {
    const base = {
      format: 1 as const,
      previousVersion: '2026-12-28',
      previousSemver: '2026.12.28',
      updatedToVersion: '2026-12-29',
      updatedToSemver: '2026.12.29',
      updatedAt: 1735450000000,
    };
    const app = '/Applications/Harness Relay.app';
    const prevApp = macStaging(app).previous;
    const goodSha = sha256('installer');

    // macOS valid
    expect(
      validateRollbackRecord(
        { ...base, kind: 'mac', backupPath: prevApp },
        {
          platform: 'darwin',
          packaged: true,
          currentVersion: '2026-12-29',
          currentSemver: '2026.12.29',
          macApp: app,
          exists: (p) => p === prevApp,
          canWrite: () => true,
        },
      ),
    ).toEqual({ valid: true, offline: true });

    // Stale version mismatch
    expect(
      validateRollbackRecord(
        { ...base, kind: 'mac', backupPath: prevApp },
        {
          platform: 'darwin',
          packaged: true,
          currentVersion: '2026-12-28',
          currentSemver: '2026.12.28',
          macApp: app,
          exists: () => true,
          canWrite: () => true,
        },
      ),
    ).toEqual({ valid: false, reason: 'version-mismatch' });

    // Windows offline pinned to userData/rollback/previous-installer.exe
    const winUserData = '/tmp/win-userdata';
    const winPrev = previousWinInstallerFile(winUserData);
    expect(
      validateRollbackRecord(
        { ...base, kind: 'win', backupPath: winPrev, backupSha256: goodSha },
        {
          platform: 'win32',
          packaged: true,
          currentVersion: '2026-12-29',
          currentSemver: '2026.12.29',
          userData: winUserData,
          exists: (p) => p === winPrev,
        },
      ),
    ).toEqual({ valid: true, offline: true });

    // Windows tampered backupPath outside userData/rollback is NOT treated as a local offline binary
    expect(
      validateRollbackRecord(
        { ...base, kind: 'win', backupPath: '/tmp/evil.exe', backupSha256: goodSha },
        {
          platform: 'win32',
          packaged: true,
          currentVersion: '2026-12-29',
          currentSemver: '2026.12.29',
          userData: winUserData,
          exists: () => true,
        },
      ),
    ).toEqual({ valid: true, offline: false });

    // Windows online fallback on first upgrade
    expect(
      validateRollbackRecord(
        { ...base, kind: 'win' },
        {
          platform: 'win32',
          packaged: true,
          currentVersion: '2026-12-29',
          currentSemver: '2026.12.29',
          userData: winUserData,
          exists: () => false,
        },
      ),
    ).toEqual({ valid: true, offline: false });

    // Linux pinned to userData/rollback/previous.AppImage
    const linuxUserData = '/home/u/.config/Harness Relay';
    const linuxBackup = previousAppImageFile(linuxUserData);
    expect(
      validateRollbackRecord(
        { ...base, kind: 'linux', backupPath: linuxBackup, backupSha256: goodSha },
        {
          platform: 'linux',
          packaged: true,
          currentVersion: '2026-12-29',
          currentSemver: '2026.12.29',
          userData: linuxUserData,
          appImage: '/home/u/Applications/Harness-Relay-2026-12-29-linux-x86_64.AppImage',
          exists: (p) => p === linuxBackup,
          canWrite: () => true,
        },
      ),
    ).toEqual({ valid: true, offline: true });

    // Linux tampered backupPath outside userData/rollback is rejected
    expect(
      validateRollbackRecord(
        { ...base, kind: 'linux', backupPath: '/tmp/evil.AppImage', backupSha256: goodSha },
        {
          platform: 'linux',
          packaged: true,
          currentVersion: '2026-12-29',
          currentSemver: '2026.12.29',
          userData: linuxUserData,
          appImage: '/home/u/Applications/Harness-Relay-2026-12-29-linux-x86_64.AppImage',
          exists: () => true,
          canWrite: () => true,
        },
      ),
    ).toEqual({ valid: false, reason: 'backup-path-mismatch' });
  });

  it('sanitizes version segments to prevent path traversal in filenames', () => {
    expect(sanitizeVersionSegment('2026-12-28.1')).toBe('2026-12-28.1');
    expect(sanitizeVersionSegment('../../evil/ver')).toBe('.._.._evil_ver');
    expect(sanitizeVersionSegment('..')).toBe('unknown');
  });

  it('offers crash rollback only on first launch after update and never for port-in-use', () => {
    const pending: RollbackRecord = {
      format: 1,
      previousVersion: '2026-12-28',
      previousSemver: '2026.12.28',
      updatedToVersion: '2026-12-29',
      updatedToSemver: '2026.12.29',
      updatedAt: 1000,
      kind: 'mac',
      pendingVerification: true,
    };
    expect(shouldOfferCrashRollback({ record: pending, error: { kind: 'exited', code: 1, log: 'boom' }, alreadyPrompted: false })).toBe(
      true,
    );
    expect(shouldOfferCrashRollback({ record: pending, error: { kind: 'timeout', log: '' }, alreadyPrompted: false })).toBe(true);
    expect(shouldOfferCrashRollback({ record: pending, error: { kind: 'port-in-use', port: 8787 }, alreadyPrompted: false })).toBe(false);
    expect(shouldOfferCrashRollback({ record: pending, error: { kind: 'exited', code: 1, log: '' }, alreadyPrompted: true })).toBe(false);
    expect(
      shouldOfferCrashRollback({
        record: { ...pending, pendingVerification: false },
        error: { kind: 'exited', code: 1, log: '' },
        alreadyPrompted: false,
      }),
    ).toBe(false);
  });
});

describe('SQLite user_version reading (with WAL checksums), DB snapshot, and safe restore', () => {
  it('reads PRAGMA user_version from checkpointed and uncheckpointed WAL SQLite DBs and matches WSL_READ_SCHEMA_NODE', () => {
    const dir = tempDir();
    const dbFile = join(dir, 'relay.db');
    const db = openDatabase(dbFile);
    const expected = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    expect(expected).toBeGreaterThan(0);

    // Bump user_version while WAL is open (uncheckpointed) to exercise streaming WAL + cumulative checksum verification.
    db.exec(`PRAGMA user_version = ${expected + 5}`);
    expect(readSqliteUserVersion(dbFile)).toBe(expected + 5);

    // Run the actual WSL_READ_SCHEMA_NODE script with real Node against the same live WAL database!
    const wslOutUncheckpointed = execFileSync(process.execPath, ['-e', WSL_READ_SCHEMA_NODE], {
      env: { ...process.env, RELAY_DB_FILE: dbFile },
      encoding: 'utf8',
    }).trim();
    expect(Number(wslOutUncheckpointed)).toBe(expected + 5);

    // Checkpoint and close, then verify both readers agree on the header.
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    expect(readSqliteUserVersion(dbFile)).toBe(expected + 5);
    const wslOutCheckpointed = execFileSync(process.execPath, ['-e', WSL_READ_SCHEMA_NODE], {
      env: { ...process.env, RELAY_DB_FILE: dbFile },
      encoding: 'utf8',
    }).trim();
    expect(Number(wslOutCheckpointed)).toBe(expected + 5);
  });

  it('ignores a corrupted WAL frame whose cumulative checksum fails', () => {
    const dir = tempDir();
    const dbFile = join(dir, 'relay.db');
    const db = openDatabase(dbFile);
    const baseVer = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    // Now bump in WAL without checkpointing so base DB header has `baseVer` and WAL has `baseVer + 3`.
    db.exec(`PRAGMA user_version = ${baseVer + 3}`);
    const walFile = `${dbFile}-wal`;
    const walCopy = Buffer.from(readFileSync(walFile));
    db.close();

    // Restore base header DB + corrupted WAL (flip a byte in WAL frame checksum).
    const corruptDir = tempDir();
    const corruptDb = join(corruptDir, 'relay.db');
    const dbFresh = openDatabase(corruptDb);
    dbFresh.exec(`PRAGMA user_version = ${baseVer}`);
    dbFresh.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    dbFresh.close();
    walCopy[32 + 16] = walCopy[32 + 16]! ^ 0xff; // corrupt frame 1 checksum
    writeFileSync(`${corruptDb}-wal`, walCopy);

    // Must fall back to base header version (`baseVer`), NOT trust the corrupted WAL frame!
    expect(readSqliteUserVersion(corruptDb)).toBe(baseVer);
    const wslOut = execFileSync(process.execPath, ['-e', WSL_READ_SCHEMA_NODE], {
      env: { ...process.env, RELAY_DB_FILE: corruptDb },
      encoding: 'utf8',
    }).trim();
    expect(Number(wslOut)).toBe(baseVer);
  });

  it('snapshots relay.db, rejects unpinned snapshot paths, and restores with a safety backup of the newer database', () => {
    const root = tempDir();
    const dataDir = join(root, 'data');
    const dbFile = join(dataDir, 'relay.db');
    const db = openDatabase(dbFile);
    const initialSchema = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    db.prepare("INSERT INTO app_settings (key, value) VALUES ('marker', 'v1')").run();
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();

    const snap = snapshotNativeDb({ dataDir });
    expect(snap).toBeDefined();
    expect(snap!.schemaVersion).toBe(initialSchema);
    expect(snap!.file).toBe(preUpdateDbFile(dataDir));
    expect(existsSync(snap!.file)).toBe(true);
    expect(hasSchemaAdvanced(initialSchema, snap!.schemaVersion)).toBe(false);

    // Simulate new version upgrading schema and writing new data.
    const db2 = openDatabase(dbFile);
    db2.prepare("UPDATE app_settings SET value = 'v2' WHERE key = 'marker'").run();
    db2.exec(`PRAGMA user_version = ${initialSchema + 1}`);
    db2.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db2.close();

    const liveSchema = readSqliteUserVersion(dbFile);
    expect(hasSchemaAdvanced(liveSchema, snap!.schemaVersion)).toBe(true);

    // Reject snapshot paths outside dataDir/rollback/pre-update.db
    expect(() =>
      restoreNativeDb({
        dataDir,
        snapshot: { ...snap!, file: join(root, 'evil.db') },
        updatedToVersion: '2026-12-29.1',
      }),
    ).toThrow(UpdateError);

    // Restore pinned snapshot: safety copy keeps v2 data, live DB returns to v1.
    const restored = restoreNativeDb({
      dataDir,
      snapshot: snap!,
      updatedToVersion: '2026-12-29.1',
      now: 1735450000000,
    });
    expect(restored.safetyBackupPath).toBeDefined();
    expect(existsSync(restored.safetyBackupPath!)).toBe(true);
    expect(readSqliteUserVersion(dbFile)).toBe(initialSchema);

    const reopened = openDatabase(dbFile);
    const val = (reopened.prepare("SELECT value FROM app_settings WHERE key = 'marker'").get() as { value: string }).value;
    reopened.close();
    expect(val).toBe('v1');

    const safetyDb = openDatabase(restored.safetyBackupPath!);
    const safetyVal = (safetyDb.prepare("SELECT value FROM app_settings WHERE key = 'marker'").get() as { value: string }).value;
    safetyDb.close();
    expect(safetyVal).toBe('v2');

    // Stale artifact cleanup deletes pre-update.db while preserving before-rollback-* safety copies!
    cleanupStaleRollbackArtifacts({
      userData: join(root, 'userData'),
      dataDir,
      currentVersion: '2026-12-28',
      currentSemver: '2026.12.28',
    });
    expect(existsSync(preUpdateDbFile(dataDir))).toBe(false);
    expect(existsSync(restored.safetyBackupPath!)).toBe(true);
  });

  it('protects both dataDir/rollback and RELAY_APP_ROLLBACK_DIR (userData/rollback) from sandboxed agents', () => {
    const root = tempDir();
    const dataDir = join(root, 'data');
    const appRbDir = rollbackDir(join(root, 'userData'));
    const dbRbDir = relayRollbackDir(dataDir);
    mkdirSync(appRbDir, { recursive: true });
    mkdirSync(dbRbDir, { recursive: true });

    const env = serverEnv({
      base: {},
      dataDir,
      webDir: join(root, 'web'),
      port: 8787,
      home: root,
      allowedHosts: [],
      browserDir: join(root, 'browser'),
      rollbackDir: appRbDir,
    });
    expect(env.RELAY_APP_ROLLBACK_DIR).toBe(appRbDir);

    const deniedMac = protectedReads({ platform: 'darwin', dataDir, env });
    const deniedLinux = protectedReads({ platform: 'linux', dataDir, env });
    expect(deniedMac).toContain(dbRbDir);
    expect(deniedMac).toContain(appRbDir);
    expect(deniedLinux).toContain(dbRbDir);
    expect(deniedLinux).toContain(appRbDir);

    expect(agentFolders({ home: root, dataDir, env })).toContain(appRbDir);
  });
});

describe('macOS app swap, rollback, and undo on failure', () => {
  it('keeps .previous on swapMacApp({ keepPrevious: true }), supports keepOld + undoRollbackMacApp, and restores cleanly', () => {
    const dir = tempDir();
    const app = join(dir, 'Harness Relay.app');
    const { staged, old, previous } = macStaging(app);
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, 'version.txt'), 'v1');
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(staged, 'version.txt'), 'v2');

    const kept = swapMacApp(app, { keepPrevious: true });
    expect(kept).toBe(previous);
    expect(readFileSync(join(app, 'version.txt'), 'utf8')).toBe('v2');
    expect(readFileSync(join(previous, 'version.txt'), 'utf8')).toBe('v1');
    expect(existsSync(old)).toBe(false);

    // Keep previous when valid rollback record exists
    removeMacLeftovers(app, { keepPrevious: true });
    expect(existsSync(previous)).toBe(true);

    // Rollback with keepOld allows undo if DB restore or spawn fails!
    rollbackMacApp(app, { keepOld: true });
    expect(readFileSync(join(app, 'version.txt'), 'utf8')).toBe('v1');
    expect(readFileSync(join(old, 'version.txt'), 'utf8')).toBe('v2');
    undoRollbackMacApp(app);
    expect(readFileSync(join(app, 'version.txt'), 'utf8')).toBe('v2');
    expect(readFileSync(join(previous, 'version.txt'), 'utf8')).toBe('v1');

    // Final rollback swaps v1 back into place and removes broken v2
    rollbackMacApp(app);
    expect(readFileSync(join(app, 'version.txt'), 'utf8')).toBe('v1');
    expect(existsSync(previous)).toBe(false);
    expect(existsSync(old)).toBe(false);
  });

  it('removes .previous when removeMacLeftovers is called without keepPrevious', () => {
    const dir = tempDir();
    const app = join(dir, 'Harness Relay.app');
    const { previous } = macStaging(app);
    mkdirSync(app, { recursive: true });
    mkdirSync(previous, { recursive: true });
    removeMacLeftovers(app);
    expect(existsSync(previous)).toBe(false);
  });
});

describe('Linux AppImage backup, rollback staging, traversal guard, and leftover cleanup', () => {
  it('backs up, verifies SHA-256, rejects dot-dot previousAppImagePath, and cleans .rollback leftovers', async () => {
    const root = tempDir();
    const appsDir = join(root, 'apps');
    const userData = join(root, 'userData');
    mkdirSync(appsDir, { recursive: true });

    const oldImg = join(appsDir, 'Harness-Relay-2026-12-28-linux-x86_64.AppImage');
    const newImg = join(appsDir, 'Harness-Relay-2026-12-29-linux-x86_64.AppImage');
    writeFileSync(oldImg, 'appimage-v1-binary');

    const backed = await backupAppImage(oldImg, userData);
    expect(backed.backupPath).toBe(previousAppImageFile(userData));
    expect(backed.sha256).toBe(sha256('appimage-v1-binary'));

    rmSync(oldImg);
    writeFileSync(newImg, 'appimage-v2-binary');

    const staged = await stageRollbackAppImage({
      backupPath: backed.backupPath,
      expectedSha256: backed.sha256,
      currentAppImage: newImg,
      previousAppImagePath: oldImg,
    });
    expect(staged.target).toBe(oldImg);
    expect(readFileSync(staged.staged, 'utf8')).toBe('appimage-v1-binary');

    // A traversal previousAppImagePath (`dir/..`) must NOT escape and falls back to `newImg`.
    const safeStaged = await stageRollbackAppImage({
      backupPath: backed.backupPath,
      expectedSha256: backed.sha256,
      currentAppImage: newImg,
      previousAppImagePath: join(appsDir, '..'),
    });
    expect(safeStaged.target).toBe(newImg);

    // removeAppImageLeftovers cleans both .rollback and .rollback.tmp files beside the AppImage
    writeFileSync(`${safeStaged.staged}.tmp`, 'partial');
    removeAppImageLeftovers(newImg);
    expect(existsSync(staged.staged)).toBe(false);
    expect(existsSync(safeStaged.staged)).toBe(false);
    expect(existsSync(`${safeStaged.staged}.tmp`)).toBe(false);

    // Tampered backup fails checksum check
    writeFileSync(backed.backupPath, 'tampered');
    await expect(
      stageRollbackAppImage({
        backupPath: backed.backupPath,
        expectedSha256: backed.sha256,
        currentAppImage: newImg,
        previousAppImagePath: oldImg,
      }),
    ).rejects.toThrow(UpdateError);
  });
});

describe('Windows installer cache, online tag fetch fallback, and cleanup', () => {
  it('caches current installer on first upgrade and promotes it to previous on the next upgrade', async () => {
    const root = tempDir();
    const userData = join(root, 'userData');
    const v2File = join(root, 'v2.exe');
    const v3File = join(root, 'v3.exe');
    writeFileSync(v2File, 'installer-v2');
    writeFileSync(v3File, 'installer-v3');

    // First upgrade: v1 -> v2
    const first = await cacheWindowsInstallers({
      userData,
      currentVersion: '2026-12-27',
      currentSemver: '2026.12.27',
      nextVersion: '2026-12-28',
      nextSemver: '2026.12.28',
      nextInstaller: v2File,
      nextSha256: sha256('installer-v2'),
      nextAssetName: 'Harness-Relay-2026-12-28-win-x64.exe',
    });
    expect(first.previousPath).toBeUndefined();
    expect(loadCurrentWinInstallerMeta(userData)?.version).toBe('2026-12-28');
    expect(existsSync(currentWinInstallerFile(userData))).toBe(true);

    // Second upgrade: v2 -> v3
    const second = await cacheWindowsInstallers({
      userData,
      currentVersion: '2026-12-28',
      currentSemver: '2026.12.28',
      nextVersion: '2026-12-29',
      nextSemver: '2026.12.29',
      nextInstaller: v3File,
      nextSha256: sha256('installer-v3'),
      nextAssetName: 'Harness-Relay-2026-12-29-win-x64.exe',
    });
    expect(second.previousPath).toBe(previousWinInstallerFile(userData));
    expect(second.previousSha256).toBe(sha256('installer-v2'));
    await expect(verifyCachedWindowsInstaller(second.previousPath!, second.previousSha256!)).resolves.toBeUndefined();

    // Rolling back updates current-installer.exe to v2 and removes previous-installer.exe
    recordRolledBackWindowsInstaller({
      userData,
      version: '2026-12-28',
      semver: '2026.12.28',
      installerPath: v2File,
      sha256: sha256('installer-v2'),
      assetName: 'Harness-Relay-2026-12-28-win-x64.exe',
    });
    expect(loadCurrentWinInstallerMeta(userData)?.version).toBe('2026-12-28');
    expect(existsSync(previousWinInstallerFile(userData))).toBe(false);

    // Cleanup on v2 preserves current-installer.exe
    cleanupStaleRollbackArtifacts({ userData, currentVersion: '2026-12-28', currentSemver: '2026.12.28' });
    expect(existsSync(currentWinInstallerFile(userData))).toBe(true);

    // Cleanup on an unrelated version removes stale current-installer.exe
    cleanupStaleRollbackArtifacts({ userData, currentVersion: '2026-12-30', currentSemver: '2026.12.30' });
    expect(existsSync(currentWinInstallerFile(userData))).toBe(false);
    expect(existsSync(currentWinInstallerMetaFile(userData))).toBe(false);
  });

  it('fetches a specific release by tag for Windows online rollback fallback', async () => {
    const winSha = sha256('win-v1');
    const fetchMock = vi.fn(async (url: string) => {
      expect(url).toContain('/releases/tags/2026-12-28.1');
      return new Response(
        JSON.stringify({
          tag_name: '2026-12-28.1',
          draft: false,
          html_url: 'https://github.com/Agentic-System-Lab/harness-relay/releases/tag/2026-12-28.1',
          assets: [
            {
              name: 'Harness-Relay-2026-12-28.1-win-x64.exe',
              browser_download_url:
                'https://github.com/Agentic-System-Lab/harness-relay/releases/download/2026-12-28.1/Harness-Relay-2026-12-28.1-win-x64.exe',
              size: 50_000_000,
              digest: `sha256:${winSha}`,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    const rel = await fetchReleaseByTag(fetchMock, { tag: '2026-12-28.1', source: DEFAULT_UPDATE_SOURCE });
    expect(rel?.version).toBe('2026-12-28.1');
    expect(rel?.assets.win?.sha256).toBe(winSha);
    expect(await fetchReleaseByTag(fetchMock, { tag: 'not-a-version', source: DEFAULT_UPDATE_SOURCE })).toBeUndefined();
  });
});

describe('WSL2 database snapshot, restore, and cleanup helpers', () => {
  it('snapshots, reads schema version, restores pinned pre-update.db, and cleans stale snapshots via fixed scripts + WSLENV', async () => {
    const calls: { args: string[]; vars?: Record<string, string> }[] = [];
    const host: WslHost = {
      async run(args, o) {
        calls.push({ args, vars: o.vars });
        if (o.vars?.RELAY_SAFE_VER) {
          return { code: 0, stdout: `ok:${WSL_DATA_DIR}/rollback/before-rollback-2026-12-29-1000.db\n`, stderr: '' };
        }
        if (o.vars?.RELAY_DB_FILE) {
          return { code: 0, stdout: '112\n', stderr: '' };
        }
        if (!o.vars?.RELAY_NODE_BIN) {
          return { code: 0, stdout: '', stderr: '' };
        }
        return { code: 0, stdout: 'ok:110\n', stderr: '' };
      },
    };

    const snap = await snapshotWslDb(host);
    expect(snap).toEqual({ file: `${WSL_DATA_DIR}/rollback/pre-update.db`, schemaVersion: 110 });

    const ver = await readWslDbSchemaVersion(host);
    expect(ver).toBe(112);

    const restored = await restoreWslDb(host, {
      updatedToVersion: '2026-12-29',
      now: 1000,
    });
    expect(restored.safetyBackupPath).toBe(`${WSL_DATA_DIR}/rollback/before-rollback-2026-12-29-1000.db`);
    expect(calls[2]!.vars?.RELAY_SAFE_VER).toBe('2026-12-29');
    expect(calls[2]!.vars?.RELAY_SNAP_FILE).toBeUndefined();
    expect(calls[2]!.args.join(' ')).not.toContain('2026-12-29');

    await cleanupStaleWslRollbackSnapshot(host);
    expect(calls[3]!.vars?.RELAY_DATA_DIR).toBe(WSL_DATA_DIR);
  });
});

describe('prefs rolledBackFrom and chatUpdate rollback mapping', () => {
  it('persists valid rolledBackFrom versions in desktop.json and rejects invalid ones', () => {
    expect(parsePrefs(JSON.stringify({ rolledBackFrom: '2026-12-29.1' })).rolledBackFrom).toBe('2026-12-29.1');
    expect(parsePrefs(JSON.stringify({ rolledBackFrom: 'invalid-ver' })).rolledBackFrom).toBeUndefined();
  });

  it('maps rollback offer, rolledBackFrom, and rolling-back progress in chatUpdate (including when RELAY_UPDATES=off)', () => {
    const offer = toRollbackOffer(
      {
        format: 1,
        previousVersion: '2026-12-28',
        previousSemver: '2026.12.28',
        updatedToVersion: '2026-12-29',
        updatedToSemver: '2026.12.29',
        updatedAt: 5000,
        kind: 'mac',
      },
      { offline: true, schemaChanged: true },
    );
    expect(
      chatUpdate({
        updates: true,
        current: '2026-12-29',
        rollback: offer,
        rolledBackFrom: '2026-12-30',
        updating: { kind: 'rolling-back', phase: 'downloading', done: 0.429 },
        checking: false,
        checkFailed: false,
      }),
    ).toEqual({
      updates: true,
      rollback: { version: '2026-12-28', updatedAt: 5000, offline: true, schemaChanged: true },
      rolledBackFrom: '2026-12-30',
      progress: { kind: 'rolling-back', phase: 'downloading', percent: 42 },
    });

    // Even when updates checking is disabled (RELAY_UPDATES=off), a kept rollback offer still surfaces.
    expect(
      chatUpdate({
        updates: false,
        current: '2026-12-29',
        rollback: offer,
        checking: false,
        checkFailed: false,
      }),
    ).toEqual({
      updates: false,
      rollback: { version: '2026-12-28', updatedAt: 5000, offline: true, schemaChanged: true },
    });
  });
});

/**
 * Signs, notarizes, staples and verifies the macOS desktop app installer (`.dmg`) for distribution.
 *
 * The Release workflow runs this in a job of its own (`sign_mac`, on `macos-latest`) that installs no
 * npm packages, so Apple's signing certificate and notarization key never enter a job that runs third-
 * party packages. It takes the ad-hoc `.dmg` built and checked by `build (macOS)`, re-signs every
 * nested Mach-O binary, framework, helper app and `Harness Relay.app` inside-out with Hardened Runtime
 * (`--options runtime --timestamp`) and `desktop/entitlements.mac.plist`, notarizes and staples the
 * `.app` (so offline updates extracted from the `.dmg` carry their ticket), rebuilds the `.dmg` while
 * keeping electron-builder's layout, signs, notarizes and staples the `.dmg`, and checks both with
 * `codesign`, `xcrun stapler validate` and `spctl`.
 *
 * Configuration (checked upfront by the workflow's `signing` job too):
 *   APPLE_TEAM_ID         10-character Apple Developer Team ID (repository variable; enables signing)
 *   APPLE_CERT_P12        base64-encoded Developer ID Application `.p12` (secret)
 *   APPLE_CERT_PASSWORD   password for the `.p12` (secret)
 *   APPLE_API_KEY         App Store Connect API `.p8` key, raw PEM or base64 (secret)
 *   APPLE_API_KEY_ID      App Store Connect API Key ID (secret)
 *   APPLE_API_ISSUER      App Store Connect Issuer ID UUID (secret)
 *
 * Usage:
 *   node scripts/sign-mac.ts <input.dmg> <output.dmg> [--entitlements <plist>]
 *
 * Only erasable TypeScript and Node's own modules: run with plain `node`, with no `npm ci`.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 10-character Apple Developer Team ID, e.g. `ABCDE12345`. */
export const TEAM_ID_RE = /^[A-Z0-9]{10}$/;
/** App Store Connect API Key ID (typically 10 uppercase alphanumeric characters). */
export const API_KEY_ID_RE = /^[A-Z0-9]{6,20}$/;
/** App Store Connect Issuer ID (UUID). */
export const API_ISSUER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const APPLE_SIGNING_SECRETS = [
  'APPLE_CERT_P12',
  'APPLE_CERT_PASSWORD',
  'APPLE_API_KEY',
  'APPLE_API_KEY_ID',
  'APPLE_API_ISSUER',
] as const;

export type MacSigningConfig =
  | { enabled: false }
  | {
      enabled: true;
      teamId: string;
      certP12: string;
      certPassword: string;
      apiKey: string;
      apiKeyId: string;
      apiIssuer: string;
    };

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Reads and validates the macOS signing configuration from the environment.
 *
 * - Without `APPLE_TEAM_ID` and with none of the five secrets set: disabled (`enabled: false`).
 * - Without `APPLE_TEAM_ID` when any secret is set: refused (avoid silently shipping unsigned builds).
 * - With `APPLE_TEAM_ID` set: requires a valid Team ID, all five secrets, and well-formed API IDs.
 */
export function validateMacSigningConfig(env: NodeJS.ProcessEnv): ValidationResult<MacSigningConfig> {
  const teamId = env.APPLE_TEAM_ID?.trim() ?? '';
  const presentSecrets = APPLE_SIGNING_SECRETS.filter((name) => {
    const raw = env[name];
    return name === 'APPLE_CERT_PASSWORD' ? Boolean(raw && raw.length > 0) : Boolean(raw?.trim());
  });

  if (!teamId) {
    if (presentSecrets.length > 0) {
      return {
        ok: false,
        error: `Apple signing secrets are set (${presentSecrets.join(', ')}), but the APPLE_TEAM_ID variable is not set. Set APPLE_TEAM_ID to your 10-character Apple Team ID (docs/developer-guide.md, "Releasing"), or remove the secrets to build without signing.`,
      };
    }
    return { ok: true, value: { enabled: false } };
  }

  if (!TEAM_ID_RE.test(teamId)) {
    return {
      ok: false,
      error: `APPLE_TEAM_ID (${JSON.stringify(teamId)}) must be a 10-character uppercase alphanumeric Apple Team ID.`,
    };
  }

  const missing = APPLE_SIGNING_SECRETS.filter((name) => !presentSecrets.includes(name));
  if (missing.length > 0) {
    return {
      ok: false,
      error: `APPLE_TEAM_ID is set, but required Apple signing secrets are missing: ${missing.join(', ')} (docs/developer-guide.md, "Releasing").`,
    };
  }

  const apiKeyId = env.APPLE_API_KEY_ID!.trim();
  if (!API_KEY_ID_RE.test(apiKeyId)) {
    return { ok: false, error: 'APPLE_API_KEY_ID must be 6–20 uppercase alphanumeric characters.' };
  }

  const apiIssuer = env.APPLE_API_ISSUER!.trim();
  if (!API_ISSUER_RE.test(apiIssuer)) {
    return { ok: false, error: 'APPLE_API_ISSUER must be a UUID (xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx).' };
  }

  return {
    ok: true,
    value: {
      enabled: true,
      teamId,
      certP12: env.APPLE_CERT_P12!.trim(),
      certPassword: env.APPLE_CERT_PASSWORD!,
      apiKey: env.APPLE_API_KEY!.trim(),
      apiKeyId,
      apiIssuer,
    },
  };
}

/** Decodes a base64 string (ignoring embedded whitespace) into a non-empty Buffer. */
export function decodeBase64Secret(raw: string, label: string): Buffer {
  const clean = raw.replace(/\s+/g, '');
  if (!clean || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw new Error(`${label} is not valid base64.`);
  }
  const buf = Buffer.from(clean, 'base64');
  if (buf.length === 0) throw new Error(`${label} decoded to an empty buffer.`);
  return buf;
}

/**
 * Decodes an App Store Connect API `.p8` key, accepting either raw PEM text (`-----BEGIN PRIVATE KEY-----`)
 * or a base64-encoded `.p8` file.
 */
export function decodeApiKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (trimmed.startsWith('-----BEGIN ')) {
    if (!trimmed.includes('-----END ')) throw new Error('APPLE_API_KEY PEM is missing its END marker.');
    return Buffer.from(`${trimmed}\n`, 'utf8');
  }
  const decoded = decodeBase64Secret(trimmed, 'APPLE_API_KEY');
  const text = decoded.toString('utf8').trim();
  if (!text.startsWith('-----BEGIN ') || !text.includes('-----END ')) {
    throw new Error('APPLE_API_KEY must be a PEM private key (.p8), raw or base64-encoded.');
  }
  return Buffer.from(`${text}\n`, 'utf8');
}

/** Extracts the 10-character `TeamIdentifier` from `codesign -dvv` stderr output, or undefined if ad-hoc / unset. */
export function parseTeamIdentifier(codesignStderr: string): string | undefined {
  const m = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(codesignStderr);
  return m?.[1];
}

/** Finds the SHA-1 hash of the `Developer ID Application` identity matching `teamId` in `security find-identity` output. */
export function findDeveloperIdIdentity(findIdentityStdout: string, teamId: string): { hash: string; name: string } | undefined {
  const matches: { hash: string; name: string }[] = [];
  for (const line of findIdentityStdout.split('\n')) {
    const m = /^\s*\d+\)\s+([0-9A-F]{40})\s+"(Developer ID Application:[^"]+\(([A-Z0-9]{10})\))"/i.exec(line);
    if (m && m[3] === teamId) {
      matches.push({ hash: m[1]!.toUpperCase(), name: m[2]! });
    }
  }
  return matches[0];
}

export type MachOKind = 'executable' | 'library';

/** Mach-O filetypes (`<mach-o/loader.h>`): executables vs signable shared libraries/bundles. */
const MH_EXECUTE = 2;
const SIGNABLE_LIBRARY_FILETYPES = new Set([
  5, // MH_PRELOAD
  6, // MH_DYLIB
  7, // MH_DYLINKER
  8, // MH_BUNDLE
  11, // MH_KEXT_BUNDLE
]);

/**
 * Inspects a single-arch Mach-O header (first 16 bytes) and returns `'executable'` or `'library'`,
 * or `undefined` if the bytes are not a signable Mach-O binary (e.g. `.o` object, `.dSYM`, core dump).
 */
export function inspectSingleMachO(buf: Buffer): MachOKind | undefined {
  if (buf.length < 16) return undefined;
  const magic = buf.readUInt32BE(0);
  let filetype: number;
  if (magic === 0xfeedface || magic === 0xfeedfacf) {
    filetype = buf.readUInt32BE(12);
  } else if (magic === 0xcefaedfe || magic === 0xcffaedfe) {
    filetype = buf.readUInt32LE(12);
  } else {
    return undefined;
  }
  if (filetype === MH_EXECUTE) return 'executable';
  if (SIGNABLE_LIBRARY_FILETYPES.has(filetype)) return 'library';
  return undefined;
}

/**
 * Checks whether a regular file on disk is a Mach-O binary (single-arch or fat/universal) by reading
 * only its header bytes (no subprocesses).
 */
export function inspectMachOFile(filePath: string): MachOKind | undefined {
  let fd: number;
  try {
    fd = openSync(filePath, 'r');
  } catch {
    return undefined;
  }
  try {
    const header = Buffer.alloc(48);
    const n = readSync(fd, header, 0, header.length, 0);
    if (n < 16) return undefined;
    const single = inspectSingleMachO(header.subarray(0, n));
    if (single) return single;

    const magic = header.readUInt32BE(0);
    // Fat Mach-O 32-bit (0xcafebabe, 28-byte header+first fat_arch) or 64-bit (0xcafebabf, 40-byte header+first fat_arch_64).
    // Java .class files also start with 0xcafebabe, with classfile major version (>= 45) in bytes 6..7
    // (so uint32 at offset 4 is >= 45). Real fat binaries have nfat_arch between 1 and 20.
    if ((magic === 0xcafebabe && n >= 28) || (magic === 0xcafebabf && n >= 40)) {
      const nfat = header.readUInt32BE(4);
      if (nfat < 1 || nfat > 20) return undefined;
      const sliceOffset = magic === 0xcafebabe ? header.readUInt32BE(16) : Number(header.readBigUInt64BE(16));
      if (!Number.isSafeInteger(sliceOffset) || sliceOffset < 8) return undefined;
      const slice = Buffer.alloc(16);
      const sn = readSync(fd, slice, 0, slice.length, sliceOffset);
      return sn >= 16 ? inspectSingleMachO(slice) : undefined;
    }
    return undefined;
  } finally {
    closeSync(fd);
  }
}

export interface SignTarget {
  path: string;
  entitlements: boolean;
}

const BUNDLE_EXTS = new Set(['.app', '.framework', '.xpc', '.appex', '.plugin', '.bundle']);
const EXECUTABLE_BUNDLE_EXTS = new Set(['.app', '.xpc', '.appex']);

/**
 * Plans the inside-out list of signing targets for a macOS `.app` bundle:
 * - all nested Mach-O binaries (except a bundle's own main binary, which signing the bundle signs),
 * - all nested bundles (`.framework`, `.app`, `.xpc`, `.appex`, `.plugin`, `.bundle`),
 * sorted deepest-first (files before directories at equal depth), ending with `appPath` itself.
 *
 * Executables and `.app`/`.xpc`/`.appex` bundles receive entitlements; dynamic libraries (`.dylib`,
 * `.node`, `.so`) and `.framework` bundles do not. Symlinks are never followed.
 */
export function planMacSignTargets(appPath: string): SignTarget[] {
  const root = resolve(appPath);
  const bundleRoots = new Map<string, string>(); // resolved bundle path -> ext
  bundleRoots.set(root, '.app');

  const files: { path: string; kind: MachOKind; depth: number }[] = [];
  const bundles: { path: string; entitlements: boolean; depth: number }[] = [];

  const walk = (dir: string, depth: number) => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      const st = lstatSync(full);
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) {
        const ext = extname(name);
        if (BUNDLE_EXTS.has(ext)) {
          bundleRoots.set(full, ext);
          bundles.push({ path: full, entitlements: EXECUTABLE_BUNDLE_EXTS.has(ext), depth: depth + 1 });
        }
        walk(full, depth + 1);
      } else if (st.isFile()) {
        const kind = inspectMachOFile(full);
        if (kind) files.push({ path: full, kind, depth: depth + 1 });
      }
    }
  };

  walk(root, 0);

  // Skip a bundle's own main Mach-O binary: signing the enclosing bundle signs it and seals CodeResources.
  const isBundleMainBinary = (filePath: string): boolean => {
    const rel = relative(root, filePath);
    const parts = rel.split(sep);
    // Main binary of the outer .app: Contents/MacOS/<appStem>
    if (parts.length === 3 && parts[0] === 'Contents' && parts[1] === 'MacOS' && parts[2] === basename(root, '.app')) {
      return true;
    }
    // Walk ancestors to find the nearest enclosing bundle.
    let cur = dirname(filePath);
    while (cur.length > root.length) {
      const ext = bundleRoots.get(cur);
      if (ext) {
        const inner = relative(cur, filePath).split(sep);
        const stem = basename(cur, ext);
        if (ext === '.framework' && inner.length === 3 && inner[0] === 'Versions' && inner[2] === stem) return true;
        if (ext === '.framework' && inner.length === 1 && inner[0] === stem) return true;
        if (ext !== '.framework' && inner.length === 3 && inner[0] === 'Contents' && inner[1] === 'MacOS' && inner[2] === stem) {
          return true;
        }
        return false;
      }
      cur = dirname(cur);
    }
    return false;
  };

  type Entry = { path: string; entitlements: boolean; depth: number; isDir: boolean };
  const inner: Entry[] = [
    ...files
      .filter((f) => !isBundleMainBinary(f.path))
      .map((f) => ({ path: f.path, entitlements: f.kind === 'executable', depth: f.depth, isDir: false })),
    ...bundles.map((b) => ({ path: b.path, entitlements: b.entitlements, depth: b.depth, isDir: true })),
  ];

  inner.sort((a, b) => {
    if (b.depth !== a.depth) return b.depth - a.depth;
    if (a.isDir !== b.isDir) return a.isDir ? 1 : -1;
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
  });

  return [...inner.map(({ path, entitlements }) => ({ path, entitlements })), { path: root, entitlements: true }];
}

function execStrict(cmd: string, args: string[], timeoutMs = 300_000): { stdout: string; stderr: string } {
  const r = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error) throw new Error(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) {
    const detail = [r.stderr?.trim(), r.stdout?.trim()].filter(Boolean).join('\n');
    throw new Error(`${cmd} failed (exit ${r.status ?? 'signal'})${detail ? `:\n${detail}` : ''}`);
  }
  return { stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** Signs every planned target inside `appPath` inside-out. */
export function signAppBundle(o: {
  appPath: string;
  identity: string;
  entitlements: string;
  keychain?: string;
  timestamp: boolean;
}): SignTarget[] {
  const targets = planMacSignTargets(o.appPath);
  for (const target of targets) {
    const args = ['--sign', o.identity, '--force', '--options', 'runtime'];
    if (o.timestamp) args.push('--timestamp');
    if (o.keychain) args.push('--keychain', o.keychain);
    if (target.entitlements) args.push('--entitlements', o.entitlements);
    args.push(target.path);
    execStrict('/usr/bin/codesign', args, 120_000);
  }
  return targets;
}

/** Submits an artifact (`.zip` or `.dmg`) to Apple's notary service and waits for acceptance. */
function notarizeArtifact(o: { artifact: string; keyPath: string; keyId: string; issuer: string }): void {
  const r = spawnSync(
    '/usr/bin/xcrun',
    [
      'notarytool',
      'submit',
      o.artifact,
      '--key',
      o.keyPath,
      '--key-id',
      o.keyId,
      '--issuer',
      o.issuer,
      '--wait',
      '--output-format',
      'json',
    ],
    { encoding: 'utf8', timeout: 20 * 60_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (r.error) throw new Error(`xcrun notarytool: ${r.error.message}`);

  let parsed: { id?: string; status?: string; message?: string } | undefined;
  try {
    parsed = JSON.parse(r.stdout || '{}') as { id?: string; status?: string; message?: string };
  } catch {
    parsed = undefined;
  }

  if (r.status === 0 && parsed?.status === 'Accepted') {
    console.log(`Notarized ${basename(o.artifact)} (submission ${parsed.id ?? 'unknown'}).`);
    return;
  }

  let notaryLog = '';
  if (parsed?.id) {
    const log = spawnSync(
      '/usr/bin/xcrun',
      ['notarytool', 'log', parsed.id, '--key', o.keyPath, '--key-id', o.keyId, '--issuer', o.issuer],
      { encoding: 'utf8', timeout: 120_000, maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    notaryLog = (log.stdout || log.stderr || '').trim();
  }
  throw new Error(
    `Notarization failed for ${basename(o.artifact)} (status=${parsed?.status ?? 'unknown'}, exit=${r.status ?? 'signal'}): ${[
      parsed?.message,
      !parsed ? r.stdout?.trim() : undefined,
      r.stderr?.trim(),
      notaryLog,
    ]
      .filter(Boolean)
      .join('\n')}`,
  );
}

/**
 * Detaches a mounted disk image cleanly, retrying briefly when Spotlight (`mds`) or `fseventsd` holds
 * a freshly written volume busy on macOS runners.
 */
function detachDmgWithRetry(mount: string, attempts = 5): void {
  const sleep = new Int32Array(new SharedArrayBuffer(4));
  let lastErr = '';
  for (let i = 1; i <= attempts; i++) {
    const r = spawnSync('/usr/bin/hdiutil', ['detach', mount], {
      encoding: 'utf8',
      timeout: 120_000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.status === 0) return;
    lastErr = [r.stderr?.trim(), r.stdout?.trim(), r.error?.message].filter(Boolean).join('\n');
    if (i < attempts) Atomics.wait(sleep, 0, 0, i * 2_000);
  }
  throw new Error(`/usr/bin/hdiutil detach failed after ${attempts} attempts${lastErr ? `:\n${lastErr}` : ''}`);
}

/**
 * Re-signs a macOS `.dmg` (and its `Harness Relay.app`), preserving the disk image layout.
 * With `notarize` set, uses an ephemeral keychain + Developer ID + Apple notarization + stapling + `spctl`;
 * without `notarize` (used by local tests), signs ad-hoc (`identity: '-'`) without timestamps or notarization.
 */
export function resignMacDmg(o: {
  inputDmg: string;
  outputDmg: string;
  entitlements: string;
  config?: Extract<MacSigningConfig, { enabled: true }>;
}): void {
  const inputDmg = resolve(o.inputDmg);
  const outputDmg = resolve(o.outputDmg);
  const entitlements = resolve(o.entitlements);
  if (!existsSync(inputDmg)) throw new Error(`Input disk image not found: ${inputDmg}`);
  if (!existsSync(entitlements) || !statSync(entitlements).isFile()) {
    throw new Error(`Entitlements file not found: ${entitlements}`);
  }

  const work = mkdtempSync(join(tmpdir(), 'relay-sign-mac-'));
  chmodSync(work, 0o700);
  const mount = join(work, 'mnt');
  mkdirSync(mount, { mode: 0o700 });

  let mounted = false;
  let keychainPath: string | undefined;
  let previousKeychains: string[] | undefined;

  try {
    let identity = '-';
    let keyPath: string | undefined;

    if (o.config) {
      // Ephemeral keychain for the Developer ID certificate, removed in finally.
      keychainPath = join(work, 'signing.keychain-db');
      const keychainPassword = randomBytes(24).toString('hex');
      const p12Path = join(work, 'cert.p12');
      writeFileSync(p12Path, decodeBase64Secret(o.config.certP12, 'APPLE_CERT_P12'), { mode: 0o600 });

      const listed = execStrict('/usr/bin/security', ['list-keychains', '-d', 'user']).stdout;
      previousKeychains = listed
        .split('\n')
        .map((line) => line.trim().replace(/^"|"$/g, ''))
        .filter(Boolean);

      execStrict('/usr/bin/security', ['create-keychain', '-p', keychainPassword, keychainPath]);
      execStrict('/usr/bin/security', ['set-keychain-settings', '-lut', '21600', keychainPath]);
      execStrict('/usr/bin/security', ['unlock-keychain', '-p', keychainPassword, keychainPath]);
      execStrict('/usr/bin/security', [
        'import',
        p12Path,
        '-k',
        keychainPath,
        '-P',
        o.config.certPassword,
        '-f',
        'pkcs12',
        '-T',
        '/usr/bin/codesign',
        '-T',
        '/usr/bin/security',
      ]);
      execStrict('/usr/bin/security', [
        'set-key-partition-list',
        '-S',
        'apple-tool:,apple:,codesign:',
        '-s',
        '-k',
        keychainPassword,
        keychainPath,
      ]);
      execStrict('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', keychainPath, ...previousKeychains]);
      rmSync(p12Path, { force: true });

      const found = findDeveloperIdIdentity(
        execStrict('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning', keychainPath]).stdout,
        o.config.teamId,
      );
      if (!found) {
        throw new Error(`No valid "Developer ID Application" certificate for Team ID ${o.config.teamId} was found in APPLE_CERT_P12.`);
      }
      identity = found.hash;
      console.log(`Using signing identity: ${found.name}`);

      keyPath = join(work, 'AuthKey.p8');
      writeFileSync(keyPath, decodeApiKey(o.config.apiKey), { mode: 0o600 });
    }

    // Convert original DMG to read-write with headroom so electron-builder's layout and Applications symlink stay intact.
    const rwDmg = join(work, 'rw.dmg');
    execStrict('/usr/bin/hdiutil', ['convert', inputDmg, '-format', 'UDRW', '-o', rwDmg], 300_000);
    const rwSizeMB = Math.ceil(statSync(rwDmg).size / (1024 * 1024)) + 150;
    execStrict('/usr/bin/hdiutil', ['resize', '-size', `${rwSizeMB}m`, rwDmg], 120_000);

    execStrict('/usr/bin/hdiutil', ['attach', '-nobrowse', '-noautoopen', '-mountpoint', mount, rwDmg], 120_000);
    mounted = true;

    const apps = readdirSync(mount).filter((name) => name.endsWith('.app'));
    if (apps.length !== 1) throw new Error(`Expected one .app in ${basename(inputDmg)}, found ${apps.length}.`);
    const appName = apps[0]!;
    const mountedApp = join(mount, appName);
    const stagedApp = join(work, appName);

    execStrict('/usr/bin/ditto', [mountedApp, stagedApp], 300_000);

    // Sign every nested binary, framework, helper app, and the outer app inside-out.
    const targets = signAppBundle({
      appPath: stagedApp,
      identity,
      entitlements,
      keychain: keychainPath,
      timestamp: Boolean(o.config),
    });
    console.log(`Signed ${targets.length} targets inside ${appName}.`);

    execStrict('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', stagedApp], 120_000);

    if (o.config && keyPath) {
      const appInfo = execStrict('/usr/bin/codesign', ['-dvv', stagedApp], 60_000);
      const gotTeam = parseTeamIdentifier(appInfo.stderr);
      if (gotTeam !== o.config.teamId) {
        throw new Error(`Signed ${appName} has TeamIdentifier=${gotTeam ?? 'not set'}, expected ${o.config.teamId}.`);
      }

      // Notarize and staple the .app itself so auto-updates extracted from the DMG carry their ticket offline.
      const appZip = join(work, 'app.zip');
      execStrict('/usr/bin/ditto', ['-c', '-k', '--keepParent', stagedApp, appZip], 300_000);
      notarizeArtifact({ artifact: appZip, keyPath, keyId: o.config.apiKeyId, issuer: o.config.apiIssuer });
      rmSync(appZip, { force: true });

      execStrict('/usr/bin/xcrun', ['stapler', 'staple', stagedApp], 120_000);
      execStrict('/usr/bin/xcrun', ['stapler', 'validate', stagedApp], 120_000);
      execStrict('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', stagedApp], 120_000);
      execStrict('/usr/sbin/spctl', ['--assess', '--type', 'exec', '--verbose=2', stagedApp], 120_000);
    }

    // Put the signed (and stapled) .app back into the DMG and convert to compressed read-only.
    rmSync(mountedApp, { recursive: true, force: true });
    execStrict('/usr/bin/ditto', [stagedApp, mountedApp], 300_000);

    detachDmgWithRetry(mount);
    mounted = false;

    const tmpOut = join(work, 'out.dmg');
    execStrict('/usr/bin/hdiutil', ['convert', rwDmg, '-format', 'UDZO', '-imagekey', 'zlib-level=9', '-o', tmpOut], 300_000);

    const dmgSignArgs = ['--sign', identity, '--force'];
    if (o.config) dmgSignArgs.push('--timestamp');
    if (keychainPath) dmgSignArgs.push('--keychain', keychainPath);
    dmgSignArgs.push(tmpOut);
    execStrict('/usr/bin/codesign', dmgSignArgs, 120_000);
    execStrict('/usr/bin/codesign', ['--verify', '--strict', '--verbose=2', tmpOut], 120_000);

    if (o.config && keyPath) {
      const dmgInfo = execStrict('/usr/bin/codesign', ['-dvv', tmpOut], 60_000);
      const gotTeam = parseTeamIdentifier(dmgInfo.stderr);
      if (gotTeam !== o.config.teamId) {
        throw new Error(`Signed DMG has TeamIdentifier=${gotTeam ?? 'not set'}, expected ${o.config.teamId}.`);
      }

      notarizeArtifact({ artifact: tmpOut, keyPath, keyId: o.config.apiKeyId, issuer: o.config.apiIssuer });
      execStrict('/usr/bin/xcrun', ['stapler', 'staple', tmpOut], 120_000);
      execStrict('/usr/bin/xcrun', ['stapler', 'validate', tmpOut], 120_000);
      execStrict(
        '/usr/sbin/spctl',
        ['--assess', '--type', 'open', '--context', 'context:primary-signature', '--verbose=2', tmpOut],
        120_000,
      );
    }

    mkdirSync(dirname(outputDmg), { recursive: true });
    rmSync(outputDmg, { force: true });
    try {
      renameSync(tmpOut, outputDmg);
    } catch {
      execStrict('/usr/bin/ditto', [tmpOut, outputDmg], 300_000);
    }
    console.log(`Wrote verified installer: ${outputDmg}`);
  } finally {
    if (mounted) {
      spawnSync('/usr/bin/hdiutil', ['detach', '-force', mount], { timeout: 60_000, stdio: 'ignore' });
    }
    if (previousKeychains && previousKeychains.length > 0) {
      spawnSync('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', ...previousKeychains], { timeout: 30_000, stdio: 'ignore' });
    }
    if (keychainPath && existsSync(keychainPath)) {
      spawnSync('/usr/bin/security', ['delete-keychain', keychainPath], { timeout: 30_000, stdio: 'ignore' });
    }
    rmSync(work, { recursive: true, force: true });
  }
}

function main(argv: string[]): void {
  const args: string[] = [];
  let entitlements = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'desktop', 'entitlements.mac.plist');
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--entitlements') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) {
        console.error('::error::--entitlements requires a path to a plist file.');
        process.exit(1);
      }
      entitlements = resolve(value);
    } else {
      args.push(argv[i]!);
    }
  }
  if (args.length !== 2) {
    console.error('Usage: node scripts/sign-mac.ts <input.dmg> <output.dmg> [--entitlements <plist>]');
    process.exit(1);
  }
  const checked = validateMacSigningConfig(process.env);
  if (!checked.ok) {
    console.error(`::error::${checked.error}`);
    process.exit(1);
  }
  if (!checked.value.enabled) {
    console.error('::error::APPLE_TEAM_ID is not set: nothing to sign with.');
    process.exit(1);
  }
  resignMacDmg({ inputDmg: args[0]!, outputDmg: args[1]!, entitlements, config: checked.value });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2));
}

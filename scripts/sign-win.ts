/**
 * Signs and verifies Windows desktop app binaries and NSIS installers using Certum Code Signing in
 * the Cloud (SimplySign) via Jsign (`CERTUMCLOUD`).
 *
 * The Release workflow runs this in isolated jobs (`sign_win_app` and `sign_win`, on `windows-latest`)
 * that install no npm packages, so Certum's credentials never enter any job that runs third-party npm
 * packages (`build`, `pack_win`). Windows signing runs for final releases only — release candidates
 * (`-rc*`) always stay unsigned so Certum cloud signing is reserved for final builds.
 *
 * Jsign (`jsign-7.7.jar`, verified against a pinned SHA-256 checksum) authenticates directly against
 * Certum SimplySign over HTTPS using the account email and TOTP seed, caches its session token on disk
 * across files, signs PE binaries with SHA-256 and RFC 3161 timestamping (`http://time.certum.pl`),
 * and this script verifies every signed binary with Windows' native `Get-AuthenticodeSignature`.
 *
 * Configuration (checked upfront by the workflow's `win_signing` job too):
 *   CERTUM_CERT_ALIAS     certificate Common Name (CN) or 40-char SHA-1 thumbprint (variable; enables signing)
 *   CERTUM_CARD           optional 16-digit SimplySign virtual card number (variable; only when >1 card)
 *   CERTUM_EMAIL          Certum SimplySign account email (secret)
 *   CERTUM_TOTP_SECRET    Base32 TOTP seed or full `otpauth://` setup URI (secret)
 *
 * Usage:
 *   node scripts/sign-win.ts sign-dir <dir1> [dir2 ...]
 *   node scripts/sign-win.ts sign-file <file1.exe> [file2.exe ...]
 *   node scripts/sign-win.ts verify-file <file1.exe> [file2.exe ...]
 *
 * Only erasable TypeScript and Node's own modules: run with plain `node`, with no `npm ci`.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Pinned Jsign release JAR (`ebourg/jsign`, Apache-2.0) with native `CERTUMCLOUD` support. */
export const JSIGN_VERSION = '7.7';
export const JSIGN_URL = `https://github.com/ebourg/jsign/releases/download/${JSIGN_VERSION}/jsign-${JSIGN_VERSION}.jar`;
export const JSIGN_SHA256 = '61045bff112a523422fc0a8aa90b45c3606666608ad07b180809adc25dea4db1';

/** RFC 3161 timestamp servers (Certum primary, DigiCert fallback). */
export const DEFAULT_TSA_URLS = 'http://time.certum.pl,http://timestamp.digicert.com';
export const APP_SIGN_NAME = 'Harness Relay';
export const APP_SIGN_URL = 'https://harnessrelay.app';

/** Valid 16-digit Certum SimplySign virtual card number. */
export const CERTUM_CARD_RE = /^[0-9]{16}$/;
/** Valid 40-character hexadecimal SHA-1 certificate thumbprint. */
export const SHA1_THUMBPRINT_RE = /^[0-9a-fA-F]{40}$/;
/** Basic email format without whitespace or Jsign's `|` storepass delimiter. */
export const CERTUM_EMAIL_RE = /^[^\s@|]+@[^\s@|]+\.[^\s@|]+$/;
/** Certificate alias (CN or SHA-1 thumbprint): non-empty, no newlines/control chars or `|`. */
export const CERTUM_ALIAS_RE = /^[^\x00-\x1f\x7f|]{1,200}$/;
/** Valid Base32 TOTP seed (RFC 4648 alphabet, optional `=` padding, at least 16 unpadded chars = 80 bits). */
export const BASE32_RE = /^[A-Z2-7]+=*$/;

export const CERTUM_SIGNING_SECRETS = ['CERTUM_EMAIL', 'CERTUM_TOTP_SECRET'] as const;

export type WinSigningConfig =
  | { configured: false; enabled: false }
  | {
      configured: true;
      enabled: boolean;
      alias: string;
      card?: string;
      email: string;
      totpSeed: string;
    };

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Extracts and normalizes a Base32 TOTP seed from either a raw seed string or an `otpauth://` URI
 * (as scanned from Certum SimplySign's authenticator setup QR code).
 */
export function extractTotpSeed(raw: string): ValidationResult<string> {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: 'CERTUM_TOTP_SECRET is empty.' };

  let candidate = trimmed;
  if (/^otpauth:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      return { ok: false, error: 'CERTUM_TOTP_SECRET is not a valid otpauth:// URI.' };
    }
    if (parsed.protocol.toLowerCase() !== 'otpauth:') {
      return { ok: false, error: 'CERTUM_TOTP_SECRET must use the otpauth:// scheme or be a raw Base32 seed.' };
    }
    const secret = parsed.searchParams.get('secret')?.trim() ?? '';
    if (!secret) {
      return { ok: false, error: 'CERTUM_TOTP_SECRET otpauth:// URI is missing its secret query parameter.' };
    }
    candidate = secret;
  }

  const normalized = candidate.replace(/[\s-]+/g, '').toUpperCase();
  const unpadded = normalized.replace(/=+$/, '');
  const rem = unpadded.length % 8;
  if (!BASE32_RE.test(normalized) || unpadded.length < 16 || rem === 1 || rem === 3 || rem === 6) {
    return {
      ok: false,
      error: 'CERTUM_TOTP_SECRET must be a valid Base32 TOTP seed (at least 16 Base32 characters) or an otpauth:// URI containing one.',
    };
  }
  // Return unpadded Base32: Jsign 7.7's CertumCloudCredentials.decodeSeed() pads to a multiple of 8
  // with `=`, so passing pre-padded strings with non-multiple-of-8 length would cause extra `=` padding.
  return { ok: true, value: unpadded };
}

/**
 * Windows signing runs only when Certum Cloud is configured AND the release is a final release
 * (never for release candidates).
 */
export function shouldRunWinSigning(configured: boolean, prerelease: boolean): boolean {
  return configured && !prerelease;
}

/**
 * Reads and validates the Windows Certum SimplySign configuration from the environment.
 *
 * - Without `CERTUM_CERT_ALIAS` and with none of `CERTUM_CARD`, `CERTUM_EMAIL`, `CERTUM_TOTP_SECRET` set:
 *   disabled (`configured: false, enabled: false`).
 * - Without `CERTUM_CERT_ALIAS` when any other Certum setting/secret is set: refused (avoid silently
 *   shipping unsigned final releases due to a forgotten variable).
 * - With `CERTUM_CERT_ALIAS` set: requires a valid alias, both secrets, well-formed email and TOTP seed,
 *   and (if set) a 16-digit `CERTUM_CARD`. When `prerelease` is true, `configured` is true and `enabled`
 *   is false (release candidates stay unsigned).
 */
export function validateWinSigningConfig(env: NodeJS.ProcessEnv, o: { prerelease?: boolean } = {}): ValidationResult<WinSigningConfig> {
  const alias = env.CERTUM_CERT_ALIAS?.trim() ?? '';
  const card = env.CERTUM_CARD?.trim() ?? '';
  const email = env.CERTUM_EMAIL?.trim() ?? '';
  const totpRaw = env.CERTUM_TOTP_SECRET?.trim() ?? '';

  const presentOther: string[] = [];
  if (card) presentOther.push('CERTUM_CARD');
  if (email) presentOther.push('CERTUM_EMAIL');
  if (totpRaw) presentOther.push('CERTUM_TOTP_SECRET');

  if (!alias) {
    if (presentOther.length > 0) {
      return {
        ok: false,
        error: `Certum signing settings are set (${presentOther.join(', ')}), but the CERTUM_CERT_ALIAS variable is not set. Set CERTUM_CERT_ALIAS to your certificate Common Name or 40-character SHA-1 thumbprint (docs/developer-guide.md, "Releasing"), or remove the secrets to build without Windows signing.`,
      };
    }
    return { ok: true, value: { configured: false, enabled: false } };
  }

  if (!CERTUM_ALIAS_RE.test(alias)) {
    return {
      ok: false,
      error: 'CERTUM_CERT_ALIAS must be 1–200 printable characters without "|" or control characters.',
    };
  }

  const missing: string[] = [];
  if (!email) missing.push('CERTUM_EMAIL');
  if (!totpRaw) missing.push('CERTUM_TOTP_SECRET');
  if (missing.length > 0) {
    return {
      ok: false,
      error: `CERTUM_CERT_ALIAS is set, but required Certum signing secrets are missing: ${missing.join(', ')} (docs/developer-guide.md, "Releasing").`,
    };
  }

  if (!CERTUM_EMAIL_RE.test(email)) {
    return { ok: false, error: 'CERTUM_EMAIL must be a valid email address without spaces or "|".' };
  }

  const seed = extractTotpSeed(totpRaw);
  if (!seed.ok) return seed;

  if (card && !CERTUM_CARD_RE.test(card)) {
    return { ok: false, error: 'CERTUM_CARD must be a 16-digit Certum SimplySign virtual card number.' };
  }

  const prerelease = Boolean(o.prerelease);
  return {
    ok: true,
    value: {
      configured: true,
      enabled: shouldRunWinSigning(true, prerelease),
      alias,
      ...(card ? { card } : {}),
      email,
      totpSeed: seed.value,
    },
  };
}

/** Masks sensitive strings from command output or error messages before logging. */
export function maskSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const s of secrets) {
    if (s && s.length >= 4) out = out.replaceAll(s, '[REDACTED]');
  }
  return out;
}

const SIGNABLE_PE_EXTS = new Set(['.exe', '.dll', '.node']);

/**
 * Inspects a buffer containing at least the DOS header + PE header at `e_lfanew` and returns `'pe'`
 * for valid Windows PE32 / PE32+ executables and DLLs, or `undefined` otherwise.
 */
export function inspectPEBuffer(buf: Buffer): 'pe' | undefined {
  if (buf.length < 0x40) return undefined;
  // DOS MZ header
  if (buf[0] !== 0x4d || buf[1] !== 0x5a) return undefined;
  const peOffset = buf.readUInt32LE(0x3c);
  if (peOffset < 0x40 || peOffset + 26 > buf.length) return undefined;
  // PE\0\0 signature
  if (buf[peOffset] !== 0x50 || buf[peOffset + 1] !== 0x45 || buf[peOffset + 2] !== 0x00 || buf[peOffset + 3] !== 0x00) {
    return undefined;
  }
  // COFF header is 20 bytes after the 4-byte PE signature; Optional Header magic is uint16 LE right after.
  const optMagic = buf.readUInt16LE(peOffset + 24);
  if (optMagic === 0x010b || optMagic === 0x020b) return 'pe';
  return undefined;
}

/**
 * Checks whether a regular file on disk is a Windows PE32 / PE32+ binary by reading only its DOS
 * and PE headers (no subprocesses).
 */
export function inspectPEFile(filePath: string): 'pe' | undefined {
  let fd: number;
  try {
    fd = openSync(filePath, 'r');
  } catch {
    return undefined;
  }
  try {
    const dos = Buffer.alloc(0x40);
    if (readSync(fd, dos, 0, dos.length, 0) < 0x40) return undefined;
    if (dos[0] !== 0x4d || dos[1] !== 0x5a) return undefined;
    const peOffset = dos.readUInt32LE(0x3c);
    if (peOffset < 0x40 || peOffset > 16 * 1024 * 1024) return undefined;
    const peHdr = Buffer.alloc(26);
    if (readSync(fd, peHdr, 0, peHdr.length, peOffset) < 26) return undefined;
    if (peHdr[0] !== 0x50 || peHdr[1] !== 0x45 || peHdr[2] !== 0x00 || peHdr[3] !== 0x00) return undefined;
    const optMagic = peHdr.readUInt16LE(24);
    return optMagic === 0x010b || optMagic === 0x020b ? 'pe' : undefined;
  } finally {
    closeSync(fd);
  }
}

/**
 * Finds all signable PE binaries (`.exe`, `.dll`, `.node`) inside `dirPath` recursively without
 * following symlinks, sorted deterministically.
 */
export function planWinSignTargets(dirPath: string): string[] {
  const root = resolve(dirPath);
  const found: string[] = [];
  const walk = (dir: string) => {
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
        walk(full);
      } else if (st.isFile() && SIGNABLE_PE_EXTS.has(extname(name).toLowerCase())) {
        if (inspectPEFile(full) === 'pe') found.push(full);
      }
    }
  };
  walk(root);
  found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return found;
}

/**
 * Extracts the Common Name (`CN`) RDN from an X.509 Subject Distinguished Name string as returned by
 * Windows PowerShell's `SignerCertificate.Subject` (handles both quoted values with commas and
 * unquoted values).
 */
export function parseAuthenticodeSubjectCN(subject: string): string | undefined {
  let i = 0;
  const len = subject.length;
  while (i < len) {
    while (i < len && (subject[i] === ' ' || subject[i] === '\t' || subject[i] === ',' || subject[i] === ';')) i++;
    const eq = subject.indexOf('=', i);
    if (eq < 0) break;
    const key = subject.slice(i, eq).trim().toUpperCase();
    i = eq + 1;
    while (i < len && (subject[i] === ' ' || subject[i] === '\t')) i++;
    let value = '';
    if (i < len && subject[i] === '"') {
      i++;
      while (i < len) {
        if (subject[i] === '"') {
          if (subject[i + 1] === '"') {
            value += '"';
            i += 2;
          } else {
            i++;
            break;
          }
        } else if (subject[i] === '\\' && i + 1 < len) {
          value += subject[i + 1];
          i += 2;
        } else {
          value += subject[i];
          i++;
        }
      }
      while (i < len && subject[i] !== ',' && subject[i] !== ';') i++;
    } else {
      while (i < len && subject[i] !== ',' && subject[i] !== ';') {
        if (subject[i] === '\\' && i + 1 < len) {
          value += subject[i + 1];
          i += 2;
        } else {
          value += subject[i];
          i++;
        }
      }
      value = value.trim();
    }
    if (key === 'CN') return value || undefined;
    if (i < len && (subject[i] === ',' || subject[i] === ';')) i++;
  }
  return undefined;
}

export interface AuthenticodeInfo {
  path: string;
  status: string;
  statusMessage?: string;
  subject?: string;
  thumbprint?: string;
  hasTimestamp: boolean;
}

/**
 * Checks whether a Windows Authenticode verification result is valid, timestamped (unless disabled),
 * and signed by the expected certificate Common Name or 40-character SHA-1 thumbprint.
 */
export function matchesExpectedSigner(
  sig: AuthenticodeInfo,
  expectedAlias: string,
  o: { requireTimestamp?: boolean } = {},
): { ok: true } | { ok: false; reason: string } {
  if (sig.status !== 'Valid') {
    return { ok: false, reason: `status is ${sig.status}${sig.statusMessage ? ` (${sig.statusMessage})` : ''}` };
  }
  if (o.requireTimestamp !== false && !sig.hasTimestamp) {
    return { ok: false, reason: 'missing RFC 3161 / Authenticode timestamp' };
  }
  const expected = expectedAlias.trim();
  if (SHA1_THUMBPRINT_RE.test(expected)) {
    const got = sig.thumbprint?.trim().toUpperCase() ?? '';
    if (got !== expected.toUpperCase()) {
      return { ok: false, reason: `thumbprint ${got || '(none)'} does not match expected ${expected.toUpperCase()}` };
    }
    return { ok: true };
  }
  const cn = sig.subject ? parseAuthenticodeSubjectCN(sig.subject) : undefined;
  if (!cn || cn.toLowerCase() !== expected.toLowerCase()) {
    return { ok: false, reason: `signer CN ${JSON.stringify(cn ?? '')} does not match expected ${JSON.stringify(expected)}` };
  }
  return { ok: true };
}

/**
 * Builds the `java` argument list for Jsign `CERTUMCLOUD` signing. Credentials are always passed via
 * `file:<passFile>` and never in command-line arguments.
 */
export function buildJsignArgs(o: {
  jarPath: string;
  passFile: string;
  alias: string;
  card?: string;
  tsaUrls?: string;
  name?: string;
  url?: string;
  files: readonly string[];
}): string[] {
  const args = [
    '-jar',
    o.jarPath,
    '--storetype',
    'CERTUMCLOUD',
    '--storepass',
    `file:${o.passFile}`,
    '--alias',
    o.alias,
    '--alg',
    'SHA-256',
    '--tsaurl',
    o.tsaUrls ?? DEFAULT_TSA_URLS,
    '--tsmode',
    'RFC3161',
    '--replace',
    '--name',
    o.name ?? APP_SIGN_NAME,
    '--url',
    o.url ?? APP_SIGN_URL,
  ];
  if (o.card) args.push('--keystore', o.card);
  args.push(...o.files);
  return args;
}

/**
 * Detects whether a Jsign failure looks like Certum rejecting a single-use TOTP within the same
 * 30-second window so the caller can wait for the next TOTP window and retry once.
 */
export function isTotpReuseError(output: string): boolean {
  return /\b(401|403|unauthorized|invalid[_\s-]?grant|otp|totp|one-time password|authentication failed)\b/i.test(output);
}

/** Milliseconds until the next 30-second TOTP window plus a small safety margin. */
export function msUntilNextTotpWindow(nowMs = Date.now(), marginMs = 2_000): number {
  const period = 30_000;
  const elapsed = ((nowMs % period) + period) % period;
  return period - elapsed + marginMs;
}

/** Verifies that a local file matches an expected lowercase hex SHA-256 digest. */
export function verifyFileSha256(filePath: string, expectedSha256: string): void {
  const actual = createHash('sha256').update(readFileSync(filePath)).digest('hex');
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(`SHA-256 mismatch for ${basename(filePath)}: got ${actual}, expected ${expectedSha256.toLowerCase()}.`);
  }
}

/**
 * Ensures the pinned `jsign-7.7.jar` is present on disk and matches `JSIGN_SHA256` byte for byte.
 */
export async function ensureJsignJar(
  jarPath: string,
  o: { url?: string; expectedSha256?: string; fetchImpl?: typeof fetch } = {},
): Promise<string> {
  const target = resolve(jarPath);
  const expected = (o.expectedSha256 ?? JSIGN_SHA256).toLowerCase();
  if (existsSync(target)) {
    verifyFileSha256(target, expected);
    return target;
  }
  const url = o.url ?? JSIGN_URL;
  const fetchImpl = o.fetchImpl ?? fetch;
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Failed to download Jsign from ${url}: HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== expected) {
    throw new Error(`Downloaded Jsign JAR failed SHA-256 check: got ${actual}, expected ${expected}.`);
  }
  mkdirSync(resolve(target, '..'), { recursive: true });
  writeFileSync(target, bytes, { mode: 0o644 });
  return target;
}

/** Normalizes a filesystem path for map lookups (case-insensitive on Windows). */
export function pathKey(filePath: string, platform: NodeJS.Platform = process.platform): string {
  const resolved = resolve(filePath);
  return platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Resolves Windows PowerShell under SystemRoot so PATH lookup cannot hijack signature verification. */
export function resolveWindowsPowerShell(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform !== 'win32') return 'pwsh';
  const root = env.SystemRoot?.trim() || env.SYSTEMROOT?.trim() || 'C:\\Windows';
  return join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/** Fixed PowerShell script that inspects Authenticode signatures for JSON-listed paths in `RELAY_SIGN_PATHS_FILE`. */
const INSPECT_SIGNATURES_PS = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  '$paths = Get-Content -LiteralPath $env:RELAY_SIGN_PATHS_FILE -Raw -Encoding UTF8 | ConvertFrom-Json',
  '$results = @()',
  'foreach ($p in @($paths)) {',
  '  $sig = Get-AuthenticodeSignature -LiteralPath $p',
  '  $results += [pscustomobject]@{',
  '    path = $p',
  '    status = $sig.Status.ToString()',
  '    statusMessage = $sig.StatusMessage',
  '    subject = if ($sig.SignerCertificate) { $sig.SignerCertificate.Subject } else { $null }',
  '    thumbprint = if ($sig.SignerCertificate) { $sig.SignerCertificate.Thumbprint } else { $null }',
  '    hasTimestamp = ($null -ne $sig.TimeStamperCertificate)',
  '  }',
  '}',
  '$results | ConvertTo-Json -Compress -Depth 3',
].join('\n');

/** Parses the compact JSON emitted by `INSPECT_SIGNATURES_PS` (single object or array). */
export function parseAuthenticodeJson(raw: string): AuthenticodeInfo[] {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Get-AuthenticodeSignature returned empty output.');
  const parsed = JSON.parse(trimmed) as AuthenticodeInfo | AuthenticodeInfo[];
  const list = Array.isArray(parsed) ? parsed : [parsed];
  return list.map((item) => ({
    path: String(item.path),
    status: String(item.status),
    statusMessage: item.statusMessage ? String(item.statusMessage) : undefined,
    subject: item.subject ? String(item.subject) : undefined,
    thumbprint: item.thumbprint ? String(item.thumbprint) : undefined,
    hasTimestamp: Boolean(item.hasTimestamp),
  }));
}

/**
 * Inspects Windows Authenticode signatures for `filePaths` using Windows PowerShell's native
 * `Get-AuthenticodeSignature`. Paths are passed via a temp JSON file (never interpolated into code).
 */
export function inspectAuthenticodeWindows(filePaths: readonly string[]): AuthenticodeInfo[] {
  if (filePaths.length === 0) return [];
  const normalized = filePaths.map((p) => resolve(p));
  const work = mkdtempSync(join(tmpdir(), 'relay-win-verify-'));
  const pathsFile = join(work, 'paths.json');
  try {
    writeFileSync(pathsFile, JSON.stringify(normalized), 'utf8');
    const ps = resolveWindowsPowerShell(process.env);
    const r = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', INSPECT_SIGNATURES_PS], {
      encoding: 'utf8',
      timeout: 120_000,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, RELAY_SIGN_PATHS_FILE: pathsFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (r.error) throw new Error(`${ps}: ${r.error.message}`);
    if (r.status !== 0) {
      throw new Error(`${ps} Get-AuthenticodeSignature failed (exit ${r.status ?? 'signal'}): ${(r.stderr || r.stdout || '').trim()}`);
    }
    return parseAuthenticodeJson(r.stdout ?? '');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Verifies every file in `filePaths` has a valid, timestamped Authenticode signature matching `expectedAlias`. */
export function verifySignedFiles(
  filePaths: readonly string[],
  expectedAlias: string,
  inspect: (paths: readonly string[]) => AuthenticodeInfo[] = inspectAuthenticodeWindows,
): void {
  const results = inspect(filePaths);
  const byPath = new Map(results.map((r) => [pathKey(r.path), r]));
  for (const file of filePaths) {
    const sig = byPath.get(pathKey(file));
    if (!sig) throw new Error(`No Authenticode verification result returned for ${file}.`);
    const check = matchesExpectedSigner(sig, expectedAlias);
    if (!check.ok) {
      throw new Error(`Authenticode verification failed for ${file}: ${check.reason}.`);
    }
  }
}

/**
 * Signs `files` in a single Jsign invocation using Certum SimplySign (`CERTUMCLOUD`).
 * Retries once across the next 30-second TOTP boundary if Certum rejects a single-use TOTP.
 */
export async function signFilesWithJsign(o: {
  files: readonly string[];
  config: Extract<WinSigningConfig, { configured: true }>;
  jarPath: string;
  tsaUrls?: string;
  javaBin?: string;
  sleepImpl?: (ms: number) => Promise<void>;
}): Promise<void> {
  if (o.files.length === 0) return;
  const work = mkdtempSync(join(tmpdir(), 'relay-sign-win-'));
  try {
    chmodSync(work, 0o700);
    const passFile = join(work, 'storepass.txt');
    const storepass = `${o.config.email}|${o.config.totpSeed}`;
    writeFileSync(passFile, storepass, { mode: 0o600 });

    const args = buildJsignArgs({
      jarPath: o.jarPath,
      passFile,
      alias: o.config.alias,
      card: o.config.card,
      tsaUrls: o.tsaUrls,
      files: o.files,
    });
    const secretsToMask = [storepass, o.config.totpSeed, o.config.email];
    const javaBin = o.javaBin ?? 'java';
    const sleepImpl = o.sleepImpl ?? ((ms: number) => new Promise((res) => setTimeout(res, ms)));

    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = spawnSync(javaBin, args, {
        encoding: 'utf8',
        timeout: 10 * 60_000,
        maxBuffer: 16 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (r.error) throw new Error(`java: ${r.error.message}`);
      const combined = maskSecrets([r.stderr?.trim(), r.stdout?.trim()].filter(Boolean).join('\n'), secretsToMask);
      if (r.status === 0) {
        if (combined) console.log(combined);
        return;
      }
      if (attempt === 1 && isTotpReuseError(combined)) {
        const waitMs = msUntilNextTotpWindow();
        console.log(`Certum authentication rejected (likely TOTP window reuse); waiting ${Math.ceil(waitMs / 1000)}s to retry once...`);
        await sleepImpl(waitMs);
        continue;
      }
      throw new Error(`Jsign failed (exit ${r.status ?? 'signal'})${combined ? `:\n${combined}` : ''}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (!command || rest.length === 0 || !['sign-dir', 'sign-file', 'verify-file'].includes(command)) {
    console.error(
      'Usage:\n  node scripts/sign-win.ts sign-dir <dir1> [dir2 ...]\n  node scripts/sign-win.ts sign-file <file1.exe> [file2.exe ...]\n  node scripts/sign-win.ts verify-file <file1.exe> [file2.exe ...]',
    );
    process.exit(1);
  }

  if (command === 'verify-file') {
    const alias = process.env.CERTUM_CERT_ALIAS?.trim() ?? '';
    if (!alias || !CERTUM_ALIAS_RE.test(alias)) {
      console.error('::error::CERTUM_CERT_ALIAS must be set to verify Windows signatures.');
      process.exit(1);
    }
    const files = rest.map((f) => resolve(f));
    for (const f of files) {
      if (!existsSync(f) || !statSync(f).isFile()) {
        console.error(`::error::File not found: ${f}`);
        process.exit(1);
      }
    }
    verifySignedFiles(files, alias);
    console.log(`Verified Authenticode signatures on ${files.length} file(s) for ${alias}.`);
    return;
  }

  const checked = validateWinSigningConfig(process.env, { prerelease: false });
  if (!checked.ok) {
    console.error(`::error::${checked.error}`);
    process.exit(1);
  }
  if (!checked.value.configured) {
    console.error('::error::CERTUM_CERT_ALIAS is not set: nothing to sign with.');
    process.exit(1);
  }

  let filesToSign: string[];
  const mustVerifyWithOurCert: string[] = [];
  if (command === 'sign-dir') {
    const allTargets: string[] = [];
    for (const dir of rest) {
      const resolved = resolve(dir);
      if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
        console.error(`::error::Directory not found: ${resolved}`);
        process.exit(1);
      }
      const mainExe = join(resolved, 'Harness Relay.exe');
      if (!existsSync(mainExe) || inspectPEFile(mainExe) !== 'pe') {
        console.error(`::error::Expected Harness Relay.exe inside ${resolved}.`);
        process.exit(1);
      }
      mustVerifyWithOurCert.push(mainExe);
      allTargets.push(...planWinSignTargets(resolved));
    }
    if (allTargets.length === 0) {
      console.error('::error::No PE binaries found to sign.');
      process.exit(1);
    }
    // Skip third-party PE files that already carry a valid Authenticode signature (e.g. Microsoft's
    // d3dcompiler_47.dll), but always sign Harness Relay.exe itself with our certificate.
    const existing = inspectAuthenticodeWindows(allTargets);
    const mustSignSet = new Set(mustVerifyWithOurCert.map((p) => pathKey(p)));
    const alreadyValid = new Set(
      existing.filter((s) => s.status === 'Valid' && !mustSignSet.has(pathKey(s.path))).map((s) => pathKey(s.path)),
    );
    filesToSign = allTargets.filter((f) => !alreadyValid.has(pathKey(f)));
    console.log(`Found ${allTargets.length} PE binaries (${alreadyValid.size} already validly signed, signing ${filesToSign.length}).`);
  } else {
    filesToSign = rest.map((f) => resolve(f));
    for (const f of filesToSign) {
      if (!existsSync(f) || !statSync(f).isFile()) {
        console.error(`::error::File not found: ${f}`);
        process.exit(1);
      }
      if (inspectPEFile(f) !== 'pe') {
        console.error(`::error::Not a Windows PE binary: ${f}`);
        process.exit(1);
      }
    }
    mustVerifyWithOurCert.push(...filesToSign);
  }

  if (filesToSign.length === 0) {
    if (mustVerifyWithOurCert.length > 0) verifySignedFiles(mustVerifyWithOurCert, checked.value.alias);
    console.log('All target PE binaries are already validly signed.');
    return;
  }

  const jarPath = resolve(process.env.JSIGN_JAR?.trim() || join(tmpdir(), `jsign-${JSIGN_VERSION}.jar`));
  await ensureJsignJar(jarPath);
  await signFilesWithJsign({ files: filesToSign, config: checked.value, jarPath });
  verifySignedFiles(Array.from(new Set([...filesToSign, ...mustVerifyWithOurCert])), checked.value.alias);
  console.log(`Signed and verified ${filesToSign.length} Windows PE file(s) with Certum SimplySign.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((err: unknown) => {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { inferShareMimeType, shareIntakeClaimAllowed, shareIntakeDepositAllowed, shareTokenVerifyAllowed } from '../shared/shareIntake';
import { SHARE_INTAKE_LIMITS, type ShareIntakeFile, type ShareIntakePayload, type ShareIntakeTokenView } from '../shared/types';
import { safeFileName } from './attachments';
import { nul, transaction, type Database } from './db';
import { HttpError } from './errors';
import { t } from './i18n';
import { shareIntakeRoot } from './protect';
import { DATA_DIR } from './settings';

/** Failed share-intake Bearer token tries allowed per rolling minute before returning 429. */
const FAILURES_PER_MINUTE = 10;

/** How often `last_used_at` is persisted for an active share token. */
const TOUCH_EVERY_MS = 60_000;

/** Valid intake ID format (base64url, no path separators or dots). */
const INTAKE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** Windows reserved device base names that must never be preserved verbatim. */
const WIN_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

const sha256 = (value: string) => createHash('sha256').update(value).digest();
const hex = (value: string) => sha256(value).toString('hex');

function matchesHash(secret: string, storedHex: string): boolean {
  const stored = Buffer.from(storedHex, 'hex');
  const given = sha256(secret);
  return stored.length === given.length && timingSafeEqual(stored, given);
}

interface TokenRow {
  id: string;
  token_hash: string;
  label: string;
  created_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
}

interface StagedFileMeta {
  id: string;
  name: string;
  mimeType: string;
  size: number;
}

interface IntakeRow {
  id: string;
  token_id: string | null;
  title: string | null;
  text: string | null;
  url: string | null;
  files_json: string;
  total_bytes: number;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
}

export interface RawShareFileInput {
  name?: unknown;
  mimeType?: unknown;
  data?: unknown;
}

export interface RawShareDepositInput {
  title?: unknown;
  text?: unknown;
  url?: unknown;
  files?: unknown;
}

export interface ShareDepositResult {
  id: string;
  expiresAt: number;
  fileCount: number;
}

export interface ShareTokenVerifyResult {
  ok: boolean;
  tokenId?: string;
  rateLimited?: boolean;
}

function decodeBase64File(raw: unknown): Buffer | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned) return Buffer.alloc(0);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) return undefined;
  return Buffer.from(cleaned, 'base64');
}

function safeShareDisplayName(raw: string): string {
  let clean = raw.trim().replace(/\.+$/, '');
  // iOS Shortcuts templates join `${Name}.${File Extension}`, which can duplicate an existing extension (`doc.pdf.pdf`).
  const dupExt = /^(.+\.([a-z0-9]{1,12}))\.\2$/i.exec(clean);
  if (dupExt) clean = dupExt[1]!;
  // Preserve extension before safeFileName()'s 120-char slice and keep final UTF-8 byte length <= 200 bytes.
  const dot = clean.lastIndexOf('.');
  const rawExt = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : '';
  const safeExt = rawExt ? safeFileName(`x${rawExt}`).slice(1) : '';
  let stem = safeFileName((rawExt ? clean.slice(0, dot) : clean) || 'shared-file');
  if (WIN_RESERVED_RE.test(stem)) stem = `file-${stem}`;
  const charBudget = Math.max(16, 120 - safeExt.length);
  if (stem.length > charBudget) stem = stem.slice(0, charBudget);
  const byteBudget = Math.max(16, 200 - Buffer.byteLength(safeExt, 'utf8'));
  while (stem.length > 1 && Buffer.byteLength(stem, 'utf8') > byteBudget) {
    stem = stem.slice(0, -1);
  }
  const name = `${stem}${safeExt}`;
  return WIN_RESERVED_RE.test(name) ? `file-${name}` : name;
}

function assertInsideRoot(root: string, candidate: string): string {
  const absRoot = resolve(root);
  const absCandidate = resolve(candidate);
  const rel = relative(absRoot, absCandidate);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) || absCandidate === absRoot) {
    throw new HttpError(400, t().invalidField('id'));
  }
  return absCandidate;
}

function ensureSafeDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`Invalid share intake directory: ${dir}`);
  }
}

function writeExclusiveFile(filePath: string, bytes: Buffer): void {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const fd = openSync(filePath, flags, 0o600);
  try {
    writeFileSync(fd, bytes);
  } finally {
    closeSync(fd);
  }
}

function readRegularFile(filePath: string, maxBytes: number): Buffer | undefined {
  try {
    const lst = lstatSync(filePath);
    if (lst.isSymbolicLink() || !lst.isFile() || lst.size > maxBytes) return undefined;
    const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
    const fd = openSync(filePath, flags);
    try {
      const fst = fstatSync(fd);
      if (!fst.isFile() || fst.size > maxBytes) return undefined;
      if (process.platform === 'win32' && (fst.ino !== lst.ino || fst.dev !== lst.dev)) return undefined;
      const buf = readFileSync(fd);
      return buf.length <= maxBytes ? buf : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

/**
 * Manages revocable phone share-intake tokens (SHA-256 hashes only) and single-use temporary
 * share-intake staging batches (`DATA_DIR/share-intake`, unconditionally denied to agent sandboxes).
 */
export class ShareIntakeStore {
  private failures: number[] = [];
  readonly rootDir: string;

  constructor(
    private readonly db: Database,
    options: { dataDir?: string; now?: () => number } = {},
  ) {
    this.rootDir = shareIntakeRoot(options.dataDir ?? DATA_DIR);
    this.now = options.now ?? Date.now;
  }

  private readonly now: () => number;

  /** Lists active (unrevoked) phone share-intake tokens without ever exposing secrets or hashes. */
  listTokens(): ShareIntakeTokenView[] {
    const rows = this.db
      .prepare('SELECT id, label, created_at, last_used_at FROM share_intake_tokens WHERE revoked_at IS NULL ORDER BY created_at DESC')
      .all() as Pick<TokenRow, 'id' | 'label' | 'created_at' | 'last_used_at'>[];
    return rows.map((r) => ({
      id: r.id,
      label: r.label,
      createdAt: r.created_at,
      ...(r.last_used_at !== null ? { lastUsedAt: r.last_used_at } : {}),
    }));
  }

  /** Creates a new revocable phone share-intake token. Plaintext is returned once; only its SHA-256 hash is stored. */
  createToken(label: string): { token: string; view: ShareIntakeTokenView } {
    const activeCount = Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM share_intake_tokens WHERE revoked_at IS NULL').get() as { n: number }).n,
    );
    if (activeCount >= SHARE_INTAKE_LIMITS.maxActiveTokens) {
      throw new HttpError(409, t().shareIntakeTokenLimit(SHARE_INTAKE_LIMITS.maxActiveTokens));
    }
    const cleanLabel = label.trim().slice(0, 120) || 'iPhone Shortcut';
    const id = randomBytes(12).toString('base64url');
    const token = `hrsi_${randomBytes(32).toString('base64url')}`;
    const createdAt = this.now();
    this.db
      .prepare(
        'INSERT INTO share_intake_tokens (id, token_hash, label, created_at, last_used_at, revoked_at) VALUES (?, ?, ?, ?, NULL, NULL)',
      )
      .run(id, hex(token), cleanLabel, createdAt);
    return {
      token,
      view: { id, label: cleanLabel, createdAt },
    };
  }

  /** Permanently revokes a share-intake token so it can never deposit again. */
  revokeToken(id: string): boolean {
    if (!id || !INTAKE_ID_RE.test(id)) return false;
    const res = this.db.prepare('UPDATE share_intake_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(this.now(), id);
    return res.changes > 0;
  }

  /** Whether too many invalid Bearer share tokens have been attempted in the last rolling minute. */
  tooManyAuthFailures(): boolean {
    const since = this.now() - 60_000;
    this.failures = this.failures.filter((ts) => ts > since);
    return this.failures.length >= FAILURES_PER_MINUTE;
  }

  /**
   * Authenticates a Bearer share-intake token in constant time against active (unrevoked) token hashes.
   * Mirrors `share_token_verify_allowed` in `bend/security.bend`.
   */
  verifyToken(rawToken: string | undefined): ShareTokenVerifyResult {
    const rateLimited = this.tooManyAuthFailures();
    const trimmed = typeof rawToken === 'string' ? rawToken.trim() : '';
    const hasBearerToken = trimmed.length > 0;
    if (rateLimited) {
      return { ok: false, rateLimited: true };
    }
    if (!hasBearerToken) {
      this.failures.push(this.now());
      return { ok: false };
    }
    const active = this.db.prepare('SELECT id, token_hash, last_used_at FROM share_intake_tokens WHERE revoked_at IS NULL').all() as Pick<
      TokenRow,
      'id' | 'token_hash' | 'last_used_at'
    >[];
    let matched: Pick<TokenRow, 'id' | 'token_hash' | 'last_used_at'> | undefined;
    for (const row of active) {
      if (matchesHash(trimmed, row.token_hash)) matched = row;
    }
    const allowed = shareTokenVerifyAllowed({
      hasBearerToken,
      tokenActive: Boolean(matched),
      rateLimited: false,
    });
    if (!allowed || !matched) {
      this.failures.push(this.now());
      return { ok: false };
    }
    const now = this.now();
    if (matched.last_used_at === null || now - matched.last_used_at >= TOUCH_EVERY_MS) {
      this.db.prepare('UPDATE share_intake_tokens SET last_used_at = ? WHERE id = ?').run(now, matched.id);
    }
    return { ok: true, tokenId: matched.id };
  }

  /** Deletes expired or already-consumed intake rows and cleans up their staging folders on disk. */
  prune(): void {
    const now = this.now();
    const stale = this.db.prepare('SELECT id FROM share_intakes WHERE expires_at <= ? OR consumed_at IS NOT NULL').all(now) as {
      id: string;
    }[];
    if (!stale.length) return;
    transaction(this.db, () => {
      this.db.prepare('DELETE FROM share_intakes WHERE expires_at <= ? OR consumed_at IS NOT NULL').run(now);
    });
    for (const row of stale) {
      if (!INTAKE_ID_RE.test(row.id)) continue;
      try {
        const dir = assertInsideRoot(this.rootDir, join(this.rootDir, row.id));
        if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      } catch {
        /* ignore cleanup errors */
      }
    }
  }

  /**
   * Deposits files and/or text from a paired phone shortcut into isolated temporary staging.
   * Never creates a conversation or starts an agent run.
   */
  deposit(tokenId: string, input: RawShareDepositInput): ShareDepositResult {
    this.prune();
    const now = this.now();
    const pendingCount = Number(
      (this.db.prepare('SELECT COUNT(*) AS n FROM share_intakes WHERE consumed_at IS NULL AND expires_at > ?').get(now) as { n: number }).n,
    );
    const pendingUnderCap = pendingCount < SHARE_INTAKE_LIMITS.maxPendingIntakes;
    if (!pendingUnderCap) {
      throw new HttpError(429, t().shareIntakePendingFull);
    }

    const title = typeof input.title === 'string' ? input.title.trim().slice(0, SHARE_INTAKE_LIMITS.maxTitleChars) : '';
    const text = typeof input.text === 'string' ? input.text.trim().slice(0, SHARE_INTAKE_LIMITS.maxTextChars) : '';
    const url = typeof input.url === 'string' ? input.url.trim().slice(0, SHARE_INTAKE_LIMITS.maxUrlChars) : '';

    const rawFiles =
      input.files === undefined
        ? []
        : Array.isArray(input.files)
          ? (input.files as RawShareFileInput[])
          : input.files && typeof input.files === 'object'
            ? [input.files as RawShareFileInput]
            : null;
    if (rawFiles === null) {
      throw new HttpError(400, t().invalidField('files'));
    }
    const fileCountOk = rawFiles.length <= SHARE_INTAKE_LIMITS.maxFiles;
    if (!fileCountOk) {
      throw new HttpError(400, t().shareIntakeTooManyFiles(SHARE_INTAKE_LIMITS.maxFiles));
    }

    const decodedFiles: { id: string; name: string; mimeType: string; bytes: Buffer }[] = [];
    let totalBytes = 0;
    const maxFileMb = Math.round(SHARE_INTAKE_LIMITS.maxBytes / (1024 * 1024));
    const maxTotalMb = Math.round(SHARE_INTAKE_LIMITS.maxTotalBytes / (1024 * 1024));

    for (const item of rawFiles) {
      if (!item || typeof item !== 'object') throw new HttpError(400, t().invalidField('files'));
      const name = safeShareDisplayName(typeof item.name === 'string' ? item.name : '');
      const bytes = decodeBase64File(item.data);
      if (!bytes) throw new HttpError(400, t().invalidField('files'));
      if (bytes.length > SHARE_INTAKE_LIMITS.maxBytes) {
        throw new HttpError(413, t().shareIntakeFileTooLarge(name, maxFileMb));
      }
      totalBytes += bytes.length;
      if (totalBytes > SHARE_INTAKE_LIMITS.maxTotalBytes) {
        throw new HttpError(413, t().shareIntakeTotalTooLarge(maxTotalMb));
      }
      const mimeType = inferShareMimeType(name, typeof item.mimeType === 'string' ? item.mimeType : undefined);
      decodedFiles.push({
        id: randomBytes(12).toString('base64url'),
        name,
        mimeType,
        bytes,
      });
    }

    const hasContent = decodedFiles.length > 0 || Boolean(title) || Boolean(text) || Boolean(url);
    if (!shareIntakeDepositAllowed({ hasContent, fileCountOk, sizesOk: true, pendingUnderCap })) {
      throw new HttpError(400, t().shareIntakeEmpty);
    }

    const intakeId = randomBytes(16).toString('base64url');
    const expiresAt = now + SHARE_INTAKE_LIMITS.ttlMs;
    const metas: StagedFileMeta[] = decodedFiles.map((f) => ({
      id: f.id,
      name: f.name,
      mimeType: f.mimeType,
      size: f.bytes.length,
    }));

    ensureSafeDir(this.rootDir);
    const intakeDir = assertInsideRoot(this.rootDir, join(this.rootDir, intakeId));
    try {
      if (decodedFiles.length > 0) {
        ensureSafeDir(intakeDir);
        for (const f of decodedFiles) {
          // Store only by random base64url ID on disk (zero user-controlled filename on the filesystem).
          const filePath = assertInsideRoot(intakeDir, join(intakeDir, f.id));
          writeExclusiveFile(filePath, f.bytes);
        }
      }
      this.db
        .prepare(
          'INSERT INTO share_intakes (id, token_id, title, text, url, files_json, total_bytes, created_at, expires_at, consumed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)',
        )
        .run(
          intakeId,
          nul(tokenId),
          nul(title || undefined),
          nul(text || undefined),
          nul(url || undefined),
          JSON.stringify(metas),
          totalBytes,
          now,
          expiresAt,
        );
    } catch (err) {
      if (existsSync(intakeDir)) rmSync(intakeDir, { recursive: true, force: true });
      throw err;
    }

    return { id: intakeId, expiresAt, fileCount: decodedFiles.length };
  }

  /**
   * Atomically claims and removes a temporary share intake batch. Single-use: any second claim
   * (or claim after expiry) returns `undefined`. Caller must already have verified a signed-in browser.
   */
  claim(id: string, signedIn = true): ShareIntakePayload | undefined {
    this.prune();
    if (!id || !INTAKE_ID_RE.test(id)) return undefined;
    const now = this.now();

    const claimed = transaction(this.db, () => {
      const row = this.db.prepare('SELECT * FROM share_intakes WHERE id = ?').get(id) as IntakeRow | undefined;
      const allowed = shareIntakeClaimAllowed({
        signedIn,
        exists: Boolean(row),
        expired: row ? row.expires_at <= now : true,
        consumed: row ? row.consumed_at !== null : true,
      });
      if (!allowed || !row) return undefined;
      const res = this.db
        .prepare('UPDATE share_intakes SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL AND expires_at > ?')
        .run(now, id, now);
      return res.changes === 1 ? row : undefined;
    });

    if (!claimed) return undefined;

    const intakeDir = assertInsideRoot(this.rootDir, join(this.rootDir, claimed.id));
    const files: ShareIntakeFile[] = [];
    try {
      let metas: StagedFileMeta[] = [];
      try {
        const parsed = JSON.parse(claimed.files_json) as unknown;
        if (Array.isArray(parsed)) metas = parsed as StagedFileMeta[];
      } catch {
        metas = [];
      }
      for (const meta of metas) {
        if (!meta?.id || !INTAKE_ID_RE.test(meta.id) || typeof meta.name !== 'string') continue;
        const filePath = assertInsideRoot(intakeDir, join(intakeDir, meta.id));
        const bytes = readRegularFile(filePath, SHARE_INTAKE_LIMITS.maxBytes);
        if (!bytes) continue;
        files.push({
          name: meta.name,
          mimeType: meta.mimeType || inferShareMimeType(meta.name),
          size: bytes.length,
          data: bytes.toString('base64'),
        });
      }
    } finally {
      try {
        this.db.prepare('DELETE FROM share_intakes WHERE id = ?').run(claimed.id);
      } catch {
        /* best-effort row purge; prune() also deletes consumed rows */
      }
      if (existsSync(intakeDir)) {
        try {
          rmSync(intakeDir, { recursive: true, force: true });
        } catch {
          /* ignore cleanup errors */
        }
      }
    }

    return {
      id: claimed.id,
      ...(claimed.title ? { title: claimed.title } : {}),
      ...(claimed.text ? { text: claimed.text } : {}),
      ...(claimed.url ? { url: claimed.url } : {}),
      files,
      createdAt: claimed.created_at,
      expiresAt: claimed.expires_at,
    };
  }
}

import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatMessage, Provider } from '../shared/types';
import { localMediaPath } from '../shared/media';
import { fileKey, withheldFileKeys } from './db';
import { resolveMedia } from './media';
import { ANTIGRAVITY_HOME_ENV } from './settings';
import { normalizeImageMime, RASTER_IMAGE_MIME_TYPES } from './agents/images';

/*
 * Centralized security gate, persistence, and Markdown embedding for images generated natively by
 * coding agent CLIs (Codex `imageGeneration`, ACP `image` content blocks, Claude/Pi/MCP image tool
 * results, etc.).
 *
 * Security invariants (modeled in `bend/security.bend` and cross-checked in `test/bend-verify.test.ts`):
 * - Only raster image formats (`png`, `jpeg`, `gif`, `webp`, `avif`) are accepted — never SVG, HTML,
 *   or arbitrary MIME types.
 * - Bytes are always verified against format magic bytes before writing, and the saved file's
 *   extension is derived from the sniffed format rather than from untrusted input.
 * - Per-image byte size (`maxBytes`) and per-turn count (`maxPerTurn`) are strictly capped.
 * - File-backed images (`path`, e.g. Codex's `savedPath` with `fileId`) are read ONLY when the path
 *   has no NUL byte, resolves (following symlinks) inside an explicitly allowlisted root for that
 *   turn, is not inside `.git` (case-insensitive), is not a server-withheld file (`relay.db`,
 *   `secrets.key`), and is opened as a regular file (`O_NOFOLLOW | O_NONBLOCK`, `fstatSync`, capped
 *   read) within the size cap.
 * - Files are stored under `attachmentsDir(convId)` with owner-only permissions (`0o700` dir,
 *   `0o600` file) and a random server-generated filename `generated-<16 hex>.<ext>`, served through
 *   the existing `/media` endpoint.
 */

export const GENERATED_IMAGE_LIMITS = {
  /** Maximum decoded size of one generated image (20 MiB). */
  maxBytes: 20 * 1024 * 1024,
  /** Maximum number of generated images persisted in a single turn. */
  maxPerTurn: 16,
} as const;

/** Matches a server-generated image filename in Markdown or text (for branching via `copyShownFiles`). */
export const GENERATED_IMAGE_FILE_RE = /\bgenerated-[a-f0-9]{16}\.(?:png|jpg|gif|webp|avif)\b/g;

export type RasterImageExt = 'png' | 'jpg' | 'gif' | 'webp' | 'avif';

/** A generated image already validated and saved into the conversation's attachments folder. */
export interface SavedGeneratedImage {
  /** Bare filename inside `attachmentsDir(convId)` (`generated-<16 hex>.<ext>`). */
  filename: string;
  ext: RasterImageExt;
  mimeType: string;
  sha256: string;
  alt?: string;
  /** Original path reported by the CLI (e.g. `~/.codex/generated_images/img.png`), if any. */
  sourcePath?: string;
  /** Canonical real path of `sourcePath` when it resolved inside an allowed root. */
  realSourcePath?: string;
  /** Whether this image was already placed inline in the reply during streaming. */
  embedded?: boolean;
}

/** Input to the Bend-verified generated-image admission gate (`generated_image_allowed` in `bend/security.bend`). */
export interface GeneratedImageGateInput {
  withinCountCap: boolean;
  withinSizeCap: boolean;
  validRasterMagic: boolean;
  declaredMimeAllowed: boolean;
  sourceKind: 'inline' | 'file';
  pathAllowedInRoot: boolean;
}

/**
 * Pure security gate deciding whether a generated image may be persisted and shown in the reply.
 * Mirrors `generated_image_allowed` in `bend/security.bend`.
 */
export function generatedImageAllowed(g: GeneratedImageGateInput): boolean {
  if (!g.withinCountCap || !g.withinSizeCap || !g.validRasterMagic || !g.declaredMimeAllowed) return false;
  return g.sourceKind === 'inline' ? true : g.pathAllowedInRoot;
}

/** Sniffs a raster image's format from its magic bytes; returns undefined for non-images, SVGs, or HEIC. */
export function sniffRasterImage(bytes: Buffer): { mimeType: string; ext: RasterImageExt } | undefined {
  if (bytes.length < 3) return undefined;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // GIF: GIF87a / GIF89a
  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return { mimeType: 'image/gif', ext: 'gif' };
  }
  // WebP: RIFF....WEBP
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { mimeType: 'image/webp', ext: 'webp' };
  }
  // AVIF: ISO BMFF `ftyp` box with major brand `avif`/`avis`, or `mif1`/`msf1` carrying `avif`/`avis` in compatible brands.
  if (bytes.length >= 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = bytes.subarray(8, 12).toString('ascii');
    if (brand === 'avif' || brand === 'avis') {
      return { mimeType: 'image/avif', ext: 'avif' };
    }
    if ((brand === 'mif1' || brand === 'msf1') && bytes.length >= 20) {
      const declaredSize = bytes.readUInt32BE(0);
      const boxEnd = Math.min(bytes.length, declaredSize >= 16 ? declaredSize : bytes.length);
      for (let off = 16; off + 4 <= boxEnd; off += 4) {
        const compat = bytes.subarray(off, off + 4).toString('ascii');
        if (compat === 'avif' || compat === 'avis') return { mimeType: 'image/avif', ext: 'avif' };
      }
    }
  }
  return undefined;
}

/**
 * Decodes an inline base64 payload (or `data:image/...;base64,...` URI) and validates its declared
 * MIME type, decoded byte length, and raster magic bytes without allocating unbounded copies first.
 */
export function decodeInlineGeneratedImage(
  raw: string,
  declaredMime?: string,
  maxBytes: number = GENERATED_IMAGE_LIMITS.maxBytes,
): { bytes: Buffer; mimeType: string; ext: RasterImageExt } | undefined {
  const maxB64Chars = Math.ceil((maxBytes * 4) / 3) + 64;
  // O(1) hard ceiling on raw payload length before any scanning, trimming, or regex processing.
  if (raw.length > maxB64Chars * 2 + 512) return undefined;
  let start = 0;
  while (start < raw.length && raw.charCodeAt(start) <= 32) start++;
  if (start >= raw.length) return undefined;

  let b64Start = start;
  let mimeToCheck = declaredMime;
  const head = raw.slice(start, start + 256);
  if (/^data:/i.test(head)) {
    const relComma = head.indexOf(',');
    if (relComma < 5) return undefined;
    const header = head.slice(5, relComma);
    const parts = header.split(';').map((p) => p.trim());
    if (parts.length < 2 || parts.at(-1)?.toLowerCase() !== 'base64') return undefined;
    mimeToCheck = parts[0]!;
    b64Start = start + relComma + 1;
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(head)) {
    // Reject remote URLs (`http:`, `https:`, `file:`, etc.) passed in `data`.
    return undefined;
  }

  const declaredMimeAllowed = mimeToCheck === undefined || mimeToCheck.trim() === '' ? true : normalizeImageMime(mimeToCheck) !== undefined;
  if (!declaredMimeAllowed) return undefined;

  const remaining = raw.length - b64Start;
  if (remaining <= 0) return undefined;
  // Hard ceiling on raw payload length (even with whitespace padding) before copying/stripping.
  if (remaining > maxB64Chars * 2) return undefined;
  if (remaining > maxB64Chars) {
    let nonWs = 0;
    for (let i = b64Start; i < raw.length; i++) {
      if (raw.charCodeAt(i) > 32) {
        nonWs++;
        if (nonWs > maxB64Chars) return undefined;
      }
    }
  }

  const compact = raw.slice(b64Start).replace(/\s+/g, '');
  if (!compact || compact.length > maxB64Chars) return undefined;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) return undefined;

  const bytes = Buffer.from(compact, 'base64');
  const withinSizeCap = bytes.length > 0 && bytes.length <= maxBytes;
  const sniffed = withinSizeCap ? sniffRasterImage(bytes) : undefined;
  if (
    !generatedImageAllowed({
      withinCountCap: true,
      withinSizeCap,
      validRasterMagic: Boolean(sniffed),
      declaredMimeAllowed,
      sourceKind: 'inline',
      pathAllowedInRoot: false,
    }) ||
    !sniffed
  ) {
    return undefined;
  }
  return { bytes, mimeType: sniffed.mimeType, ext: sniffed.ext };
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function inGit(real: string, root: string): boolean {
  return relative(root, real)
    .split(sep)
    .some((part) => part.toLowerCase() === '.git');
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Directories from which a turn's file-backed generated image (`path`) may be read:
 * - Always the turn's working directories (`cwd`, `addDirs`).
 * - For Codex: the account's `<CODEX_HOME>/generated_images` folder (never `<CODEX_HOME>` itself).
 * - For Antigravity: this session's own `<geminiDir>/antigravity/brain/<sessionId>` folder when
 *   `sessionId` is a safe single path segment (never another conversation's brain folder).
 */
export function allowedGeneratedImageRoots(o: {
  provider: Provider;
  cwd: string;
  addDirs?: readonly string[];
  env?: NodeJS.ProcessEnv;
  sessionId?: string;
  home?: string;
}): string[] {
  const roots: string[] = [o.cwd, ...(o.addDirs ?? [])];
  const home = o.home ?? homedir();
  if (o.provider === 'codex') {
    const codexHome = o.env?.CODEX_HOME?.trim() || join(home, '.codex');
    roots.push(join(codexHome, 'generated_images'));
  } else if (
    o.provider === 'antigravity' &&
    o.sessionId &&
    SAFE_SEGMENT_RE.test(o.sessionId) &&
    o.sessionId !== '.' &&
    o.sessionId !== '..'
  ) {
    const agyHome = o.env?.[ANTIGRAVITY_HOME_ENV]?.trim() || home;
    roots.push(join(agyHome, '.gemini', 'antigravity', 'brain', o.sessionId));
  }
  return [...new Set(roots.filter(Boolean))];
}

const RASTER_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif)$/i;

/** Expands a leading `~/` or `~\` to `home` for CLI-reported paths such as `~/.codex/generated_images/...`. */
function expandTilde(ref: string, home: string): string {
  if (ref === '~') return home;
  if (ref.startsWith('~/') || ref.startsWith('~\\')) return join(home, ref.slice(2));
  return ref;
}

/** Normalizes a CLI-reported local file reference (`file://` URI or `~/` path), refusing NUL and UNC paths. */
function normalizeLocalRef(ref: string, home: string): string | undefined {
  if (!ref || ref.includes('\0')) return undefined;
  let cleaned = ref.trim();
  if (!cleaned) return undefined;
  if (/^file:/i.test(cleaned)) {
    try {
      cleaned = fileURLToPath(cleaned);
    } catch {
      return undefined;
    }
  }
  const expanded = expandTilde(cleaned, home);
  if (!expanded || expanded.includes('\0')) return undefined;
  // Never connect to UNC shares (`\\host\share\...` or `//host/...`).
  if (/^[\\/]{2}/.test(expanded)) return undefined;
  return expanded;
}

/**
 * Safely opens and reads a regular file without following a swapped symlink or blocking on a FIFO,
 * checking `fstatSync` against `withheldFileKeys()` and capping bytes read to `maxBytes`.
 */
function readRegularCapped(real: string, maxBytes: number): Buffer | undefined {
  let fd: number | undefined;
  try {
    // On platforms without O_NOFOLLOW (Windows), check lstat before opening.
    if (!constants.O_NOFOLLOW && lstatSync(real).isSymbolicLink()) return undefined;
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(real, flags);
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || withheldFileKeys().has(fileKey(st))) return undefined;
    if (st.size <= 0n || st.size > BigInt(maxBytes)) return undefined;
    const chunks: Buffer[] = [];
    const buf = Buffer.allocUnsafe(64 * 1024);
    let total = 0;
    for (;;) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, maxBytes + 1 - total), null);
      if (n <= 0) break;
      total += n;
      if (total > maxBytes) return undefined;
      chunks.push(Buffer.from(buf.subarray(0, n)));
    }
    if (total <= 0) return undefined;
    return chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total);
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

/** Resolves a CLI-reported path inside `roots` without reading file contents (used for deduplication). */
function resolveGeneratedImagePathOnly(ref: string, roots: readonly string[], home: string = homedir()): string | undefined {
  const expanded = normalizeLocalRef(ref, home);
  if (!expanded || !RASTER_EXT_RE.test(expanded)) return undefined;
  for (const root of roots) {
    try {
      const realRoot = realpathSync(root);
      const target = resolve(realRoot, expanded);
      if (!inside(target, realRoot) && !inside(target, resolve(root))) continue;
      const real = realpathSync(target);
      if (!inside(real, realRoot) || inGit(real, realRoot) || !RASTER_EXT_RE.test(real)) continue;
      const st = statSync(real, { bigint: true });
      if (!st.isFile() || withheldFileKeys().has(fileKey(st))) continue;
      return real;
    } catch {
      /* not in this root */
    }
  }
  return undefined;
}

/**
 * Resolves a CLI-reported local file path strictly inside `roots` (symlink-checked, never `.git`,
 * never a server-withheld file, regular file opened non-blocking with `O_NOFOLLOW`, raster extension
 * & verified raster magic bytes, within `maxBytes`). Returns the decoded bytes and canonical real
 * path, or undefined if refused/missing.
 */
export function resolveGeneratedImageFile(
  ref: string,
  roots: readonly string[],
  maxBytes: number = GENERATED_IMAGE_LIMITS.maxBytes,
  home: string = homedir(),
): { bytes: Buffer; mimeType: string; ext: RasterImageExt; realPath: string } | undefined {
  const expanded = normalizeLocalRef(ref, home);
  if (!expanded || !RASTER_EXT_RE.test(expanded)) return undefined;

  for (const root of roots) {
    try {
      const realRoot = realpathSync(root);
      const target = resolve(realRoot, expanded);
      if (!inside(target, realRoot) && !inside(target, resolve(root))) continue;
      const real = realpathSync(target);
      if (!inside(real, realRoot) || inGit(real, realRoot) || !RASTER_EXT_RE.test(real)) continue;
      const bytes = readRegularCapped(real, maxBytes);
      if (!bytes) continue;
      const sniffed = sniffRasterImage(bytes);
      if (
        !generatedImageAllowed({
          withinCountCap: true,
          withinSizeCap: bytes.length > 0 && bytes.length <= maxBytes,
          validRasterMagic: Boolean(sniffed),
          declaredMimeAllowed: true,
          sourceKind: 'file',
          pathAllowedInRoot: true,
        }) ||
        !sniffed
      ) {
        continue;
      }
      return { bytes, mimeType: sniffed.mimeType, ext: sniffed.ext, realPath: real };
    } catch {
      /* not in this root */
    }
  }
  return undefined;
}

/**
 * Validates and persists one outbound generated image event into `dir` (`attachmentsDir(convId)`).
 * Returns the saved image descriptor, or undefined when rejected by the security gate or caps.
 */
export function persistGeneratedImage(
  event: { data?: string; mimeType?: string; path?: string; alt?: string },
  opts: {
    dir: string;
    allowedPathRoots: readonly string[];
    alreadySavedCount: number;
    maxBytes?: number;
    maxPerTurn?: number;
    home?: string;
  },
): SavedGeneratedImage | undefined {
  const maxBytes = opts.maxBytes ?? GENERATED_IMAGE_LIMITS.maxBytes;
  const maxPerTurn = opts.maxPerTurn ?? GENERATED_IMAGE_LIMITS.maxPerTurn;
  if (opts.alreadySavedCount >= maxPerTurn) return undefined;

  const home = opts.home ?? homedir();
  const declaredMimeAllowed =
    event.mimeType === undefined || event.mimeType.trim() === '' ? true : normalizeImageMime(event.mimeType) !== undefined;
  if (!declaredMimeAllowed) return undefined;

  let resolved: { bytes: Buffer; mimeType: string; ext: RasterImageExt; realPath?: string } | undefined;
  let sourceKind: 'inline' | 'file' = 'inline';
  let pathAllowedInRoot = false;

  if (typeof event.data === 'string' && event.data.trim()) {
    const decoded = decodeInlineGeneratedImage(event.data, event.mimeType, maxBytes);
    if (decoded) {
      resolved = decoded;
      // Still resolve `event.path` (stat/realpath only, no disk read) purely for deduplication if the agent embeds it.
      if (typeof event.path === 'string' && event.path.trim()) {
        const realPath = resolveGeneratedImagePathOnly(event.path, opts.allowedPathRoots, home);
        if (realPath) resolved.realPath = realPath;
      }
    }
  }

  if (!resolved && typeof event.path === 'string' && event.path.trim()) {
    sourceKind = 'file';
    const fromDisk = resolveGeneratedImageFile(event.path, opts.allowedPathRoots, maxBytes, home);
    if (fromDisk) {
      pathAllowedInRoot = true;
      resolved = fromDisk;
    }
  }

  if (
    !resolved ||
    !generatedImageAllowed({
      withinCountCap: opts.alreadySavedCount < maxPerTurn,
      withinSizeCap: resolved.bytes.length > 0 && resolved.bytes.length <= maxBytes,
      validRasterMagic: RASTER_IMAGE_MIME_TYPES.has(resolved.mimeType),
      declaredMimeAllowed,
      sourceKind,
      pathAllowedInRoot,
    })
  ) {
    return undefined;
  }

  const sha256 = createHash('sha256').update(resolved.bytes).digest('hex');
  const filename = `generated-${randomBytes(8).toString('hex')}.${resolved.ext}`;
  mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(opts.dir, filename), resolved.bytes, { mode: 0o600 });

  return {
    filename,
    ext: resolved.ext,
    mimeType: resolved.mimeType,
    sha256,
    ...(event.alt ? { alt: event.alt } : {}),
    ...(typeof event.path === 'string' && event.path.trim() ? { sourcePath: event.path.trim() } : {}),
    ...(resolved.realPath ? { realSourcePath: resolved.realPath } : {}),
  };
}

/** Formats a safe Markdown image embed for a persisted generated image (`generated-<16 hex>.<ext>`). */
export function formatGeneratedImageMarkdown(filename: string, alt?: string): string {
  const cleanAlt =
    (alt ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[[\]\\]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || 'Generated image';
  return `![${cleanAlt}](${filename})`;
}

/** Applies `transform` only to segments of `line` outside CommonMark backtick inline code spans. */
function mapOutsideInlineCode(line: string, transform: (plain: string) => string): string {
  if (!line.includes('`')) return transform(line);
  let out = '';
  let plainStart = 0;
  let i = 0;
  while (i < line.length) {
    if (line[i] !== '`') {
      i++;
      continue;
    }
    let ticks = 0;
    while (i + ticks < line.length && line[i + ticks] === '`') ticks++;
    // Search for a matching closing run of the exact same backtick length.
    let j = i + ticks;
    let found = -1;
    while (j < line.length) {
      if (line[j] !== '`') {
        j++;
        continue;
      }
      let closeTicks = 0;
      while (j + closeTicks < line.length && line[j + closeTicks] === '`') closeTicks++;
      if (closeTicks === ticks) {
        found = j + closeTicks;
        break;
      }
      j += closeTicks;
    }
    if (found < 0) {
      // Unclosed backtick run is literal text, not a code span.
      i += ticks;
      continue;
    }
    if (i > plainStart) out += transform(line.slice(plainStart, i));
    out += line.slice(i, found);
    i = found;
    plainStart = found;
  }
  if (plainStart < line.length) out += transform(line.slice(plainStart));
  return out;
}

/**
 * Matches Markdown images `![alt](url)` outside fenced code blocks and inline code spans, letting a
 * callback inspect or rewrite each image's target URL.
 */
function transformMarkdownImages(text: string, visit: (url: string) => string | undefined): string {
  const lines = text.split('\n');
  let fence: { char: string; size: number } | undefined;
  const out = lines.map((line) => {
    const fm = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!fence) {
      if (fm && !(fm[1]![0] === '`' && fm[2]!.includes('`'))) {
        fence = { char: fm[1]![0]!, size: fm[1]!.length };
        return line;
      }
    } else {
      if (fm && fm[1]![0] === fence.char && fm[1]!.length >= fence.size && !fm[2]!.trim()) fence = undefined;
      return line;
    }
    return mapOutsideInlineCode(line, (seg) =>
      seg.replace(/!\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(\s+"[^"]*"|\s+'[^']*')?\)/g, (full, alt: string, rawUrl: string, title = '') => {
        const unwrapped = rawUrl.startsWith('<') && rawUrl.endsWith('>') ? rawUrl.slice(1, -1) : rawUrl;
        const next = visit(unwrapped);
        if (next === undefined) return full;
        return `![${alt}](${next}${title})`;
      }),
    );
  });
  return out.join('\n');
}

function normalizeCompareKey(p: string): string {
  const slashed = p.replace(/\\/g, '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/** Normalizes a local path for comparing CLI-reported `sourcePath` against Markdown image targets. */
function canonicalComparePath(p: string, home: string, baseDir?: string): string {
  const cleaned = normalizeLocalRef(p, home) ?? expandTilde(p.trim(), home);
  const resolved = !isAbsolute(cleaned) && baseDir ? resolve(baseDir, cleaned) : resolve(cleaned);
  try {
    return normalizeCompareKey(realpathSync(resolved));
  } catch {
    return normalizeCompareKey(resolved);
  }
}

/**
 * Reconciles generated images saved during a turn with the reply's text parts:
 * 1. If a text part embeds a CLI `sourcePath` that sits outside `mediaRoots` (for example Codex's
 *    `~/.codex/generated_images/img.png`), rewrites that Markdown target in-place to the persisted
 *    `generated-<hex>.<ext>` filename so it renders cleanly without a broken image or duplicate.
 * 2. If a text part already embeds a valid local image inside `mediaRoots` that points to the same
 *    canonical file or has the same SHA-256 content, marks that generated image as already shown.
 * 3. Appends Markdown embeds for any remaining unembedded (and content-deduplicated) generated images
 *    to the reply (creating a text part when the turn produced images without text).
 *
 * Returns `true` if `msg.parts` was modified.
 */
export function finalizeGeneratedImages(
  msg: Pick<ChatMessage, 'parts'>,
  saved: readonly SavedGeneratedImage[],
  roots: readonly string[],
  home: string = homedir(),
): boolean {
  if (!saved.length) return false;

  const baseDir = roots[0];
  // Map normalized source paths (that do not resolve inside `roots`) to their saved image.
  const externalByPath = new Map<string, SavedGeneratedImage>();
  for (const img of saved) {
    if (img.realSourcePath) {
      const realKey = normalizeCompareKey(img.realSourcePath);
      if (!externalByPath.has(realKey)) externalByPath.set(realKey, img);
    }
    if (img.sourcePath) {
      const key = canonicalComparePath(img.sourcePath, home, baseDir);
      if (!externalByPath.has(key)) externalByPath.set(key, img);
    }
  }

  const shownFiles = new Set<string>();
  const shownHashes = new Set<string>();
  const hashCache = new Map<string, string | undefined>();
  const fileHash = (real: string): string | undefined => {
    if (hashCache.has(real)) return hashCache.get(real);
    const bytes = readRegularCapped(real, GENERATED_IMAGE_LIMITS.maxBytes);
    const h = bytes ? createHash('sha256').update(bytes).digest('hex') : undefined;
    hashCache.set(real, h);
    return h;
  };

  const embedded = new Set<SavedGeneratedImage>(saved.filter((img) => img.embedded));
  for (const img of embedded) shownHashes.add(img.sha256);

  let changed = false;
  for (const part of msg.parts) {
    if (part.type !== 'text') continue;
    const updated = transformMarkdownImages(part.text, (rawUrl) => {
      const local = localMediaPath(rawUrl);
      if (!local) return undefined;
      const inRoots = resolveMedia(local, [...roots]);
      if (inRoots) {
        shownFiles.add(normalizeCompareKey(inRoots));
        const h = fileHash(inRoots);
        if (h) shownHashes.add(h);
        return undefined;
      }
      // Target is outside `mediaRoots`: if it matches a persisted generated image's `sourcePath`,
      // rewrite it in-place to the persisted `generated-<hex>.<ext>` filename.
      const compare = canonicalComparePath(local, home, baseDir);
      const match = externalByPath.get(compare);
      if (match) {
        embedded.add(match);
        shownHashes.add(match.sha256);
        return match.filename;
      }
      return undefined;
    });
    if (updated !== part.text) {
      part.text = updated;
      changed = true;
    }
  }

  const toAppend: SavedGeneratedImage[] = [];
  for (const img of saved) {
    if (embedded.has(img)) continue;
    if (img.realSourcePath && shownFiles.has(normalizeCompareKey(img.realSourcePath))) continue;
    if (shownHashes.has(img.sha256)) continue;
    shownHashes.add(img.sha256);
    toAppend.push(img);
  }

  if (!toAppend.length) return changed;

  const block = toAppend.map((img) => formatGeneratedImageMarkdown(img.filename, img.alt)).join('\n\n');
  const last = msg.parts.at(-1);
  if (last?.type === 'text') {
    last.text = last.text.trimEnd() ? `${last.text.trimEnd()}\n\n${block}` : block;
  } else {
    msg.parts.push({ type: 'text', text: block });
  }
  return true;
}

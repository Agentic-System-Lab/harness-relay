import { createHash, randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatMessage, Provider } from '../shared/types';
import { localMediaPath } from '../shared/media';
import { fileKey, withheldFileKeys } from './db';
import { hiddenNatively, isGit } from './files';
import { resolveMedia } from './media';
import { ANTIGRAVITY_HOME_ENV } from './settings';
import { GENERATED_MEDIA_MIME_TYPES, mediaKindFromPath, normalizeMediaMime, type GeneratedMediaKind } from './agents/media';

/*
 * Centralized security gate, persistence, and Markdown embedding for media generated natively by
 * coding agent CLIs (images: Codex `imageGeneration`, Antigravity `generate_image`, ACP/MCP/Pi;
 * audio: MCP/ACP `audio` content blocks, TTS/music MCP tools; video: binary resources and
 * video-generation tool outputs).
 *
 * Security invariants (modeled in `bend/security.bend` and cross-checked in `test/bend-verify.test.ts`):
 * - Only allowlisted raster image (`png`, `jpg`, `gif`, `webp`, `avif`), audio (`mp3`, `m4a`, `aac`,
 *   `wav`, `ogg`, `flac`, `weba`), and video (`mp4`, `webm`, `mov`) formats are accepted — never
 *   SVG, HTML, HEIC, executables, or remote URLs.
 * - Bytes are always verified against strict format magic bytes before writing, the sniffed media
 *   kind must match any declared MIME or file extension kind, and the saved file's extension is
 *   derived from the sniffed format rather than untrusted input.
 * - Per-media byte size (`maxImageBytes`: 20 MiB; `maxAudioBytes`/`maxVideoBytes`: 50 MiB) and
 *   per-turn count (`maxPerTurn`: 16) are strictly capped.
 * - File-backed media (`path`) is read ONLY when the path has no NUL byte, is not a UNC path,
 *   resolves (following symlinks) inside an explicitly allowlisted root for that turn, is not inside
 *   `.git` (case-insensitive), is not a server-withheld file (`relay.db`, `secrets.key`), and is
 *   opened as a regular file (`O_NOFOLLOW | O_NONBLOCK`, `fstatSync`, capped read) within its cap.
 * - Files are stored under `attachmentsDir(convId)` with owner-only permissions (`0o700` dir,
 *   `0o600` file) and a random server-generated filename `generated-<16 hex>.<ext>`, served through
 *   the existing `/media` endpoint (with inline playback and HTTP byte-range support for audio/video).
 */

export const GENERATED_MEDIA_LIMITS = {
  /** Maximum decoded size of one generated raster image (20 MiB). */
  maxImageBytes: 20 * 1024 * 1024,
  /** Maximum decoded size of one generated audio file (50 MiB, matching share file limits). */
  maxAudioBytes: 50 * 1024 * 1024,
  /** Maximum decoded size of one generated video file (50 MiB, matching share file limits). */
  maxVideoBytes: 50 * 1024 * 1024,
  /** Maximum number of generated media items persisted in a single turn. */
  maxPerTurn: 16,
} as const;

export function maxBytesForMediaKind(kind?: GeneratedMediaKind): number {
  if (kind === 'image') return GENERATED_MEDIA_LIMITS.maxImageBytes;
  if (kind === 'audio') return GENERATED_MEDIA_LIMITS.maxAudioBytes;
  if (kind === 'video') return GENERATED_MEDIA_LIMITS.maxVideoBytes;
  return Math.max(GENERATED_MEDIA_LIMITS.maxImageBytes, GENERATED_MEDIA_LIMITS.maxAudioBytes, GENERATED_MEDIA_LIMITS.maxVideoBytes);
}

/** Matches a server-generated media filename in Markdown or text (for branching via `copyShownFiles`). */
export const GENERATED_MEDIA_FILE_RE = /\bgenerated-[a-f0-9]{16}\.(?:png|jpg|gif|webp|avif|mp3|m4a|aac|wav|ogg|flac|weba|mp4|webm|mov)\b/g;

/** Anchored single-filename matcher for validating server-generated media filenames before cleanup. */
export const GENERATED_MEDIA_SINGLE_RE = /^generated-[a-f0-9]{16}\.(?:png|jpg|gif|webp|avif|mp3|m4a|aac|wav|ogg|flac|weba|mp4|webm|mov)$/;

export type GeneratedMediaExt =
  'png' | 'jpg' | 'gif' | 'webp' | 'avif' | 'mp3' | 'm4a' | 'aac' | 'wav' | 'ogg' | 'flac' | 'weba' | 'mp4' | 'webm' | 'mov';

/** A generated media file already validated and saved into the conversation's attachments folder. */
export interface SavedGeneratedMedia {
  /** Bare filename inside `attachmentsDir(convId)` (`generated-<16 hex>.<ext>`). */
  filename: string;
  kind: GeneratedMediaKind;
  ext: GeneratedMediaExt;
  mimeType: string;
  sha256: string;
  alt?: string;
  /** Original path reported by the CLI (e.g. `~/.codex/generated_images/img.png`), if any. */
  sourcePath?: string;
  /** Canonical real path of `sourcePath` when it resolved inside an allowed root. */
  realSourcePath?: string;
  /** Whether this media item was already placed inline in the reply during streaming. */
  embedded?: boolean;
}

/** Input to the Bend-verified generated-media admission gate (`generated_media_allowed` in `bend/security.bend`). */
export interface GeneratedMediaGateInput {
  withinCountCap: boolean;
  withinSizeCap: boolean;
  validMediaMagic: boolean;
  declaredMimeAllowed: boolean;
  kindMatchesDeclared: boolean;
  sourceKind: 'inline' | 'file';
  pathAllowedInRoot: boolean;
}

/**
 * Pure security gate deciding whether a generated media item may be persisted and shown in the reply.
 * Mirrors `generated_media_allowed` in `bend/security.bend`.
 */
export function generatedMediaAllowed(g: GeneratedMediaGateInput): boolean {
  if (!g.withinCountCap || !g.withinSizeCap || !g.validMediaMagic || !g.declaredMimeAllowed || !g.kindMatchesDeclared) return false;
  return g.sourceKind === 'inline' ? true : g.pathAllowedInRoot;
}

const MP4_DUAL_USE_BRANDS = new Set(['isom', 'iso2', 'iso5', 'iso6', 'mp41', 'mp42', 'dash', 'msnv', 'mp71']);
const MP4_VIDEO_ONLY_BRANDS = new Set(['M4V ', 'avc1']);
const HEIF_MAJOR_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'hevm', 'hevs', 'mif1', 'msf1']);
// Exact EBML DocType element: ID `0x42 0x82`, VINT length 4 (`0x84`), ASCII `"webm"`.
const WEBM_DOCTYPE_ELEMENT = Buffer.from([0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d]);
// Allowlisted Ogg audio BOS packet codec headers (excludes Theora video, Skeleton+Theora, Dirac, VP8, and bare headers).
const OGG_AUDIO_CODECS = [
  Buffer.from('OpusHead', 'ascii'),
  Buffer.from('\x01vorbis', 'latin1'),
  Buffer.from('\x7fFLAC', 'latin1'),
  Buffer.from('Speex   ', 'ascii'),
];

/**
 * Sniffs a generated media file's format from its magic bytes; returns undefined for non-media,
 * SVG, HTML, HEIC, or unsupported containers. `hintKind` only disambiguates dual audio/video
 * containers (`ftypisom`/`mp42` M4A vs MP4, and `webm` audio vs video).
 */
export function sniffGeneratedMedia(
  bytes: Buffer,
  hintKind?: GeneratedMediaKind,
): { kind: GeneratedMediaKind; mimeType: string; ext: GeneratedMediaExt } | undefined {
  if (bytes.length < 3) return undefined;

  // --- Images ---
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
    return { kind: 'image', mimeType: 'image/png', ext: 'png' };
  }
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' };
  }
  // GIF: GIF87a / GIF89a
  if (bytes.length >= 6) {
    const head = bytes.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') return { kind: 'image', mimeType: 'image/gif', ext: 'gif' };
  }
  // RIFF containers: WebP (image) and WAV (audio)
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF') {
    const form = bytes.subarray(8, 12).toString('ascii');
    if (form === 'WEBP') return { kind: 'image', mimeType: 'image/webp', ext: 'webp' };
    if (form === 'WAVE') return { kind: 'audio', mimeType: 'audio/wav', ext: 'wav' };
  }

  // --- ISO BMFF (`ftyp` box): AVIF, M4A, MOV, MP4 ---
  if (bytes.length >= 16 && bytes.subarray(4, 8).toString('ascii') === 'ftyp') {
    const declaredSize = bytes.readUInt32BE(0);
    // A valid ISO BMFF `ftyp` box is at least 16 bytes (size + 'ftyp' + major + minor); reject malformed headers.
    if (declaredSize < 16) return undefined;
    const major = bytes.subarray(8, 12).toString('ascii');
    const boxEnd = Math.min(bytes.length, declaredSize, 256);
    const compat: string[] = [];
    for (let off = 16; off + 4 <= boxEnd; off += 4) {
      compat.push(bytes.subarray(off, off + 4).toString('ascii'));
    }

    if (major === 'avif' || major === 'avis') {
      return { kind: 'image', mimeType: 'image/avif', ext: 'avif' };
    }
    if ((major === 'mif1' || major === 'msf1') && compat.some((b) => b === 'avif' || b === 'avis')) {
      return { kind: 'image', mimeType: 'image/avif', ext: 'avif' };
    }
    // Explicitly reject HEIC/HEIF containers (never misclassify as AVIF or MP4).
    if (HEIF_MAJOR_BRANDS.has(major)) return undefined;

    if (major === 'qt  ') {
      return { kind: 'video', mimeType: 'video/quicktime', ext: 'mov' };
    }
    if (major === 'M4A ' || major === 'M4B ') {
      return { kind: 'audio', mimeType: 'audio/mp4', ext: 'm4a' };
    }
    if (MP4_VIDEO_ONLY_BRANDS.has(major)) {
      return { kind: 'video', mimeType: 'video/mp4', ext: 'mp4' };
    }
    if (MP4_DUAL_USE_BRANDS.has(major)) {
      const isM4aCompat = compat.includes('M4A ') && !compat.includes('M4V ');
      if (hintKind === 'audio' || (isM4aCompat && hintKind !== 'video')) {
        return { kind: 'audio', mimeType: 'audio/mp4', ext: 'm4a' };
      }
      return { kind: 'video', mimeType: 'video/mp4', ext: 'mp4' };
    }
    return undefined;
  }

  // --- EBML / WebM (video/webm or audio/webm) ---
  if (bytes.length >= 16 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    const probe = bytes.subarray(0, Math.min(bytes.length, 64));
    if (probe.includes(WEBM_DOCTYPE_ELEMENT)) {
      if (hintKind === 'audio') return { kind: 'audio', mimeType: 'audio/webm', ext: 'weba' };
      return { kind: 'video', mimeType: 'video/webm', ext: 'webm' };
    }
    return undefined;
  }

  // --- Audio-only formats ---
  // Ogg (allowlisted audio BOS codecs only: Opus, Vorbis, Ogg FLAC, Speex — excludes Theora & Skeleton+Theora)
  if (bytes.length >= 28 && bytes.subarray(0, 4).toString('ascii') === 'OggS' && bytes[4] === 0x00) {
    const packetOffset = 27 + bytes[26]!;
    if (bytes.length >= packetOffset + 5) {
      const packetHead = bytes.subarray(packetOffset, Math.min(bytes.length, packetOffset + 8));
      if (OGG_AUDIO_CODECS.some((sig) => packetHead.length >= sig.length && packetHead.subarray(0, sig.length).equals(sig))) {
        return { kind: 'audio', mimeType: 'audio/ogg', ext: 'ogg' };
      }
    }
    return undefined;
  }
  // FLAC: fLaC
  if (bytes.length >= 4 && bytes.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { kind: 'audio', mimeType: 'audio/flac', ext: 'flac' };
  }
  // MP3 with ID3v2 tag (strict version 2..4, revision 0, zero reserved flag bits, synchsafe size bytes)
  if (
    bytes.length >= 10 &&
    bytes[0] === 0x49 &&
    bytes[1] === 0x44 &&
    bytes[2] === 0x33 &&
    bytes[3]! >= 2 &&
    bytes[3]! <= 4 &&
    bytes[4] === 0x00 &&
    (bytes[5]! & (bytes[3] === 2 ? 0x3f : bytes[3] === 3 ? 0x1f : 0x0f)) === 0 &&
    bytes[6]! < 0x80 &&
    bytes[7]! < 0x80 &&
    bytes[8]! < 0x80 &&
    bytes[9]! < 0x80
  ) {
    return { kind: 'audio', mimeType: 'audio/mpeg', ext: 'mp3' };
  }
  // Raw MP3 frame sync (MPEG1/2/2.5 Layer III only, non-zero & non-0xF0 bitrate — excludes UTF-16LE BOM FF FE)
  if (
    bytes.length >= 4 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0 &&
    (bytes[1]! & 0x18) !== 0x08 &&
    (bytes[1]! & 0x06) === 0x02 &&
    (bytes[2]! & 0xf0) !== 0x00 &&
    (bytes[2]! & 0xf0) !== 0xf0 &&
    (bytes[2]! & 0x0c) !== 0x0c
  ) {
    return { kind: 'audio', mimeType: 'audio/mpeg', ext: 'mp3' };
  }
  // ADTS AAC frame sync (0xFFF, layer 00, valid sampling frequency index < 13)
  if (bytes.length >= 7 && bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0 && ((bytes[2]! >> 2) & 0x0f) < 13) {
    return { kind: 'audio', mimeType: 'audio/aac', ext: 'aac' };
  }

  return undefined;
}

/**
 * Decodes an inline base64 payload (or `data:<mime>;base64,...` URI) and validates its declared
 * MIME type, decoded byte length (per-kind cap), magic bytes, and kind match without allocating
 * unbounded copies first.
 */
export function decodeInlineGeneratedMedia(
  raw: string,
  opts?: { declaredMime?: string; expectedKind?: GeneratedMediaKind; maxBytes?: number },
): { bytes: Buffer; kind: GeneratedMediaKind; mimeType: string; ext: GeneratedMediaExt } | undefined {
  const initialMaxBytes = opts?.maxBytes ?? maxBytesForMediaKind(opts?.expectedKind);
  const maxB64Chars = Math.ceil((initialMaxBytes * 4) / 3) + 64;
  // O(1) hard ceiling on raw payload length before any scanning, trimming, or regex processing.
  if (raw.length > maxB64Chars * 2 + 512) return undefined;

  let start = 0;
  while (start < raw.length && raw.charCodeAt(start) <= 32) start++;
  if (start >= raw.length) return undefined;

  // Validate caller-supplied `declaredMime` first so a `data:` URI can never silently bypass an invalid declared MIME.
  const optsMimeProvided = opts?.declaredMime !== undefined && opts.declaredMime.trim() !== '';
  const parsedOptsMime = optsMimeProvided ? normalizeMediaMime(opts!.declaredMime) : undefined;
  if (optsMimeProvided && !parsedOptsMime) return undefined;

  let b64Start = start;
  let parsedDataUrlMime: { mimeType: string; kind: GeneratedMediaKind } | undefined;
  const head = raw.slice(start, start + 256);
  if (/^data:/i.test(head)) {
    const relComma = head.indexOf(',');
    if (relComma < 5) return undefined;
    const header = head.slice(5, relComma);
    const parts = header.split(';').map((p) => p.trim());
    // RFC 2397 empty MIME (`data:;base64,...`) defaults to `text/plain`, never media — require an explicit allowed media MIME.
    if (parts.length < 2 || !parts[0] || parts.at(-1)?.toLowerCase() !== 'base64') return undefined;
    parsedDataUrlMime = normalizeMediaMime(parts[0]);
    if (!parsedDataUrlMime) return undefined;
    b64Start = start + relComma + 1;
  } else if (/^[a-z][a-z0-9+.-]*:/i.test(head)) {
    // Reject remote URLs (`http:`, `https:`, `file:`, etc.) passed in `data`.
    return undefined;
  }

  if (parsedOptsMime && parsedDataUrlMime && parsedOptsMime.kind !== parsedDataUrlMime.kind) return undefined;
  const parsedMime = parsedDataUrlMime ?? parsedOptsMime;
  const declaredMimeAllowed = true;
  if (opts?.expectedKind && parsedMime && parsedMime.kind !== opts.expectedKind) return undefined;

  const expectedKind = parsedMime?.kind ?? opts?.expectedKind;
  const kindCap = opts?.maxBytes ?? maxBytesForMediaKind(expectedKind);
  const kindMaxB64 = Math.ceil((kindCap * 4) / 3) + 64;

  const remaining = raw.length - b64Start;
  if (remaining <= 0) return undefined;
  if (remaining > kindMaxB64 * 2) return undefined;
  if (remaining > kindMaxB64) {
    let nonWs = 0;
    for (let i = b64Start; i < raw.length; i++) {
      if (raw.charCodeAt(i) > 32) {
        nonWs++;
        if (nonWs > kindMaxB64) return undefined;
      }
    }
  }

  const compact = raw.slice(b64Start).replace(/\s+/g, '');
  if (!compact || compact.length > kindMaxB64) return undefined;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(compact) || compact.length % 4 === 1) return undefined;

  const bytes = Buffer.from(compact, 'base64');
  const sniffed = bytes.length > 0 && bytes.length <= kindCap ? sniffGeneratedMedia(bytes, expectedKind) : undefined;
  const effectiveCap = opts?.maxBytes ?? maxBytesForMediaKind(sniffed?.kind ?? expectedKind);
  const withinSizeCap = bytes.length > 0 && bytes.length <= effectiveCap;
  const kindMatchesDeclared = !sniffed || !expectedKind || sniffed.kind === expectedKind;

  if (
    !generatedMediaAllowed({
      withinCountCap: true,
      withinSizeCap,
      validMediaMagic: Boolean(sniffed),
      declaredMimeAllowed,
      kindMatchesDeclared,
      sourceKind: 'inline',
      pathAllowedInRoot: false,
    }) ||
    !sniffed
  ) {
    return undefined;
  }
  return { bytes, kind: sniffed.kind, mimeType: sniffed.mimeType, ext: sniffed.ext };
}

function inside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function inGit(real: string, root: string): boolean {
  return relative(root, real).split(sep).some(isGit) || hiddenNatively(root, real);
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

/**
 * Directories from which a turn's file-backed generated media (`path`) may be read:
 * - Always the turn's working directories (`cwd`, `addDirs`).
 * - For Codex: the account's `<CODEX_HOME>/generated_images` folder (never `<CODEX_HOME>` itself).
 * - For Antigravity: this session's own `<geminiDir>/antigravity/brain/<sessionId>` folder when
 *   `sessionId` is a safe single path segment (never another conversation's brain folder).
 */
export function allowedGeneratedMediaRoots(o: {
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
    const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0);
    fd = openSync(real, flags);
    const st = fstatSync(fd, { bigint: true });
    // On platforms without O_NOFOLLOW (Windows), re-check lstat after opening and confirm the same inode.
    if (!constants.O_NOFOLLOW) {
      const entry = lstatSync(real, { bigint: true });
      if (entry.isSymbolicLink() || entry.ino !== st.ino || entry.dev !== st.dev) return undefined;
    }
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
function resolveGeneratedMediaPathOnly(ref: string, roots: readonly string[], home: string = homedir()): string | undefined {
  const expanded = normalizeLocalRef(ref, home);
  if (!expanded || !mediaKindFromPath(expanded)) return undefined;
  for (const root of roots) {
    try {
      const realRoot = realpathSync(root);
      const target = resolve(realRoot, expanded);
      if (!inside(target, realRoot) && !inside(target, resolve(root))) continue;
      const real = realpathSync(target);
      if (!inside(real, realRoot) || inGit(real, realRoot) || !mediaKindFromPath(real)) continue;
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
 * Resolves a CLI-reported local media file strictly inside `roots` (symlink-checked, never `.git`,
 * never a server-withheld file, regular file opened non-blocking with `O_NOFOLLOW`, allowlisted
 * media extension & verified magic bytes matching the extension kind, within per-kind size cap).
 */
export function resolveGeneratedMediaFile(
  ref: string,
  roots: readonly string[],
  opts?: { expectedKind?: GeneratedMediaKind; maxBytes?: number; home?: string },
): { bytes: Buffer; kind: GeneratedMediaKind; mimeType: string; ext: GeneratedMediaExt; realPath: string } | undefined {
  const home = opts?.home ?? homedir();
  const expanded = normalizeLocalRef(ref, home);
  if (!expanded) return undefined;
  const extKind = mediaKindFromPath(expanded);
  if (!extKind) return undefined;
  if (opts?.expectedKind && extKind !== opts.expectedKind) return undefined;

  const maxBytes = opts?.maxBytes ?? maxBytesForMediaKind(extKind);

  for (const root of roots) {
    try {
      const realRoot = realpathSync(root);
      const target = resolve(realRoot, expanded);
      if (!inside(target, realRoot) && !inside(target, resolve(root))) continue;
      const real = realpathSync(target);
      const realExtKind = mediaKindFromPath(real);
      if (!inside(real, realRoot) || inGit(real, realRoot) || !realExtKind || realExtKind !== extKind) continue;
      const bytes = readRegularCapped(real, maxBytes);
      if (!bytes) continue;
      const sniffed = sniffGeneratedMedia(bytes, realExtKind);
      const kindMatchesDeclared = Boolean(
        sniffed && sniffed.kind === realExtKind && (!opts?.expectedKind || sniffed.kind === opts.expectedKind),
      );
      if (
        !generatedMediaAllowed({
          withinCountCap: true,
          withinSizeCap: bytes.length > 0 && bytes.length <= maxBytes,
          validMediaMagic: Boolean(sniffed),
          declaredMimeAllowed: true,
          kindMatchesDeclared,
          sourceKind: 'file',
          pathAllowedInRoot: true,
        }) ||
        !sniffed
      ) {
        continue;
      }
      return { bytes, kind: sniffed.kind, mimeType: sniffed.mimeType, ext: sniffed.ext, realPath: real };
    } catch {
      /* not in this root */
    }
  }
  return undefined;
}

/**
 * Validates and persists one outbound generated media event (image, audio, or video) into `dir`
 * (`attachmentsDir(convId)`). Returns the saved media descriptor, or undefined when rejected.
 */
export function persistGeneratedMedia(
  event: { kind?: GeneratedMediaKind; data?: string; mimeType?: string; path?: string; alt?: string },
  opts: {
    dir: string;
    allowedPathRoots: readonly string[];
    alreadySavedCount: number;
    maxBytes?: number;
    maxPerTurn?: number;
    home?: string;
  },
): SavedGeneratedMedia | undefined {
  const maxPerTurn = opts.maxPerTurn ?? GENERATED_MEDIA_LIMITS.maxPerTurn;
  if (opts.alreadySavedCount >= maxPerTurn) return undefined;

  const home = opts.home ?? homedir();
  const parsedMime = event.mimeType !== undefined && event.mimeType.trim() !== '' ? normalizeMediaMime(event.mimeType) : undefined;
  const declaredMimeAllowed = event.mimeType === undefined || event.mimeType.trim() === '' ? true : parsedMime !== undefined;
  if (!declaredMimeAllowed) return undefined;
  if (event.kind && parsedMime && parsedMime.kind !== event.kind) return undefined;

  const expectedKind = event.kind ?? parsedMime?.kind;
  let resolved: { bytes: Buffer; kind: GeneratedMediaKind; mimeType: string; ext: GeneratedMediaExt; realPath?: string } | undefined;
  let sourceKind: 'inline' | 'file' = 'inline';
  let pathAllowedInRoot = false;

  if (typeof event.data === 'string' && event.data.trim()) {
    const decoded = decodeInlineGeneratedMedia(event.data, {
      declaredMime: event.mimeType,
      expectedKind,
      ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
    });
    if (decoded) {
      resolved = decoded;
      // Still resolve `event.path` (stat/realpath only, no disk read) purely for deduplication if the agent embeds it.
      if (typeof event.path === 'string' && event.path.trim()) {
        const realPath = resolveGeneratedMediaPathOnly(event.path, opts.allowedPathRoots, home);
        if (realPath) resolved.realPath = realPath;
      }
    }
  }

  if (!resolved && typeof event.path === 'string' && event.path.trim()) {
    sourceKind = 'file';
    const fromDisk = resolveGeneratedMediaFile(event.path, opts.allowedPathRoots, {
      expectedKind,
      ...(opts.maxBytes !== undefined ? { maxBytes: opts.maxBytes } : {}),
      home,
    });
    if (fromDisk) {
      pathAllowedInRoot = true;
      resolved = fromDisk;
    }
  }

  const effectiveMaxBytes = opts.maxBytes ?? maxBytesForMediaKind(resolved?.kind ?? expectedKind);
  const kindMatchesDeclared = Boolean(resolved && (!expectedKind || resolved.kind === expectedKind));
  if (
    !resolved ||
    !generatedMediaAllowed({
      withinCountCap: opts.alreadySavedCount < maxPerTurn,
      withinSizeCap: resolved.bytes.length > 0 && resolved.bytes.length <= effectiveMaxBytes,
      validMediaMagic: GENERATED_MEDIA_MIME_TYPES.has(resolved.mimeType),
      declaredMimeAllowed,
      kindMatchesDeclared,
      sourceKind,
      pathAllowedInRoot,
    })
  ) {
    return undefined;
  }

  // Only retain `sourcePath` when it passed `normalizeLocalRef` (no UNC/NUL) AND either resolved inside an
  // allowlisted root or lies lexically inside one of `allowedPathRoots` (never an arbitrary external/UNC path).
  let safeSourcePath: string | undefined;
  if (typeof event.path === 'string' && event.path.trim()) {
    const normalized = normalizeLocalRef(event.path, home);
    if (
      normalized &&
      (resolved.realPath ||
        opts.allowedPathRoots.some((root) => {
          const absRoot = resolve(root);
          return inside(resolve(absRoot, normalized), absRoot);
        }))
    ) {
      safeSourcePath = normalized;
    }
  }

  const sha256 = createHash('sha256').update(resolved.bytes).digest('hex');
  const filename = `generated-${randomBytes(8).toString('hex')}.${resolved.ext}`;
  mkdirSync(opts.dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(opts.dir, filename), resolved.bytes, { mode: 0o600 });

  return {
    filename,
    kind: resolved.kind,
    ext: resolved.ext,
    mimeType: resolved.mimeType,
    sha256,
    ...(event.alt ? { alt: event.alt } : {}),
    ...(safeSourcePath ? { sourcePath: safeSourcePath } : {}),
    ...(resolved.realPath ? { realSourcePath: resolved.realPath } : {}),
  };
}

const DEFAULT_MEDIA_ALT: Record<GeneratedMediaKind, string> = {
  image: 'Generated image',
  audio: 'Generated audio',
  video: 'Generated video',
};

/** Formats a safe Markdown media embed (`![alt](generated-<16 hex>.<ext>)`) rendered by `LocalMedia`. */
export function formatGeneratedMediaMarkdown(filename: string, kind: GeneratedMediaKind = 'image', alt?: string): string {
  const cleanAlt =
    (alt ?? '')
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[[\]\\]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120) || DEFAULT_MEDIA_ALT[kind];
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
 * Matches Markdown media embeds `![alt](url)` (and optional links `[label](url)` for playable
 * media) outside fenced code blocks and inline code spans, letting a callback inspect or rewrite
 * each target URL.
 */
function transformMarkdownMedia(text: string, visit: (url: string, isEmbed: boolean) => string | undefined): string {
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
      seg.replace(
        /(!?)\[([^\]]*)\]\((<[^>\n]+>|[^)\s]+)(\s+"[^"]*"|\s+'[^']*')?\)/g,
        (full, bang: string, alt: string, rawUrl: string, title = '') => {
          const unwrapped = rawUrl.startsWith('<') && rawUrl.endsWith('>') ? rawUrl.slice(1, -1) : rawUrl;
          const next = visit(unwrapped, bang === '!');
          if (next === undefined) return full;
          return `${bang}[${alt}](${next}${title})`;
        },
      ),
    );
  });
  return out.join('\n');
}

function normalizeCompareKey(p: string): string {
  const slashed = p.replace(/\\/g, '/');
  return process.platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/**
 * Purely lexical path normalization for comparing CLI-reported `sourcePath` against Markdown media
 * targets. Rejects UNC/NUL paths via `normalizeLocalRef` and never calls `realpathSync` on
 * untrusted outside-root paths.
 */
function canonicalComparePath(p: string, home: string, baseDir?: string): string | undefined {
  const cleaned = normalizeLocalRef(p, home);
  if (!cleaned) return undefined;
  const resolved = !isAbsolute(cleaned) && baseDir ? resolve(baseDir, cleaned) : resolve(cleaned);
  return normalizeCompareKey(resolved);
}

/**
 * Reconciles generated media saved during a turn with the reply's text parts:
 * 1. If a text part embeds or links a CLI `sourcePath` outside `mediaRoots` (for example Codex's
 *    `~/.codex/generated_images/img.png` or Antigravity's brain artifact), rewrites that Markdown
 *    target in-place to the persisted `generated-<hex>.<ext>` filename so it renders cleanly.
 * 2. If a text part already embeds a valid local media file inside `mediaRoots` pointing to the
 *    same canonical file or SHA-256 content, marks that generated item as already shown.
 * 3. Appends Markdown embeds for any remaining unembedded (and content-deduplicated) generated media
 *    to the reply (creating a text part when the turn produced media without text).
 *
 * Returns `true` if `msg.parts` was modified.
 */
export function finalizeGeneratedMedia(
  msg: Pick<ChatMessage, 'parts'>,
  saved: readonly SavedGeneratedMedia[],
  roots: readonly string[],
  home: string = homedir(),
): boolean {
  if (!saved.length) return false;

  const baseDir = roots[0];
  const externalByPath = new Map<string, SavedGeneratedMedia>();
  for (const item of saved) {
    if (item.realSourcePath) {
      const realKey = normalizeCompareKey(item.realSourcePath);
      if (!externalByPath.has(realKey)) externalByPath.set(realKey, item);
    }
    if (item.sourcePath) {
      const key = canonicalComparePath(item.sourcePath, home, baseDir);
      if (key && !externalByPath.has(key)) externalByPath.set(key, item);
    }
  }

  const shownFiles = new Set<string>();
  const shownHashes = new Set<string>();
  const hashCache = new Map<string, string | undefined>();
  const fileHash = (real: string): string | undefined => {
    if (hashCache.has(real)) return hashCache.get(real);
    const maxBytes = maxBytesForMediaKind(mediaKindFromPath(real));
    const bytes = readRegularCapped(real, maxBytes);
    const h = bytes ? createHash('sha256').update(bytes).digest('hex') : undefined;
    hashCache.set(real, h);
    return h;
  };

  const embedded = new Set<SavedGeneratedMedia>(saved.filter((item) => item.embedded));
  for (const item of embedded) shownHashes.add(item.sha256);

  let changed = false;
  for (const part of msg.parts) {
    if (part.type !== 'text') continue;
    const updated = transformMarkdownMedia(part.text, (rawUrl, isEmbed) => {
      const local = localMediaPath(rawUrl);
      if (!local) return undefined;
      const inRoots = resolveMedia(local, [...roots]);
      if (inRoots) {
        const inRootsKind = mediaKindFromPath(inRoots);
        if (isEmbed || (inRootsKind && inRootsKind !== 'image')) {
          shownFiles.add(normalizeCompareKey(inRoots));
          const h = fileHash(inRoots);
          if (h) shownHashes.add(h);
        }
        return undefined;
      }
      // Target is outside `mediaRoots`: if it matches a persisted generated media's `sourcePath`,
      // rewrite it in-place to the persisted `generated-<hex>.<ext>` filename.
      const compare = canonicalComparePath(local, home, baseDir);
      const match = compare ? externalByPath.get(compare) : undefined;
      if (match) {
        // Only mark as already embedded when it is an inline `![...]` embed (or a playable audio/video link).
        if (isEmbed || match.kind !== 'image') {
          embedded.add(match);
          shownHashes.add(match.sha256);
        }
        return match.filename;
      }
      return undefined;
    });
    if (updated !== part.text) {
      part.text = updated;
      changed = true;
    }
  }

  const toAppend: SavedGeneratedMedia[] = [];
  for (const item of saved) {
    if (embedded.has(item)) continue;
    if (item.realSourcePath && shownFiles.has(normalizeCompareKey(item.realSourcePath))) continue;
    if (shownHashes.has(item.sha256)) continue;
    shownHashes.add(item.sha256);
    toAppend.push(item);
  }

  if (!toAppend.length) return changed;

  const block = toAppend.map((item) => formatGeneratedMediaMarkdown(item.filename, item.kind, item.alt)).join('\n\n');
  const last = msg.parts.at(-1);
  if (last?.type === 'text') {
    last.text = last.text.trimEnd() ? `${last.text.trimEnd()}\n\n${block}` : block;
  } else {
    msg.parts.push({ type: 'text', text: block });
  }
  return true;
}

/**
 * Reconciles persisted generated media against a single Markdown text reply (used for private side
 * follow-up messages): rewrites external `sourcePath` embeds/links, deduplicates already-shown
 * workspace media, and appends remaining generated media embeds.
 */
export function finalizeGeneratedMediaText(
  text: string,
  saved: readonly SavedGeneratedMedia[],
  roots: readonly string[],
  home: string = homedir(),
): string {
  if (!saved.length) return text;
  const holder: Pick<ChatMessage, 'parts'> = { parts: text ? [{ type: 'text', text }] : [] };
  finalizeGeneratedMedia(holder, saved, roots, home);
  return holder.parts
    .filter((p): p is Extract<ChatMessage['parts'][number], { type: 'text' }> => p.type === 'text')
    .map((p) => p.text)
    .join('');
}

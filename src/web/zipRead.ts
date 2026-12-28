// Pure ZIP archive reader for Office / OpenDocument / iWork previews (no dependencies, works in browsers and Node).
// Enforces strict bounds on entry count, per-entry uncompressed size, and cumulative decompressed bytes to guard
// against zip bombs and malformed archives.

export const ZIP_MAX_ENTRIES = 4_000;
export const ZIP_MAX_ENTRY_BYTES = 16 * 1024 * 1024;
export const ZIP_MAX_TOTAL_BYTES = 48 * 1024 * 1024;

const SIG_EOCD = 0x06054b50;
const SIG_CD = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;

interface ZipEntryMeta {
  name: string;
  method: number;
  flags: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

/** Normalize an archive path to forward slashes without leading `/` or `.` segments; null if it escapes root. */
export function normalizeZipPath(raw: string): string | null {
  const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!clean || clean.includes('\0')) return null;
  const out: string[] = [];
  for (const seg of clean.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.length ? out.join('/') : null;
}

/**
 * Resolve an OOXML / ODF relative target from a base archive path (e.g. `word/document.xml` + `media/image1.png`
 * -> `word/media/image1.png`, or `ppt/slides/slide1.xml` + `../media/image1.png` -> `ppt/media/image1.png`).
 */
export function resolveZipPath(baseFile: string, target: string): string | null {
  const trimmed = target.trim();
  if (!trimmed || /^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return null;
  const noFrag = trimmed.split(/[?#]/)[0] ?? '';
  if (!noFrag) return null;
  if (noFrag.startsWith('/')) return normalizeZipPath(noFrag);
  const slash = baseFile.lastIndexOf('/');
  const dir = slash >= 0 ? baseFile.slice(0, slash + 1) : '';
  return normalizeZipPath(dir + noFrag);
}

/** Read an unsigned 64-bit little-endian integer if it fits safely in JS number, otherwise return -1. */
function readSafeU64(view: DataView, offset: number): number {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  if (hi > 0x001fffff) return -1;
  return hi * 0x100000000 + lo;
}

/** Locate End of Central Directory record, searching backwards from EOF (max comment length 65,535 bytes). */
function findEocd(bytes: Uint8Array, view: DataView): number {
  if (bytes.byteLength < 22) return -1;
  const minOffset = Math.max(0, bytes.byteLength - 22 - 65535);
  for (let i = bytes.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === SIG_EOCD) {
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen === bytes.byteLength) return i;
    }
  }
  return -1;
}

/** Inflate raw DEFLATE bytes with a strict output byte cap to defeat forged-size zip bombs. */
async function inflateRawBounded(compressed: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('DecompressionStream is unavailable');
  }
  const ds = new DecompressionStream('deflate-raw');
  const writer = ds.writable.getWriter();
  const reader = ds.readable.getReader();

  // Feed input concurrently so large outputs never deadlock waiting for writer.close().
  const feed = (async () => {
    const chunk = new Uint8Array(compressed.byteLength);
    chunk.set(compressed);
    await writer.write(chunk);
    await writer.close();
  })().catch(() => {
    /* reader errors surface below */
  });

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('ZIP entry exceeds uncompressed size limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
    await feed;
  }

  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.byteLength;
  }
  return out;
}

export class ZipArchive {
  private readonly bytes: Uint8Array;
  private readonly view: DataView;
  private readonly entries = new Map<string, ZipEntryMeta>();
  private readonly lowerIndex = new Map<string, string>();
  private readonly maxTotalBytes: number;
  private totalReadBytes = 0;
  readonly encrypted: boolean;

  constructor(bytes: Uint8Array, opts: { maxTotalBytes?: number } = {}) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.maxTotalBytes = opts.maxTotalBytes ?? ZIP_MAX_TOTAL_BYTES;

    const eocd = findEocd(bytes, this.view);
    if (eocd < 0) throw new Error('Invalid ZIP archive');

    let entryCount = this.view.getUint16(eocd + 10, true);
    let cdOffset = this.view.getUint32(eocd + 16, true);

    // Handle ZIP64 EOCD when standard fields are saturated (0xFFFF / 0xFFFFFFFF).
    if (entryCount === 0xffff || cdOffset === 0xffffffff) {
      const locOffset = eocd - 20;
      if (locOffset < 0 || this.view.getUint32(locOffset, true) !== SIG_ZIP64_LOCATOR) {
        throw new Error('Invalid ZIP64 archive');
      }
      const z64 = readSafeU64(this.view, locOffset + 8);
      if (z64 < 0 || z64 + 56 > bytes.byteLength || this.view.getUint32(z64, true) !== SIG_ZIP64_EOCD) {
        throw new Error('Invalid ZIP64 directory');
      }
      entryCount = readSafeU64(this.view, z64 + 32);
      cdOffset = readSafeU64(this.view, z64 + 48);
    }

    if (entryCount < 0 || entryCount > ZIP_MAX_ENTRIES || cdOffset < 0 || cdOffset > bytes.byteLength) {
      throw new Error('ZIP directory out of bounds');
    }

    const utf8 = new TextDecoder('utf-8');
    let pos = cdOffset;
    let sawEncrypted = false;
    for (let i = 0; i < entryCount; i++) {
      if (pos + 46 > bytes.byteLength || this.view.getUint32(pos, true) !== SIG_CD) {
        throw new Error('Corrupt ZIP central directory');
      }
      const flags = this.view.getUint16(pos + 8, true);
      const method = this.view.getUint16(pos + 10, true);
      let compressedSize = this.view.getUint32(pos + 20, true);
      let uncompressedSize = this.view.getUint32(pos + 24, true);
      const nameLen = this.view.getUint16(pos + 28, true);
      const extraLen = this.view.getUint16(pos + 30, true);
      const commentLen = this.view.getUint16(pos + 32, true);
      let localHeaderOffset = this.view.getUint32(pos + 42, true);

      const nameEnd = pos + 46 + nameLen;
      const extraEnd = nameEnd + extraLen;
      const nextPos = extraEnd + commentLen;
      if (nextPos > bytes.byteLength) throw new Error('Truncated ZIP central directory');

      // Parse ZIP64 extra field (header ID 0x0001) if any size/offset is saturated.
      if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
        let ep = nameEnd;
        while (ep + 4 <= extraEnd) {
          const id = this.view.getUint16(ep, true);
          const sz = this.view.getUint16(ep + 2, true);
          ep += 4;
          if (ep + sz > extraEnd) break;
          if (id === 0x0001) {
            let p = ep;
            if (uncompressedSize === 0xffffffff && p + 8 <= ep + sz) {
              uncompressedSize = readSafeU64(this.view, p);
              p += 8;
            }
            if (compressedSize === 0xffffffff && p + 8 <= ep + sz) {
              compressedSize = readSafeU64(this.view, p);
              p += 8;
            }
            if (localHeaderOffset === 0xffffffff && p + 8 <= ep + sz) {
              localHeaderOffset = readSafeU64(this.view, p);
            }
            break;
          }
          ep += sz;
        }
      }

      const rawName = utf8.decode(bytes.subarray(pos + 46, nameEnd));
      pos = nextPos;
      if (rawName.endsWith('/')) continue;
      if ((flags & 1) !== 0) sawEncrypted = true;

      const normalized = normalizeZipPath(rawName);
      if (!normalized || compressedSize < 0 || uncompressedSize < 0 || localHeaderOffset < 0) continue;
      this.entries.set(normalized, {
        name: normalized,
        method,
        flags,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      });
      const lower = normalized.toLowerCase();
      if (!this.lowerIndex.has(lower)) this.lowerIndex.set(lower, normalized);
    }
    this.encrypted = sawEncrypted;
  }

  /** All normalized file paths in the archive. */
  list(): string[] {
    return [...this.entries.keys()];
  }

  /** Whether an entry exists (exact match, or case-insensitive fallback). */
  has(name: string): boolean {
    return this.resolveName(name) !== undefined;
  }

  private resolveName(name: string): string | undefined {
    const norm = normalizeZipPath(name);
    if (!norm) return undefined;
    if (this.entries.has(norm)) return norm;
    return this.lowerIndex.get(norm.toLowerCase());
  }

  /** Read and decompress a single entry, enforcing both per-entry and cumulative byte caps. */
  async readBytes(name: string, maxBytes = ZIP_MAX_ENTRY_BYTES): Promise<Uint8Array | null> {
    const key = this.resolveName(name);
    if (!key) return null;
    const meta = this.entries.get(key)!;
    if ((meta.flags & 1) !== 0) throw new Error('Encrypted ZIP entry');
    const budget = Math.min(maxBytes, this.maxTotalBytes - this.totalReadBytes);
    if (budget <= 0 || meta.uncompressedSize > budget) {
      throw new Error('ZIP entry exceeds size limit');
    }

    const lh = meta.localHeaderOffset;
    if (lh + 30 > this.bytes.byteLength || this.view.getUint32(lh, true) !== SIG_LOCAL) {
      throw new Error('Corrupt ZIP local header');
    }
    const localNameLen = this.view.getUint16(lh + 26, true);
    const localExtraLen = this.view.getUint16(lh + 28, true);
    const dataStart = lh + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + meta.compressedSize;
    if (dataEnd > this.bytes.byteLength) throw new Error('Truncated ZIP entry data');

    const slice = this.bytes.subarray(dataStart, dataEnd);
    let out: Uint8Array;
    if (meta.method === 0) {
      if (slice.byteLength > budget) throw new Error('ZIP entry exceeds size limit');
      out = slice.slice();
    } else if (meta.method === 8) {
      out = await inflateRawBounded(slice, budget);
    } else {
      throw new Error(`Unsupported ZIP compression method ${meta.method}`);
    }
    this.totalReadBytes += out.byteLength;
    return out;
  }

  /** Read a UTF-8 XML/text entry. */
  async readText(name: string, maxBytes = ZIP_MAX_ENTRY_BYTES): Promise<string | null> {
    const data = await this.readBytes(name, maxBytes);
    if (!data) return null;
    return new TextDecoder('utf-8').decode(data);
  }
}

export function openZip(bytes: Uint8Array, opts?: { maxTotalBytes?: number }): ZipArchive {
  return new ZipArchive(bytes, opts);
}

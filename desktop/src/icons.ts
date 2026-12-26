/**
 * The desktop app's icons, drawn at build time from the Harness Relay mark (scripts/app-icons.ts),
 * without an image library:
 * - the app icon (a white rounded square with the mark): `icon.png` (1024×1024 for macOS),
 *   `icon.ico` (Windows multi-resolution ICO with 32-bit BGRA DIB frames for 16–128 px and PNG
 *   for 256 px, per the Windows ICO specification), and `icons/<size>x<size>.png` (16–512 px for
 *   Linux freedesktop hicolor themes);
 * - the runtime window icon (`app.png` for Linux and Windows fallback, `icon.ico` outside asar on
 *   Windows);
 * - the menu-bar icon of macOS (a template image: black with transparency, which macOS tints for
 *   light and dark menu bars) and the tray icon of Windows and Linux (the mark in its colours).
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { MARK } from '../../scripts/app-icons';

export type IconStyle = 'app' | 'template' | 'tray';

export interface DesktopIcon {
  file: string;
  size: number;
  style: IconStyle;
}

/** Standard Windows ICO frame sizes: < 256 encoded as 32-bit BGRA DIB (BMP), 256 as PNG. */
export const WINDOWS_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256] as const;

/** Standard Linux freedesktop hicolor icon theme sizes bundled in the AppImage. */
export const LINUX_ICON_SIZES = [16, 24, 32, 48, 64, 128, 256, 512] as const;

/** Expected ICNS chunk types for macOS: small ARGB icons (16, 32) plus large/Retina PNGs (256, 512, 1024). */
export const REQUIRED_ICNS_TYPES = ['ic04', 'ic05', 'ic08', 'ic09', 'ic10'] as const;

/** Runtime icons packed inside `app.asar` (`icons/`). */
export const RUNTIME_ICON_FILES = ['app.png', 'trayTemplate.png', 'trayTemplate@2x.png', 'tray.png', 'tray@2x.png'] as const;

/** What the build writes: `@2x` files are picked up by Electron on high-density screens. */
export const DESKTOP_ICONS: readonly DesktopIcon[] = [
  // For electron-builder on macOS (converted to icon.icns).
  { file: 'icon.png', size: 1024, style: 'app' },
  // The chat window's icon on Linux, and fallback on Windows if resources/icon.ico is unavailable.
  { file: 'app.png', size: 256, style: 'app' },
  { file: 'trayTemplate.png', size: 16, style: 'template' },
  { file: 'trayTemplate@2x.png', size: 32, style: 'template' },
  { file: 'tray.png', size: 16, style: 'tray' },
  { file: 'tray@2x.png', size: 32, style: 'tray' },
];

type Rgba = [number, number, number, number];

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Paints `color` with `coverage` (0–1) over `dst` (straight alpha). */
function over(dst: Rgba, color: readonly [number, number, number], coverage: number): Rgba {
  if (coverage <= 0) return dst;
  const a = coverage;
  const da = dst[3] / 255;
  const outA = a + da * (1 - a);
  if (outA === 0) return [0, 0, 0, 0];
  const mix = (c: number, d: number) => (c * a + d * da * (1 - a)) / outA;
  return [mix(color[0], dst[0]), mix(color[1], dst[1]), mix(color[2], dst[2]), outA * 255];
}

/** How much of the pixel at (x, y) a rounded square covers (signed distance, one pixel of edge). */
function roundedSquare(x: number, y: number, centre: number, half: number, radius: number): number {
  const qx = Math.abs(x - centre) - (half - radius);
  const qy = Math.abs(y - centre) - (half - radius);
  const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
  return Math.min(1, Math.max(0, 0.5 - outside));
}

function markBounds() {
  const left = Math.min(...MARK.map((c) => c.cx - c.r));
  const right = Math.max(...MARK.map((c) => c.cx + c.r));
  const top = Math.min(...MARK.map((c) => c.cy - c.r));
  const bottom = Math.max(...MARK.map((c) => c.cy + c.r));
  return { width: right - left, cx: (left + right) / 2, cy: (top + bottom) / 2 };
}

/** The icon's pixels, RGBA, row by row. */
export function rasterizeIcon(icon: Pick<DesktopIcon, 'size' | 'style'>): Buffer {
  const { size, style } = icon;
  // The app icon follows macOS's grid: the square fills 824 of 1024, with rounded corners.
  const half = (size * 824) / 1024 / 2;
  const radius = (size * 185) / 1024;
  // The tray icons keep a hair of margin, as the system's own icons do.
  const markWidth = style === 'app' ? 0.5 : 0.9;
  const box = markBounds();
  const scale = (size * markWidth) / box.width;
  const circles = MARK.map((c) => ({
    cx: size / 2 + (c.cx - box.cx) * scale,
    cy: size / 2 + (c.cy - box.cy) * scale,
    r: c.r * scale,
    color: style === 'template' ? ([0, 0, 0] as const) : c.color,
  }));
  const pixels = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      let rgba: Rgba = [0, 0, 0, 0];
      if (style === 'app') rgba = over(rgba, [0xff, 0xff, 0xff], roundedSquare(px, py, size / 2, half, radius));
      for (const c of circles) {
        rgba = over(rgba, c.color, Math.min(1, Math.max(0, c.r - Math.hypot(px - c.cx, py - c.cy) + 0.5)));
      }
      const at = (y * size + x) * 4;
      for (let i = 0; i < 4; i++) pixels[at + i] = Math.round(rgba[i]!);
    }
  }
  return pixels;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

/** An 8-bit RGBA PNG. */
export function encodePngRgba(size: number, rgba: Buffer): Buffer {
  if (!Number.isInteger(size) || size < 1) throw new RangeError(`invalid PNG size: ${size}`);
  if (rgba.length !== size * size * 4) throw new RangeError(`expected ${size * size * 4} RGBA bytes for ${size}px, got ${rgba.length}`);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // colour type: RGBA
  const stride = size * 4;
  const rows = Buffer.alloc(size * (stride + 1)); // each row starts with filter type 0 (none)
  for (let y = 0; y < size; y++) rgba.copy(rows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  return Buffer.concat([PNG_MAGIC, chunk('IHDR', header), chunk('IDAT', deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

/**
 * Which encoding a Windows ICO frame uses: uncompressed 32-bit BGRA DIB (BMP) for all sizes below
 * 256×256 so every Windows shell, Start Menu, taskbar, and legacy icon extractor renders it, and
 * PNG compression for 256×256 (per Microsoft's Windows Vista–11 icon guidelines).
 */
export type IcoEncoding = 'dib' | 'png';

export function icoEncodingForSize(size: number): IcoEncoding {
  return size >= 256 ? 'png' : 'dib';
}

/**
 * Encodes a square RGBA image as a 32-bit BGRA Device-Independent Bitmap (DIB) for a Windows ICO /
 * RT_ICON entry: 40-byte BITMAPINFOHEADER (`biHeight = 2 * size`), bottom-up BGRA XOR pixels, and a
 * 4-byte-aligned 1-bit bottom-up AND transparency mask.
 */
export function encodeIcoDib(size: number, rgba: Buffer): Buffer {
  if (!Number.isInteger(size) || size < 1 || size > 256) throw new RangeError(`invalid ICO frame size: ${size}`);
  if (rgba.length !== size * size * 4) throw new RangeError(`expected ${size * size * 4} RGBA bytes for ${size}px, got ${rgba.length}`);
  const xorBytes = size * size * 4;
  const andRowBytes = Math.ceil(size / 32) * 4;
  const andBytes = andRowBytes * size;
  const out = Buffer.alloc(40 + xorBytes + andBytes);
  // BITMAPINFOHEADER (40 bytes)
  out.writeUInt32LE(40, 0); // biSize
  out.writeInt32LE(size, 4); // biWidth
  out.writeInt32LE(size * 2, 8); // biHeight (doubled for XOR + AND masks)
  out.writeUInt16LE(1, 12); // biPlanes
  out.writeUInt16LE(32, 14); // biBitCount
  out.writeUInt32LE(0, 16); // biCompression = BI_RGB
  out.writeUInt32LE(xorBytes + andBytes, 20); // biSizeImage
  // XOR bitmap: bottom-up, BGRA
  let dst = 40;
  for (let y = size - 1; y >= 0; y--) {
    for (let x = 0; x < size; x++) {
      const src = (y * size + x) * 4;
      out[dst++] = rgba[src + 2]!; // B
      out[dst++] = rgba[src + 1]!; // G
      out[dst++] = rgba[src]!; // R
      out[dst++] = rgba[src + 3]!; // A
    }
  }
  // 1-bit AND mask: bottom-up, 1 = transparent (alpha === 0), 0 = opaque/translucent
  const andStart = 40 + xorBytes;
  for (let y = size - 1; y >= 0; y--) {
    const rowOff = andStart + (size - 1 - y) * andRowBytes;
    for (let x = 0; x < size; x++) {
      const alpha = rgba[(y * size + x) * 4 + 3]!;
      if (alpha === 0) out[rowOff + (x >> 3)]! |= 0x80 >> (x & 7);
    }
  }
  return out;
}

/** Encodes a multi-resolution Windows `.ico` from RGBA frames. */
export function encodeIco(frames: readonly { size: number; rgba: Buffer }[]): Buffer {
  if (!frames.length) throw new RangeError('ICO requires at least one frame');
  const encoded = frames.map(({ size, rgba }) => {
    if (!Number.isInteger(size) || size < 1 || size > 256) throw new RangeError(`invalid ICO frame size: ${size}`);
    const data = icoEncodingForSize(size) === 'png' ? encodePngRgba(size, rgba) : encodeIcoDib(size, rgba);
    return { size, data };
  });
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (icon)
  header.writeUInt16LE(encoded.length, 4);
  let offset = 6 + encoded.length * 16;
  const dir = encoded.map(({ size, data }) => {
    const entry = Buffer.alloc(16);
    const dim = size === 256 ? 0 : size;
    entry.writeUInt8(dim, 0);
    entry.writeUInt8(dim, 1);
    entry.writeUInt8(0, 2); // colorCount
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // planes
    entry.writeUInt16LE(32, 6); // bitCount
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    return entry;
  });
  return Buffer.concat([header, ...dir, ...encoded.map((f) => f.data)]);
}

/** Draws the Harness Relay Windows `.ico` directly from the vector mark at every standard size. */
export function buildWindowsIco(sizes: readonly number[] = WINDOWS_ICO_SIZES): Buffer {
  return encodeIco(sizes.map((size) => ({ size, rgba: rasterizeIcon({ size, style: 'app' }) })));
}

// --- Runtime icon resolution ----------------------------------------------------------------

/**
 * The icon path passed to Electron's `BrowserWindow` on each platform:
 * - macOS: undefined (the `.app` bundle's `icon.icns` is used; per-window icon is not set);
 * - Windows: the native multi-resolution `icon.ico` on disk outside `app.asar` (Win32 `LoadImageW`
 *   cannot read inside an `.asar` archive), falling back to `app.png` if missing;
 * - Linux: `app.png` inside the app folder.
 */
export function windowIconPath(o: {
  platform: NodeJS.Platform;
  packaged: boolean;
  appPath: string;
  resourcesPath: string;
  exists?: (path: string) => boolean;
}): string | undefined {
  if (o.platform === 'darwin') return undefined;
  const png = join(o.appPath, 'icons', 'app.png');
  if (o.platform === 'win32') {
    const check = o.exists ?? existsSync;
    const ico = o.packaged ? join(o.resourcesPath, 'icon.ico') : join(o.appPath, '..', 'resources', 'icon.ico');
    return check(ico) ? ico : png;
  }
  return png;
}

/** The tray icon path and whether macOS should treat it as a template image. */
export function trayIconPath(o: { platform: NodeJS.Platform; appPath: string }): { path: string; template: boolean } {
  const mac = o.platform === 'darwin';
  return { path: join(o.appPath, 'icons', mac ? 'trayTemplate.png' : 'tray.png'), template: mac };
}

// --- Binary inspection (tests & check-package.ts) -------------------------------------------

export interface IcoEntryInfo {
  size: number;
  width: number;
  height: number;
  bitCount: number;
  dataSize: number;
  encoding: IcoEncoding | 'unknown';
}

function classifyIconPayload(payload: Buffer): IcoEncoding | 'unknown' {
  if (payload.length >= 8 && payload.subarray(0, 8).equals(PNG_MAGIC)) return 'png';
  if (payload.length >= 40 && payload.readUInt32LE(0) === 40) return 'dib';
  return 'unknown';
}

function validateIconPayload(
  payload: Buffer,
  width: number,
  height: number,
  label: string,
): { ok: true; encoding: IcoEncoding } | { ok: false; error: string } {
  const encoding = classifyIconPayload(payload);
  if (encoding === 'unknown') return { ok: false, error: `${label} (${width}x${height}) has unknown payload` };
  if (encoding === 'dib') {
    const dibW = payload.readInt32LE(4);
    const dibH = payload.readInt32LE(8);
    const bitCount = payload.readUInt16LE(14);
    const compression = payload.readUInt32LE(16);
    if (dibW !== width || dibH !== height * 2) {
      return { ok: false, error: `${label} DIB has mismatched dimensions (${dibW}x${dibH})` };
    }
    if (bitCount === 0) return { ok: false, error: `${label} DIB has zero bitCount` };
    if (compression === 0) {
      const xorRowBytes = Math.ceil((width * bitCount) / 32) * 4;
      const andRowBytes = Math.ceil(width / 32) * 4;
      const minBytes = 40 + (xorRowBytes + andRowBytes) * height;
      if (payload.length < minBytes) {
        return { ok: false, error: `${label} DIB payload truncated (${payload.length} < ${minBytes})` };
      }
    }
    return { ok: true, encoding: 'dib' };
  }
  const dims = pngDimensions(payload);
  if (!dims || dims.width !== width || dims.height !== height) {
    return { ok: false, error: `${label} PNG has invalid header or mismatched dimensions` };
  }
  return { ok: true, encoding: 'png' };
}

/** Parses and validates a Windows `.ico` buffer. */
export function inspectIco(buf: Buffer): { ok: boolean; entries: IcoEntryInfo[]; error?: string } {
  if (buf.length < 6) return { ok: false, entries: [], error: 'ICO header truncated' };
  if (buf.readUInt16LE(0) !== 0 || buf.readUInt16LE(2) !== 1) return { ok: false, entries: [], error: 'invalid ICO header' };
  const count = buf.readUInt16LE(4);
  if (count === 0) return { ok: false, entries: [], error: 'ICO contains no images' };
  if (buf.length < 6 + count * 16) return { ok: false, entries: [], error: 'ICO directory truncated' };
  const entries: IcoEntryInfo[] = [];
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const width = buf[off]! || 256;
    const height = buf[off + 1]! || 256;
    const bitCount = buf.readUInt16LE(off + 6);
    const dataSize = buf.readUInt32LE(off + 8);
    const dataOffset = buf.readUInt32LE(off + 12);
    if (dataSize === 0 || dataOffset + dataSize > buf.length) {
      return { ok: false, entries, error: `ICO entry ${i} out of bounds` };
    }
    const payload = buf.subarray(dataOffset, dataOffset + dataSize);
    const checked = validateIconPayload(payload, width, height, `ICO entry ${i}`);
    if (!checked.ok) return { ok: false, entries, error: checked.error };
    entries.push({ size: Math.max(width, height), width, height, bitCount, dataSize, encoding: checked.encoding });
  }
  return { ok: true, entries };
}

/** Verifies that a set of ICO/PE icon entries satisfies Windows expectations (all standard sizes, DIB < 256, PNG 256). */
export function hasValidWindowsIconSet(entries: readonly IcoEntryInfo[], requiredSizes: readonly number[] = WINDOWS_ICO_SIZES): boolean {
  return requiredSizes.every((size) => {
    const expected = icoEncodingForSize(size);
    return entries.some((e) => e.width === size && e.height === size && e.encoding === expected);
  });
}

/** Parses and validates a macOS `.icns` buffer. */
export function inspectIcns(buf: Buffer): { ok: boolean; types: string[]; error?: string } {
  if (buf.length < 8 || buf.subarray(0, 4).toString('ascii') !== 'icns') {
    return { ok: false, types: [], error: 'invalid ICNS magic' };
  }
  const declared = buf.readUInt32BE(4);
  if (declared !== buf.length) return { ok: false, types: [], error: `ICNS length mismatch (${declared} vs ${buf.length})` };
  const types: string[] = [];
  let offset = 8;
  while (offset + 8 <= buf.length) {
    const osType = buf.subarray(offset, offset + 4).toString('ascii');
    const len = buf.readUInt32BE(offset + 4);
    if (len < 8 || offset + len > buf.length) return { ok: false, types, error: `ICNS chunk ${osType} out of bounds` };
    types.push(osType);
    offset += len;
  }
  if (offset !== buf.length) return { ok: false, types, error: 'ICNS has trailing bytes' };
  return { ok: types.length > 0, types };
}

/** Reads width and height of an 8-bit PNG buffer, or undefined when invalid. */
export function pngDimensions(buf: Buffer): { width: number; height: number } | undefined {
  if (buf.length < 24 || !buf.subarray(0, 8).equals(PNG_MAGIC) || buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return undefined;
  }
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

/**
 * Parses the Win32 PE resource directory (`.rsrc`) of a Windows `.exe` without native or third-party
 * dependencies and extracts all `RT_GROUP_ICON` (type 14) + referenced `RT_ICON` (type 3) entries.
 */
export function inspectPeIcons(pe: Buffer): {
  ok: boolean;
  groups: { id: number; lang: number; entries: IcoEntryInfo[] }[];
  error?: string;
} {
  if (pe.length < 64 || pe[0] !== 0x4d || pe[1] !== 0x5a) return { ok: false, groups: [], error: 'missing MZ header' };
  const peOff = pe.readUInt32LE(0x3c);
  if (peOff + 24 > pe.length || pe.subarray(peOff, peOff + 4).toString('latin1') !== 'PE\0\0') {
    return { ok: false, groups: [], error: 'missing PE signature' };
  }
  const numSections = pe.readUInt16LE(peOff + 6);
  const optSize = pe.readUInt16LE(peOff + 20);
  const optOff = peOff + 24;
  if (optSize < 2 || optOff + optSize > pe.length) return { ok: false, groups: [], error: 'optional header truncated' };
  const magic = pe.readUInt16LE(optOff);
  if (magic !== 0x10b && magic !== 0x20b) return { ok: false, groups: [], error: `unsupported PE magic 0x${magic.toString(16)}` };
  const ddCountOff = optOff + (magic === 0x20b ? 108 : 92);
  const ddOff = optOff + (magic === 0x20b ? 112 : 96);
  if (ddOff + 24 > optOff + optSize || ddOff + 24 > pe.length || pe.readUInt32LE(ddCountOff) < 3) {
    return { ok: false, groups: [], error: 'missing resource data directory' };
  }
  const rsrcRva = pe.readUInt32LE(ddOff + 16);
  const rsrcSize = pe.readUInt32LE(ddOff + 20);
  if (!rsrcRva || !rsrcSize) return { ok: false, groups: [], error: 'empty resource data directory' };

  const sections: { va: number; vs: number; rawPtr: number; rawSize: number }[] = [];
  const secOff = optOff + optSize;
  if (secOff + numSections * 40 > pe.length) return { ok: false, groups: [], error: 'section table truncated' };
  for (let i = 0; i < numSections; i++) {
    const o = secOff + i * 40;
    sections.push({
      vs: pe.readUInt32LE(o + 8),
      va: pe.readUInt32LE(o + 12),
      rawSize: pe.readUInt32LE(o + 16),
      rawPtr: pe.readUInt32LE(o + 20),
    });
  }
  const rvaToOffset = (rva: number, size: number): { off: number; sectionEnd: number } | undefined => {
    for (const s of sections) {
      if (s.rawSize === 0 || s.rawPtr + s.rawSize > pe.length) continue;
      if (rva >= s.va && rva + size <= s.va + s.rawSize) {
        const off = s.rawPtr + (rva - s.va);
        const sectionEnd = s.rawPtr + s.rawSize;
        if (off >= s.rawPtr && off + size <= sectionEnd) return { off, sectionEnd };
      }
    }
    return undefined;
  };
  const rsrcLoc = rvaToOffset(rsrcRva, Math.min(rsrcSize, 16));
  if (!rsrcLoc) return { ok: false, groups: [], error: 'resource section unmapped' };
  const rsrcBase = rsrcLoc.off;
  const rsrcEnd = Math.min(rsrcLoc.sectionEnd, rsrcBase + rsrcSize);

  const readDir = (dirOff: number): { id: number; isDir: boolean; target: number }[] => {
    if (dirOff < rsrcBase || dirOff + 16 > rsrcEnd) return [];
    const named = pe.readUInt16LE(dirOff + 12);
    const idCount = pe.readUInt16LE(dirOff + 14);
    const total = named + idCount;
    const items: { id: number; isDir: boolean; target: number }[] = [];
    for (let i = 0; i < total; i++) {
      const eOff = dirOff + 16 + i * 8;
      if (eOff + 8 > rsrcEnd) break;
      const nameOrId = pe.readUInt32LE(eOff);
      const val = pe.readUInt32LE(eOff + 4);
      if ((nameOrId & 0x80000000) !== 0) continue; // skip string-named resources
      items.push({ id: nameOrId, isDir: (val & 0x80000000) !== 0, target: val & 0x7fffffff });
    }
    return items;
  };

  const readLeaf = (leafOff: number): Buffer | undefined => {
    if (leafOff < rsrcBase || leafOff + 16 > rsrcEnd) return undefined;
    const dataRva = pe.readUInt32LE(leafOff);
    const dataSize = pe.readUInt32LE(leafOff + 4);
    if (dataSize === 0) return undefined;
    const loc = rvaToOffset(dataRva, dataSize);
    return loc ? pe.subarray(loc.off, loc.off + dataSize) : undefined;
  };

  const rtIcons = new Map<string, Buffer>();
  const rtIconsById = new Map<number, Buffer>();
  const rawGroups: { id: number; lang: number; data: Buffer }[] = [];

  for (const typeEntry of readDir(rsrcBase)) {
    if (!typeEntry.isDir || (typeEntry.id !== 3 && typeEntry.id !== 14)) continue;
    for (const idEntry of readDir(rsrcBase + typeEntry.target)) {
      if (!idEntry.isDir) continue;
      for (const langEntry of readDir(rsrcBase + idEntry.target)) {
        if (langEntry.isDir) continue;
        const data = readLeaf(rsrcBase + langEntry.target);
        if (!data) continue;
        if (typeEntry.id === 3) {
          rtIcons.set(`${idEntry.id}:${langEntry.id}`, data);
          if (!rtIconsById.has(idEntry.id)) rtIconsById.set(idEntry.id, data);
        } else {
          rawGroups.push({ id: idEntry.id, lang: langEntry.id, data });
        }
      }
    }
  }

  if (!rawGroups.length) return { ok: false, groups: [], error: 'no RT_GROUP_ICON resource found' };
  rawGroups.sort((a, b) => a.id - b.id || a.lang - b.lang);

  const groups: { id: number; lang: number; entries: IcoEntryInfo[] }[] = [];
  for (const g of rawGroups) {
    if (g.data.length < 6 || g.data.readUInt16LE(0) !== 0 || g.data.readUInt16LE(2) !== 1) {
      return { ok: false, groups, error: `invalid RT_GROUP_ICON header for group ${g.id}` };
    }
    const count = g.data.readUInt16LE(4);
    if (count === 0 || g.data.length < 6 + count * 14) {
      return { ok: false, groups, error: `RT_GROUP_ICON ${g.id} empty or truncated` };
    }
    const entries: IcoEntryInfo[] = [];
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 14;
      const width = g.data[off]! || 256;
      const height = g.data[off + 1]! || 256;
      const bitCount = g.data.readUInt16LE(off + 6);
      const dataSize = g.data.readUInt32LE(off + 8);
      const iconId = g.data.readUInt16LE(off + 12);
      const payload = rtIcons.get(`${iconId}:${g.lang}`) ?? rtIconsById.get(iconId);
      if (!payload) return { ok: false, groups, error: `RT_ICON ${iconId} missing for group ${g.id}` };
      const checked = validateIconPayload(payload, width, height, `RT_ICON ${iconId}`);
      if (!checked.ok) return { ok: false, groups, error: checked.error };
      entries.push({
        size: Math.max(width, height),
        width,
        height,
        bitCount,
        dataSize: payload.length || dataSize,
        encoding: checked.encoding,
      });
    }
    groups.push({ id: g.id, lang: g.lang, entries });
  }
  return { ok: true, groups };
}

/**
 * Platform-level packaged icon completeness gate (mirrored by `bend/desktop_icons.bend`):
 * - macOS: runtime PNGs + valid `icon.icns` (small + large/Retina) & `CFBundleIconFile`;
 * - Windows: runtime PNGs + valid `resources/icon.ico` & PE `RT_GROUP_ICON` (DIB < 256, PNG 256);
 * - Linux: runtime PNGs + multi-size hicolor icon set (16–512) + `desktopName` for window matching.
 */
export function packagedIconsValid(o: {
  platform: 'darwin' | 'win32' | 'linux';
  hasRuntimePngs: boolean;
  hasPlatformIcon: boolean;
  hasDesktopName: boolean;
}): boolean {
  if (!o.hasRuntimePngs || !o.hasPlatformIcon) return false;
  if (o.platform === 'linux' && !o.hasDesktopName) return false;
  return true;
}

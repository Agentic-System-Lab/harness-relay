import { GATEWAY_SERVER_NAME } from '../../shared/types';
import { clip } from './types';

/*
 * Pure helpers shared by every CLI adapter for extracting outbound generated media (raster images,
 * audio, and video) from protocol payloads: ACP content blocks (`image`, `audio`, `video`,
 * `resource`), Anthropic/MCP tool results, Codex `imageGeneration` / `mcpToolCall` /
 * `dynamicToolCall`, OpenCode `file` data URLs, and explicit media-generation tool outputs.
 *
 * Keeps all adapter parsers pure (records in, AgentEvents out) while leaving file I/O, magic-byte
 * validation, size/count caps, and path containment to `src/server/generatedMedia.ts`.
 */

export type GeneratedMediaKind = 'image' | 'audio' | 'video';

/** An outbound media item extracted by an adapter, before persistence and validation. */
export interface ExtractedMedia {
  /** Media category (`image`, `audio`, or `video`). */
  kind: GeneratedMediaKind;
  /** Base64 payload or `data:<mime>;base64,...` URI. */
  data?: string;
  /** Declared MIME type (e.g. `image/png`, `audio/mpeg`, `video/mp4`), if provided. */
  mimeType?: string;
  /** Local file path where the CLI or tool saved the media, if provided. */
  path?: string;
  /** Short description or prompt for Markdown alt/title text. */
  alt?: string;
}

/** Raster image MIME types accepted from agent output (never SVG or remote URLs). */
export const RASTER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

/** Audio MIME types accepted from agent output (matching `src/shared/media.ts`). */
export const GENERATED_AUDIO_MIME_TYPES = new Set([
  'audio/mpeg',
  'audio/mp4',
  'audio/aac',
  'audio/wav',
  'audio/ogg',
  'audio/flac',
  'audio/webm',
]);

/** Video MIME types accepted from agent output (matching `src/shared/media.ts`). */
export const GENERATED_VIDEO_MIME_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime']);

/** All accepted generated media MIME types (images + audio + video). */
export const GENERATED_MEDIA_MIME_TYPES = new Set([
  ...RASTER_IMAGE_MIME_TYPES,
  ...GENERATED_AUDIO_MIME_TYPES,
  ...GENERATED_VIDEO_MIME_TYPES,
]);

const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg',
  'audio/mp3': 'audio/mpeg',
  'audio/x-mpeg': 'audio/mpeg',
  'audio/wave': 'audio/wav',
  'audio/x-wav': 'audio/wav',
  'audio/x-pn-wav': 'audio/wav',
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-aac': 'audio/aac',
  'audio/opus': 'audio/ogg',
  'audio/x-flac': 'audio/flac',
};

/** Normalizes an accepted media MIME type (stripping parameters and resolving safe aliases). */
export function normalizeMediaMime(mime: unknown): { kind: GeneratedMediaKind; mimeType: string } | undefined {
  if (typeof mime !== 'string') return undefined;
  const base = mime.split(';')[0]!.trim().toLowerCase();
  const normalized = MIME_ALIASES[base] ?? base;
  if (RASTER_IMAGE_MIME_TYPES.has(normalized)) return { kind: 'image', mimeType: normalized };
  if (GENERATED_AUDIO_MIME_TYPES.has(normalized)) return { kind: 'audio', mimeType: normalized };
  if (GENERATED_VIDEO_MIME_TYPES.has(normalized)) return { kind: 'video', mimeType: normalized };
  return undefined;
}

/** Normalizes a raster image MIME type string (`image/jpg` -> `image/jpeg`, strips parameters). */
export function normalizeImageMime(mime: unknown): string | undefined {
  const norm = normalizeMediaMime(mime);
  return norm?.kind === 'image' ? norm.mimeType : undefined;
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif)$/i;
const AUDIO_EXT_RE = /\.(?:mp3|m4a|aac|wav|ogg|oga|opus|flac|weba)$/i;
const VIDEO_EXT_RE = /\.(?:mp4|m4v|webm|mov)$/i;

/** Infers the media kind from a local file path's extension, or undefined for non-media files. */
export function mediaKindFromPath(path: string): GeneratedMediaKind | undefined {
  if (IMAGE_EXT_RE.test(path)) return 'image';
  if (AUDIO_EXT_RE.test(path)) return 'audio';
  if (VIDEO_EXT_RE.test(path)) return 'video';
  return undefined;
}

/** Parses a `data:<image|audio|video>/...;base64,...` URI (supporting RFC 2397 params) without regex backtracking. */
function parseMediaDataUrl(value: string): { kind: GeneratedMediaKind; data: string; mimeType: string } | undefined {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) <= 32) start++;
  if (value.slice(start, start + 5).toLowerCase() !== 'data:') return undefined;
  const comma = value.indexOf(',', start + 5);
  if (comma < 0 || comma - start > 256) return undefined;
  const header = value.slice(start + 5, comma);
  const parts = header.split(';').map((p) => p.trim());
  if (parts.length < 2 || parts.at(-1)?.toLowerCase() !== 'base64') return undefined;
  const norm = normalizeMediaMime(parts[0]);
  if (!norm) return undefined;
  const data = value.slice(comma + 1).trim();
  return data ? { kind: norm.kind, data, mimeType: norm.mimeType } : undefined;
}

function extractInlineTypedBlock(b: Record<string, any>, expectedKind: GeneratedMediaKind): ExtractedMedia | undefined {
  const alt = typeof b.alt === 'string' && b.alt.trim() ? clip(b.alt.trim(), 120) : undefined;
  // Anthropic / source shape: `{ type: 'image'|'audio'|'video', source: { type: 'base64', media_type, data } }`.
  if (b.source && typeof b.source === 'object' && b.source.type === 'base64' && typeof b.source.data === 'string') {
    const data = b.source.data.trim();
    const declared = b.source.media_type ?? b.source.mimeType;
    const norm = normalizeMediaMime(declared);
    if (!data) return undefined;
    if (declared !== undefined && (!norm || norm.kind !== expectedKind)) return undefined;
    return { kind: expectedKind, data, ...(norm ? { mimeType: norm.mimeType } : {}), ...(alt ? { alt } : {}) };
  }
  // ACP / MCP shape: `{ type: 'image'|'audio'|'video', data, mimeType }`.
  if (typeof b.data === 'string' && b.data.trim()) {
    const raw = b.data.trim();
    if (/^data:/i.test(raw)) {
      const parsed = parseMediaDataUrl(raw);
      return parsed && parsed.kind === expectedKind
        ? { kind: expectedKind, data: parsed.data, mimeType: parsed.mimeType, ...(alt ? { alt } : {}) }
        : undefined;
    }
    // Never follow remote URLs in data fields.
    if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return undefined;
    const declared = b.mimeType ?? b.mime_type ?? b.media_type;
    const norm = normalizeMediaMime(declared);
    if (declared !== undefined && (!norm || norm.kind !== expectedKind)) return undefined;
    return { kind: expectedKind, data: raw, ...(norm ? { mimeType: norm.mimeType } : {}), ...(alt ? { alt } : {}) };
  }
  return undefined;
}

/** Extracts an inline raster image, audio, or video from a single ACP/MCP/Anthropic/file content block, or undefined. */
export function extractBlockMedia(block: unknown, depth = 0): ExtractedMedia | undefined {
  if (!block || typeof block !== 'object' || depth > 3) return undefined;
  const b = block as Record<string, any>;

  // ACP ToolCallContent wrapper: `{ type: 'content', content: <ContentBlock> }`.
  if (b.type === 'content' && b.content && typeof b.content === 'object') {
    return extractBlockMedia(b.content, depth + 1);
  }

  // Standard ACP / MCP / Anthropic image, audio, and video blocks.
  if (b.type === 'image' || b.type === 'audio' || b.type === 'video') {
    return extractInlineTypedBlock(b, b.type);
  }

  // Codex dynamicToolCall / OpenAI inputImage item: `{ type: 'inputImage', imageUrl: 'data:image/...;base64,...' }`.
  if (b.type === 'inputImage' || b.type === 'input_image') {
    const url = typeof b.imageUrl === 'string' ? b.imageUrl : typeof b.image_url === 'string' ? b.image_url : undefined;
    if (!url) return undefined;
    const parsed = parseMediaDataUrl(url);
    return parsed && parsed.kind === 'image' ? { kind: 'image', data: parsed.data, mimeType: parsed.mimeType } : undefined;
  }

  // ACP / MCP embedded binary resource: `{ type: 'resource', resource: { blob, mimeType, uri? } }`.
  if (b.type === 'resource' && b.resource && typeof b.resource === 'object') {
    const res = b.resource as Record<string, unknown>;
    if (typeof res.blob === 'string' && res.blob.trim()) {
      const norm = normalizeMediaMime(res.mimeType ?? res.mime_type);
      if (!norm) return undefined;
      let alt: string | undefined;
      if (typeof res.uri === 'string' && res.uri.trim()) {
        const clean = res.uri.trim().split(/[?#]/)[0] ?? '';
        const base = clean.split(/[\\/]/).filter(Boolean).pop();
        if (base) alt = clip(base, 120);
      }
      return { kind: norm.kind, data: res.blob.trim(), mimeType: norm.mimeType, ...(alt ? { alt } : {}) };
    }
    return undefined;
  }

  // OpenCode / AI SDK file part: `{ type: 'file', url: 'data:<media>/...;base64,...', filename? }`.
  if (b.type === 'file' && typeof b.url === 'string') {
    const parsed = parseMediaDataUrl(b.url);
    if (!parsed) return undefined;
    const alt = typeof b.filename === 'string' && b.filename.trim() ? clip(b.filename.trim(), 120) : undefined;
    return { kind: parsed.kind, data: parsed.data, mimeType: parsed.mimeType, ...(alt ? { alt } : {}) };
  }

  return undefined;
}

/**
 * Extracts all inline generated media (images, audio, video) from a content block or array of
 * content blocks (ACP `agent_message_chunk.content`, ACP `tool_call_update.content`, MCP
 * `result.content`, Anthropic `tool_result.content`, Pi `result.content`, etc.). Deduplicates
 * identical inline payloads within the same block list.
 */
export function extractContentMedia(content: unknown): ExtractedMedia[] {
  const list = Array.isArray(content) ? content : content && typeof content === 'object' ? [content] : [];
  const out: ExtractedMedia[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const media = extractBlockMedia(item);
    if (!media) continue;
    const key = `${media.kind}\0${media.mimeType ?? ''}\0${media.data ?? ''}\0${media.path ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(media);
  }
  return out;
}

/** Strips MCP/namespace prefixes (`mcp__server__tool`, `server:tool`, `server/tool`, `server.tool`) from a single token. */
function stripTokenPrefix(token: string): string {
  const cleaned = token.replace(/:+$/g, '');
  const mcp = /^mcp__[^_\s]+(?:_[^_\s]+)*__(.+)$/i.exec(cleaned);
  if (mcp) return mcp[1]!;
  const sep = Math.max(cleaned.lastIndexOf(':'), cleaned.lastIndexOf('/'), cleaned.lastIndexOf('.'));
  return sep >= 0 ? cleaned.slice(sep + 1) : cleaned;
}

/**
 * Extracts candidate bare tool identifiers from a tool name or ACP title, handling:
 * - plain or path-bearing titles (`"Read src/logo.png"`, `"Read: src/clip.mp4"`, `"browser_screenshot http://..."`),
 * - spaced extension/server prefixes (`"developer: read_image"`, `"imagen: generate_image"`, `"tts: generate_audio"`),
 * - and compact prefixes (`"mcp__fs__read_file"`, `"relay:browser_screenshot"`, `"default_api:generate_image"`).
 */
function toolNameCandidates(name: string): string[] {
  const trimmed = name.trim();
  if (!trimmed) return [];
  const out: string[] = [];
  const first = trimmed.split(/\s+/)[0] ?? '';
  const fromFirst = stripTokenPrefix(first);
  if (fromFirst) out.push(fromFirst);
  const spaced = /^[A-Za-z0-9_.-]+:\s+(\S+)/.exec(trimmed);
  if (spaced) {
    const second = spaced[1]!;
    // Ignore path/URL arguments after `"Tool: <path>"` so a filename never shadows the tool name.
    if (!second.includes('/') && !second.includes('\\') && !second.includes('://')) {
      const fromSecond = stripTokenPrefix(second);
      if (fromSecond && !out.includes(fromSecond)) out.push(fromSecond);
    }
  }
  return out;
}

const READ_MEDIA_TOOL_RE =
  /^(?:read|view|open|load|inspect|cat|show|get)(?:[_-]?(?:files?|images?|audios?|videos?|medias?|attachments?|screenshots?|pictures?|sounds?|clips?))?$/i;

/**
 * Whether a tool call is a file-reading or inspection tool whose returned media blocks should NOT
 * be auto-embedded into the final chat reply (e.g. Claude's `Read`, Cline's `read_files`, Goose's
 * `developer: read_image`, Codex's `view_image`, or Antigravity's `view_file`).
 */
export function isReadOnlyMediaTool(name?: string, kind?: string): boolean {
  if (typeof kind === 'string' && kind.toLowerCase() === 'read') return true;
  if (!name) return false;
  return toolNameCandidates(name).some((c) => READ_MEDIA_TOOL_RE.test(c));
}

const GATEWAY_PREFIXES = [
  `${GATEWAY_SERVER_NAME}:`,
  `${GATEWAY_SERVER_NAME}_`,
  `${GATEWAY_SERVER_NAME}/`,
  `${GATEWAY_SERVER_NAME}.`,
  `${GATEWAY_SERVER_NAME}-`,
  `mcp__${GATEWAY_SERVER_NAME}__`,
  `mcp_${GATEWAY_SERVER_NAME}_`,
];
const GATEWAY_MEDIA_TOOLS = new Set([
  'browser_open',
  'browser_snapshot',
  'browser_click',
  'browser_type',
  'browser_hand_over',
  'browser_screenshot',
  'computer_screenshot',
  'computer_click',
  'computer_type',
  'computer_key',
  'computer_scroll',
  'computer_drag',
  'computer_open',
  'computer_shell',
  'computer_upload',
  'computer_download',
  'computer_hand_over',
  'preview_observe',
  'preview_verify',
  'meeting_transcript',
]);

/**
 * Whether a tool call belongs to Harness Relay's own gateway (such as `browser_screenshot` or
 * `computer_screenshot`), which already manages its own files and lets the agent choose whether to
 * embed them in its reply.
 */
export function isGatewayToolName(name?: string): boolean {
  if (!name) return false;
  const lower = name.trim().toLowerCase();
  if (GATEWAY_PREFIXES.some((p) => lower.startsWith(p))) return true;
  return toolNameCandidates(lower).some((c) => GATEWAY_MEDIA_TOOLS.has(c));
}

const MEDIA_GEN_TOOL_RE =
  /^(?:(?:generate|create|make|draw|render|edit|paint|produce|synthesize|compose)[_-]?(?:images?|audio|speech|voice|music|sounds?|sfx|videos?|clips?|animations?)|image[_-]?gen(?:eration)?|img[_-]?gen|video[_-]?gen(?:eration)?|audio[_-]?gen(?:eration)?|text[_-]?to[_-]?(?:speech|audio|video|image)|image[_-]?to[_-]?video|animate[_-]?image|tts|voice[_-]?clone|clone[_-]?voice|sound[_-]?effect)$/i;

/**
 * Whether a tool's name explicitly identifies an image-, audio-, or video-generation tool (used when
 * inspecting `rawOutput` for a saved media path if no inline media block was sent).
 */
export function isMediaGenerationToolName(name?: string): boolean {
  if (!name) return false;
  return toolNameCandidates(name).some((c) => MEDIA_GEN_TOOL_RE.test(c));
}

/** Whether media blocks returned by this tool call should be emitted as outbound reply media. */
export function shouldEmitToolMedia(name?: string, kind?: string): boolean {
  return !isReadOnlyMediaTool(name, kind) && !isGatewayToolName(name);
}

const PATH_KEYS = [
  'savedPath',
  'saved_path',
  'imagePath',
  'image_path',
  'audioPath',
  'audio_path',
  'videoPath',
  'video_path',
  'mediaPath',
  'media_path',
  'artifactPath',
  'artifact_path',
  'outputPath',
  'output_path',
  'filePath',
  'file_path',
  'path',
];

/** Extracts a local media file path (and its kind) from an explicit media-generation tool's `rawOutput`, if any. */
export function extractMediaPathFromRawOutput(rawOutput: unknown): { kind: GeneratedMediaKind; path: string } | undefined {
  const visit = (v: unknown, depth: number): { kind: GeneratedMediaKind; path: string } | undefined => {
    if (!v || depth > 2) return undefined;
    if (typeof v === 'string') {
      const s = v.trim();
      if (s.startsWith('{') && s.endsWith('}')) {
        try {
          return visit(JSON.parse(s), depth + 1);
        } catch {
          return undefined;
        }
      }
      return undefined;
    }
    if (Array.isArray(v)) {
      for (const item of v.slice(0, 8)) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const text =
          typeof rec.text === 'string'
            ? rec.text
            : rec.type === 'content' && rec.content && typeof (rec.content as Record<string, unknown>).text === 'string'
              ? ((rec.content as Record<string, unknown>).text as string)
              : undefined;
        if (text) {
          const found = visit(text, depth + 1);
          if (found) return found;
        }
      }
      return undefined;
    }
    if (typeof v !== 'object') return undefined;
    const obj = v as Record<string, unknown>;
    for (const key of PATH_KEYS) {
      const candidate = obj[key];
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed && !/^https?:\/\//i.test(trimmed)) {
          const kind = mediaKindFromPath(trimmed);
          if (kind) return { kind, path: trimmed };
        }
      }
    }
    for (const nested of ['output', 'result', 'data', 'artifact', 'observation']) {
      const found = visit(obj[nested], depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return visit(rawOutput, 0);
}

/**
 * Extracts outbound media (images, audio, video) from a completed tool call, skipping read/inspection
 * and Harness Relay gateway tools. Checks inline content blocks first (`content` and
 * `rawOutput.content`), and falls back to a saved file path in `rawOutput` only for explicit
 * media-generation tools.
 */
export function extractToolMedia(o: {
  name?: string;
  kind?: string;
  content?: unknown;
  rawOutput?: unknown;
  alt?: string;
}): ExtractedMedia[] {
  if (!shouldEmitToolMedia(o.name, o.kind)) return [];
  const fromContent = extractContentMedia(o.content);
  const rawContent =
    o.rawOutput && typeof o.rawOutput === 'object' && !Array.isArray(o.rawOutput)
      ? (o.rawOutput as Record<string, unknown>).content
      : undefined;
  const fromRaw = Array.isArray(rawContent) ? extractContentMedia(rawContent) : [];
  const combined: ExtractedMedia[] = [];
  const seen = new Set<string>();
  for (const media of [...fromContent, ...fromRaw]) {
    const key = `${media.kind}\0${media.mimeType ?? ''}\0${media.data ?? ''}\0${media.path ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(o.alt && !media.alt ? { ...media, alt: clip(o.alt, 120) } : media);
  }
  if (combined.length) return combined;
  if (isMediaGenerationToolName(o.name)) {
    const found = extractMediaPathFromRawOutput(o.rawOutput) ?? extractMediaPathFromRawOutput(o.content);
    if (found) return [{ kind: found.kind, path: found.path, ...(o.alt ? { alt: clip(o.alt, 120) } : {}) }];
  }
  return [];
}

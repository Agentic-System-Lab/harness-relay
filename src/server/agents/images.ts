import { GATEWAY_SERVER_NAME } from '../../shared/types';
import { clip } from './types';

/*
 * Pure helpers shared by every CLI adapter for extracting outbound generated images from protocol
 * payloads (ACP content blocks, Anthropic/MCP tool results, OpenCode file parts, and explicit
 * image-generation tool outputs). Keeps all adapter parsers pure (records in, AgentEvents out) while
 * leaving file I/O, magic-byte validation and path containment to `src/server/generatedImages.ts`.
 */

/** An outbound image extracted by an adapter, before persistence and validation. */
export interface ExtractedImage {
  /** Base64 payload or `data:image/...;base64,...` URI. */
  data?: string;
  /** Declared MIME type (e.g. `image/png`), if the protocol provided one. */
  mimeType?: string;
  /** Local file path where the CLI saved the image, if provided. */
  path?: string;
  /** Short description or prompt for Markdown alt text. */
  alt?: string;
}

/** Raster image MIME types accepted from agent output (never SVG or remote URLs). */
export const RASTER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif']);

/** Normalizes a MIME type string (`image/jpg` -> `image/jpeg`, strips parameters). */
export function normalizeImageMime(mime: unknown): string | undefined {
  if (typeof mime !== 'string') return undefined;
  const base = mime.split(';')[0]!.trim().toLowerCase();
  const normalized = base === 'image/jpg' ? 'image/jpeg' : base;
  return RASTER_IMAGE_MIME_TYPES.has(normalized) ? normalized : undefined;
}

const RASTER_EXT_RE = /\.(?:png|jpe?g|gif|webp|avif)$/i;

/** Whether a string looks like a `data:image/...;base64,...` URI for a supported raster image. */
function parseRasterDataUrl(value: string): { data: string; mimeType: string } | undefined {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) <= 32) start++;
  if (value.slice(start, start + 5).toLowerCase() !== 'data:') return undefined;
  const comma = value.indexOf(',', start + 5);
  if (comma < 0 || comma - start > 256) return undefined;
  const header = value.slice(start + 5, comma);
  const parts = header.split(';').map((p) => p.trim());
  if (parts.length < 2 || parts.at(-1)?.toLowerCase() !== 'base64') return undefined;
  const mimeType = normalizeImageMime(parts[0]);
  if (!mimeType) return undefined;
  const data = value.slice(comma + 1).trim();
  return data ? { data, mimeType } : undefined;
}

/** Extracts an inline raster image from a single ACP/MCP/Anthropic/file content block, or undefined. */
export function extractBlockImage(block: unknown): ExtractedImage | undefined {
  if (!block || typeof block !== 'object') return undefined;
  const b = block as Record<string, any>;

  // ACP ToolCallContent wrapper: `{ type: 'content', content: <ContentBlock> }`.
  if (b.type === 'content' && b.content && typeof b.content === 'object') {
    return extractBlockImage(b.content);
  }

  // Standard ACP / MCP / Anthropic image block.
  if (b.type === 'image') {
    // Anthropic shape: `{ type: 'image', source: { type: 'base64', media_type, data } }`.
    if (b.source && typeof b.source === 'object' && b.source.type === 'base64' && typeof b.source.data === 'string') {
      const data = b.source.data.trim();
      const mimeType = normalizeImageMime(b.source.media_type ?? b.source.mimeType);
      if (data && (mimeType || (!b.source.media_type && !b.source.mimeType))) {
        return { data, ...(mimeType ? { mimeType } : {}) };
      }
      return undefined;
    }
    // ACP / MCP shape: `{ type: 'image', data, mimeType }`.
    if (typeof b.data === 'string' && b.data.trim()) {
      const raw = b.data.trim();
      if (/^data:/i.test(raw)) {
        const parsed = parseRasterDataUrl(raw);
        return parsed ? { data: parsed.data, mimeType: parsed.mimeType } : undefined;
      }
      // Never follow remote URLs in data fields.
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return undefined;
      const declared = b.mimeType ?? b.mime_type ?? b.media_type;
      const mimeType = normalizeImageMime(declared);
      if (declared !== undefined && !mimeType) return undefined;
      return { data: raw, ...(mimeType ? { mimeType } : {}) };
    }
    return undefined;
  }

  // Codex dynamicToolCall / OpenAI inputImage item: `{ type: 'inputImage', imageUrl: 'data:image/...;base64,...' }`.
  if (b.type === 'inputImage' || b.type === 'input_image') {
    const url = typeof b.imageUrl === 'string' ? b.imageUrl : typeof b.image_url === 'string' ? b.image_url : undefined;
    if (!url) return undefined;
    const parsed = parseRasterDataUrl(url);
    return parsed ? { data: parsed.data, mimeType: parsed.mimeType } : undefined;
  }

  // ACP / MCP embedded binary resource: `{ type: 'resource', resource: { blob, mimeType } }`.
  if (b.type === 'resource' && b.resource && typeof b.resource === 'object') {
    const res = b.resource as Record<string, unknown>;
    if (typeof res.blob === 'string' && res.blob.trim()) {
      const mimeType = normalizeImageMime(res.mimeType ?? res.mime_type);
      if (!mimeType) return undefined;
      return { data: res.blob.trim(), mimeType };
    }
    return undefined;
  }

  // OpenCode / AI SDK file part: `{ type: 'file', url: 'data:image/...;base64,...', mime? }`.
  if (b.type === 'file' && typeof b.url === 'string') {
    const parsed = parseRasterDataUrl(b.url);
    if (!parsed) return undefined;
    const alt = typeof b.filename === 'string' && b.filename.trim() ? clip(b.filename.trim(), 120) : undefined;
    return { data: parsed.data, mimeType: parsed.mimeType, ...(alt ? { alt } : {}) };
  }

  return undefined;
}

/**
 * Extracts all inline raster images from a content block or array of content blocks (ACP
 * `agent_message_chunk.content`, ACP `tool_call_update.content`, MCP `result.content`, Anthropic
 * `tool_result.content`, Pi `result.content`, etc.). Deduplicates identical inline payloads within
 * the same block list.
 */
export function extractContentImages(content: unknown): ExtractedImage[] {
  const list = Array.isArray(content) ? content : content && typeof content === 'object' ? [content] : [];
  const out: ExtractedImage[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const img = extractBlockImage(item);
    if (!img) continue;
    const key = `${img.mimeType ?? ''}\0${img.data ?? ''}\0${img.path ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(img);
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
 * - plain or path-bearing titles (`"Read src/logo.png"`, `"Read: src/logo.png"`, `"browser_screenshot http://..."`),
 * - spaced extension/server prefixes (`"developer: read_image"`, `"imagen: generate_image"`, `"harness-relay: browser_screenshot"`),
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

const READ_IMAGE_TOOL_RE = /^(?:read|view|open|load|inspect|cat|show|get)(?:[_-]?(?:file|image|media|attachment|screenshot|picture))?$/i;

/**
 * Whether a tool call is a file-reading or inspection tool whose returned image blocks should NOT be
 * auto-embedded into the final chat reply (for example Claude Code's `Read`, Goose's `developer: read_image`,
 * Codex's `view_image`, or Antigravity's `view_file`).
 */
export function isReadOnlyImageTool(name?: string, kind?: string): boolean {
  if (typeof kind === 'string' && kind.toLowerCase() === 'read') return true;
  if (!name) return false;
  return toolNameCandidates(name).some((c) => READ_IMAGE_TOOL_RE.test(c));
}

const GATEWAY_PREFIXES = [`${GATEWAY_SERVER_NAME}:`, `${GATEWAY_SERVER_NAME}_`, `mcp__${GATEWAY_SERVER_NAME}__`];
const GATEWAY_SCREENSHOT_TOOLS = new Set(['browser_screenshot', 'computer_screenshot', 'preview_observe']);

/**
 * Whether a tool call belongs to Harness Relay's own gateway (such as `browser_screenshot` or
 * `computer_screenshot`), which already manages its own screenshot files and lets the agent choose
 * whether to embed them in its reply.
 */
export function isGatewayToolName(name?: string): boolean {
  if (!name) return false;
  const lower = name.trim().toLowerCase();
  if (GATEWAY_PREFIXES.some((p) => lower.startsWith(p))) return true;
  return toolNameCandidates(lower).some((c) => GATEWAY_SCREENSHOT_TOOLS.has(c));
}

const IMAGE_GEN_TOOL_RE =
  /^(?:generate|create|make|draw|render|edit|paint|produce|synthesize)[_-]?images?$|^image[_-]?gen(?:eration)?$|^img[_-]?gen$/i;

/**
 * Whether a tool's name explicitly identifies an image-generation or image-editing tool (used when
 * inspecting `rawOutput` for a saved image path if no inline image block was sent).
 */
export function isImageGenerationToolName(name?: string): boolean {
  if (!name) return false;
  return toolNameCandidates(name).some((c) => IMAGE_GEN_TOOL_RE.test(c));
}

/** Whether image blocks returned by this tool call should be emitted as outbound reply images. */
export function shouldEmitToolImages(name?: string, kind?: string): boolean {
  return !isReadOnlyImageTool(name, kind) && !isGatewayToolName(name);
}

const PATH_KEYS = ['savedPath', 'saved_path', 'imagePath', 'image_path', 'artifactPath', 'artifact_path', 'filePath', 'file_path', 'path'];

/** Extracts a local raster image path from an explicit image-generation tool's `rawOutput`, if any. */
export function extractImagePathFromRawOutput(rawOutput: unknown): string | undefined {
  const visit = (v: unknown, depth: number): string | undefined => {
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
    if (typeof v !== 'object' || Array.isArray(v)) return undefined;
    const obj = v as Record<string, unknown>;
    for (const key of PATH_KEYS) {
      const candidate = obj[key];
      if (typeof candidate === 'string') {
        const trimmed = candidate.trim();
        if (trimmed && !/^https?:\/\//i.test(trimmed) && RASTER_EXT_RE.test(trimmed)) return trimmed;
      }
    }
    for (const nested of ['output', 'result', 'data', 'artifact']) {
      const found = visit(obj[nested], depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return visit(rawOutput, 0);
}

/**
 * Extracts outbound images from a completed tool call, skipping read/inspection and Harness Relay
 * gateway tools. Checks inline content blocks first (`content` and `rawOutput.content`), and falls
 * back to a saved file path in `rawOutput` only for explicit image-generation tools.
 */
export function extractToolImages(o: {
  name?: string;
  kind?: string;
  content?: unknown;
  rawOutput?: unknown;
  alt?: string;
}): ExtractedImage[] {
  if (!shouldEmitToolImages(o.name, o.kind)) return [];
  const fromContent = extractContentImages(o.content);
  const rawContent =
    o.rawOutput && typeof o.rawOutput === 'object' && !Array.isArray(o.rawOutput)
      ? (o.rawOutput as Record<string, unknown>).content
      : undefined;
  const fromRaw = Array.isArray(rawContent) ? extractContentImages(rawContent) : [];
  const combined: ExtractedImage[] = [];
  const seen = new Set<string>();
  for (const img of [...fromContent, ...fromRaw]) {
    const key = `${img.mimeType ?? ''}\0${img.data ?? ''}\0${img.path ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    combined.push(o.alt && !img.alt ? { ...img, alt: clip(o.alt, 120) } : img);
  }
  if (combined.length) return combined;
  if (isImageGenerationToolName(o.name)) {
    const path = extractImagePathFromRawOutput(o.rawOutput);
    if (path) return [{ path, ...(o.alt ? { alt: clip(o.alt, 120) } : {}) }];
  }
  return [];
}

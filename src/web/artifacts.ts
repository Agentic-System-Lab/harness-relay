import { nextOf } from '../shared/scan';
import { UI_LIMITS, type ChatMessage } from '../shared/types';

/*
 * Pure conversation artifact collection, version grouping, SVG data-URL normalization,
 * responsive viewport / zoom helpers, and auto-follow / auto-open decisions.
 *
 * No DOM required for pure logic; thin browser download/PNG helpers live at the bottom.
 */

export type ArtifactKind = 'html' | 'svg' | 'mermaid';

export type ArtifactViewport = 'fit' | 'tablet' | 'mobile';

export const ARTIFACT_VIEWPORTS: readonly { id: ArtifactViewport; width?: number }[] = [
  { id: 'fit' },
  { id: 'tablet', width: 768 },
  { id: 'mobile', width: 390 },
];

export const ARTIFACT_ZOOM_STEPS = [50, 75, 100, 125, 150, 200] as const;

export function stepZoom(current: number, dir: -1 | 1): number {
  if (dir > 0) return ARTIFACT_ZOOM_STEPS.find((z) => z > current) ?? ARTIFACT_ZOOM_STEPS[ARTIFACT_ZOOM_STEPS.length - 1]!;
  for (let i = ARTIFACT_ZOOM_STEPS.length - 1; i >= 0; i--) {
    if (ARTIFACT_ZOOM_STEPS[i]! < current) return ARTIFACT_ZOOM_STEPS[i]!;
  }
  return ARTIFACT_ZOOM_STEPS[0]!;
}

export interface ArtifactVersion {
  /** Unique key across the conversation (`${messageId}:widget:${partId}` / `${messageId}:svg:${n}` / `${messageId}:mermaid:${n}`). */
  key: string;
  /** Grouping key shared across v1, v2, … iterations of the same artifact. */
  groupKey: string;
  /** Optional stable author-supplied `id="…"` used for cross-turn versioning. */
  artifactId?: string;
  /** 1-based version number inside its group. */
  version: number;
  kind: ArtifactKind;
  title: string;
  explicitTitle: boolean;
  summary?: string;
  /** Inline HTML, SVG XML, or Mermaid source. */
  code?: string;
  /** File-backed local HTML path (loaded via `/widget-file`). */
  file?: string;
  messageId: string;
  partId?: string;
  agentName?: string;
  createdAt: number;
}

export interface ArtifactGroup {
  groupKey: string;
  kind: ArtifactKind;
  title: string;
  versions: ArtifactVersion[];
  latest: ArtifactVersion;
}

export interface ConversationArtifacts {
  groups: ArtifactGroup[];
  versions: ArtifactVersion[];
  byKey: ReadonlyMap<string, ArtifactVersion>;
  byGroup: ReadonlyMap<string, ArtifactGroup>;
}

const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*([A-Za-z0-9_-]*)(.*)$/;
const fenceOpen = (line: string) => (/[\r\u2028\u2029]/.test(line) ? null : FENCE_OPEN.exec(line));

function fenceAttr(info: string, name: string, max: number): string | undefined {
  const re = new RegExp(`\\b${name}=(?:"([^"]{1,${max}})"|'([^']{1,${max}})')`, 'i');
  const m = re.exec(info);
  return (m?.[1] ?? m?.[2])?.trim() || undefined;
}

const SPACE = /\s/;
const isSpace = (ch: string | undefined) => ch !== undefined && SPACE.test(ch);

function xmlTitle(src: string): string | undefined {
  const nextEnd = nextOf(src, '>');
  const text = /([^<]{1,140})<\/title>/iy;
  for (const m of src.matchAll(/<title/gi)) {
    const end = nextEnd(m.index + m[0].length);
    if (end < 0) return undefined;
    text.lastIndex = end + 1;
    const found = text.exec(src);
    if (found) return found[1]?.trim() || undefined;
  }
  return undefined;
}

function commentField(src: string, name: string, max: number): string | undefined {
  const label = `${name}:`;
  const nextClose = nextOf(src, '-->');
  const nextBreak = nextOf(src, '\n');
  for (let open = src.indexOf('<!--'); open >= 0; open = src.indexOf('<!--', open + 4)) {
    let at = open + 4;
    while (isSpace(src[at])) at++;
    if (src.slice(at, at + label.length).toLowerCase() !== label) continue;
    let start = at + label.length;
    while (isSpace(src[start])) start++;
    if (start < src.length) {
      const close = nextClose(start + 1);
      if (close >= 0) {
        let end = close;
        while (end > start && isSpace(src[end - 1])) end--;
        const lineEnd = nextBreak(start);
        if (end > start && end - start <= max && (lineEnd < 0 || end <= lineEnd)) return src.slice(start, end);
      }
    }
  }
  return undefined;
}

function mermaidTitle(code: string): string | undefined {
  const trimmed = code.trimStart();
  if (trimmed.startsWith('---')) {
    const close = trimmed.indexOf('\n---', 3);
    if (close > 0 && close < 600) {
      const front = trimmed.slice(3, close);
      const m = /^\s*title\s*:\s*(.+?)\s*$/m.exec(front);
      if (m?.[1])
        return (
          m[1]
            .replace(/^["']|["']$/g, '')
            .trim()
            .slice(0, 140) || undefined
        );
    }
  }
  const acc = /^\s*accTitle\s*:\s*(.+?)\s*$/m.exec(trimmed);
  if (acc?.[1]) return acc[1].trim().slice(0, 140) || undefined;
  return undefined;
}

/** Whether a fenced code block's language and content represent a standalone SVG illustration. */
export function isSvgBlock(lang: string, code: string): boolean {
  const lower = lang.toLowerCase();
  if (lower === 'svg') return normalizeSvgSource(code) !== undefined;
  if (lower === 'xml') return /<svg[\s>]/i.test(code) && normalizeSvgSource(code) !== undefined;
  return false;
}

/**
 * Extracts and normalizes a standalone `<svg>…</svg>` document so it can be rendered safely inside
 * an `<img src="data:image/svg+xml,…">` (where browsers run zero scripts and block network loads).
 */
export function normalizeSvgSource(raw: string): string | undefined {
  const trimmed = raw.replace(/^\uFEFF/, '').trim();
  if (!trimmed) return undefined;
  if (new TextEncoder().encode(trimmed).byteLength > UI_LIMITS.htmlInlineBytes) return undefined;
  const openIdx = trimmed.search(/<svg(?:\s|>)/i);
  if (openIdx < 0) return undefined;
  const closeMatch = /<\/svg\s*>/gi;
  let lastCloseEnd = -1;
  for (const m of trimmed.matchAll(closeMatch)) {
    lastCloseEnd = m.index + m[0].length;
  }
  if (lastCloseEnd <= openIdx) return undefined;
  const svg = trimmed.slice(openIdx, lastCloseEnd);
  const tagEnd = svg.indexOf('>');
  if (tagEnd < 0) return undefined;
  const openTag = svg.slice(0, tagEnd + 1);
  let extra = '';
  if (!/\bxmlns\s*=/i.test(openTag)) extra += ' xmlns="http://www.w3.org/2000/svg"';
  const hasW = /\bwidth\s*=/i.test(openTag);
  const hasH = /\bheight\s*=/i.test(openTag);
  if (!hasW || !hasH) {
    const vb = /\bviewBox\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(openTag);
    const nums = (vb?.[1] ?? vb?.[2] ?? '')
      .trim()
      .split(/[\s,]+/)
      .map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2]! > 0 && nums[3]! > 0) {
      if (!hasW) extra += ` width="${Math.ceil(nums[2]!)}"`;
      if (!hasH) extra += ` height="${Math.ceil(nums[3]!)}"`;
    }
  }
  if (!extra) return svg;
  return `<svg${extra}${openTag.slice(4)}${svg.slice(tagEnd + 1)}`;
}

/** Encodes a standalone SVG as a script-free `data:image/svg+xml` URL for `<img>` rendering. */
export function svgDataUrl(raw: string): string | undefined {
  const normalized = normalizeSvgSource(raw);
  if (!normalized) return undefined;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(normalized)}`;
}

export interface ExtractedFencedArtifact {
  kind: 'svg' | 'mermaid';
  artifactId?: string;
  title?: string;
  code: string;
}

/** Extracts standalone `svg` and `mermaid` fenced blocks from a message text in linear time. */
export function extractFencedArtifacts(text: string): ExtractedFencedArtifact[] {
  if (!text.includes('```') && !text.includes('~~~')) return [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: ExtractedFencedArtifact[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = fenceOpen(lines[i]!);
    if (!m) continue;
    const mark = m[1]!;
    const lang = (m[2] ?? '').toLowerCase();
    const info = m[3] ?? '';
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const cm = fenceOpen(lines[j]!);
      if (cm && cm[1]![0] === mark[0] && cm[1]!.length >= mark.length && !cm[2] && !cm[3]?.trim()) {
        close = j;
        break;
      }
    }
    if (close < 0) break;
    const body = lines
      .slice(i + 1, close)
      .join('\n')
      .trim();
    if (body) {
      if (lang === 'mermaid') {
        const artifactId = fenceAttr(info, 'id', 80);
        const title = fenceAttr(info, 'title', 140) ?? mermaidTitle(body);
        out.push({ kind: 'mermaid', ...(artifactId ? { artifactId } : {}), ...(title ? { title } : {}), code: body });
      } else if (isSvgBlock(lang, body)) {
        const artifactId = fenceAttr(info, 'id', 80) ?? commentField(body, 'id', 80);
        const title = fenceAttr(info, 'title', 140) ?? xmlTitle(body) ?? commentField(body, 'title', 140);
        out.push({ kind: 'svg', ...(artifactId ? { artifactId } : {}), ...(title ? { title } : {}), code: body });
      }
    }
    i = close;
  }
  return out;
}

const normalizeGroupToken = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

export function htmlWidgetArtifactKey(messageId: string, partId: string): string {
  return `${messageId}:widget:${partId}`;
}

export function inlineBlockArtifactKey(messageId: string, kind: 'svg' | 'mermaid', code: string): string {
  // Deterministic short hash so inline Markdown blocks match their collected ArtifactVersion cleanly.
  let h = 2166136261;
  const trimmed = code.trim();
  for (let i = 0; i < trimmed.length; i++) {
    h ^= trimmed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${messageId}:${kind}:${(h >>> 0).toString(36)}`;
}

/**
 * Collects all previewable artifacts (HTML canvases, SVG graphics, Mermaid diagrams) across finished
 * agent messages in a conversation, grouping iterations by `id`, file path, or normalized title.
 */
export function collectArtifacts(
  messages: readonly ChatMessage[],
  defaultTitles: { html: string; svg: string; mermaid: string },
): ConversationArtifacts {
  const groups: ArtifactGroup[] = [];
  const byGroup = new Map<string, ArtifactGroup>();
  const byKey = new Map<string, ArtifactVersion>();
  const versions: ArtifactVersion[] = [];

  const push = (draft: {
    key: string;
    groupKey: string;
    kind: ArtifactKind;
    title: string;
    explicitTitle: boolean;
    summary?: string;
    code?: string;
    file?: string;
    messageId: string;
    partId?: string;
    agentName?: string;
    createdAt: number;
  }) => {
    let key = draft.key;
    if (byKey.has(key)) {
      let n = 2;
      while (byKey.has(`${key}#${n}`)) n++;
      key = `${key}#${n}`;
    }
    let group = byGroup.get(draft.groupKey);
    const version = group ? group.versions.length + 1 : 1;
    const item: ArtifactVersion = { ...draft, key, version };
    if (!group) {
      group = {
        groupKey: draft.groupKey,
        kind: draft.kind,
        title: draft.title,
        versions: [item],
        latest: item,
      };
      groups.push(group);
      byGroup.set(draft.groupKey, group);
    } else {
      group.versions.push(item);
      group.latest = item;
      group.title = draft.title;
    }
    byKey.set(key, item);
    versions.push(item);
  };

  for (const msg of messages) {
    if (msg.author.kind !== 'agent' || msg.status !== 'done') continue;
    for (const part of msg.parts) {
      if (part.type === 'html-widget' && (part.html || part.file)) {
        const key = htmlWidgetArtifactKey(msg.id, part.id);
        const explicitTitle = Boolean(part.title?.trim());
        const title = part.title?.trim() || defaultTitles.html;
        const groupKey = part.artifactId?.trim()
          ? `html:id:${normalizeGroupToken(part.artifactId)}`
          : part.file?.trim()
            ? `html:file:${part.file.trim()}`
            : explicitTitle
              ? `html:title:${normalizeGroupToken(title)}`
              : `html:single:${key}`;
        push({
          key,
          groupKey,
          ...(part.artifactId?.trim() ? { artifactId: part.artifactId.trim() } : {}),
          kind: 'html',
          title,
          explicitTitle,
          ...(part.summary ? { summary: part.summary } : {}),
          ...(part.html ? { code: part.html } : {}),
          ...(part.file ? { file: part.file } : {}),
          messageId: msg.id,
          partId: part.id,
          ...(msg.agentName ? { agentName: msg.agentName } : {}),
          createdAt: msg.createdAt,
        });
      } else if (part.type === 'text' && part.text) {
        const extracted = extractFencedArtifacts(part.text);
        for (const item of extracted) {
          const key = inlineBlockArtifactKey(msg.id, item.kind, item.code);
          const explicitTitle = Boolean(item.title?.trim());
          const title = item.title?.trim() || (item.kind === 'svg' ? defaultTitles.svg : defaultTitles.mermaid);
          const groupKey = item.artifactId?.trim()
            ? `${item.kind}:id:${normalizeGroupToken(item.artifactId)}`
            : explicitTitle
              ? `${item.kind}:title:${normalizeGroupToken(title)}`
              : `${item.kind}:single:${key}`;
          push({
            key,
            groupKey,
            ...(item.artifactId?.trim() ? { artifactId: item.artifactId.trim() } : {}),
            kind: item.kind,
            title,
            explicitTitle,
            code: item.code,
            messageId: msg.id,
            ...(msg.agentName ? { agentName: msg.agentName } : {}),
            createdAt: msg.createdAt,
          });
        }
      }
    }
  }

  return { groups, versions, byKey, byGroup };
}

/**
 * When the side panel is currently open on `current`, decides which version key it should show
 * after `artifacts` updates:
 * - If the group vanished (e.g. after edit/retry), returns `null` (close panel).
 * - If `current.wasLatest` is true OR a brand-new latest version just arrived in this group
 *   (`knownLatestKey` changed), advances immediately to `group.latest.key`.
 * - If `pendingUpdate` is set (user asked a member from this open artifact panel to modify it) and
 *   a newer version of the same kind arrived after `pendingUpdate.afterKey` — even if the member
 *   changed the title and started a new group — advances immediately to that newest version.
 * - Otherwise (user stepped back to an earlier version while no newer version arrived), keeps `current.key`.
 */
export function followArtifactUpdate(
  current: { key: string; groupKey: string; wasLatest: boolean; knownLatestKey?: string } | null,
  artifacts: ConversationArtifacts,
  pendingUpdate?: { kind: ArtifactKind; afterKey: string } | null,
): string | null {
  if (!current) return null;
  const group = artifacts.byGroup.get(current.groupKey);
  if (!group) {
    // Group vanished (e.g. after edit/retry): close cleanly.
    return null;
  }
  const newerInGroup = current.knownLatestKey !== undefined && group.latest.key !== current.knownLatestKey;
  if (newerInGroup) return group.latest.key;
  if (pendingUpdate) {
    const afterIdx = artifacts.versions.findIndex((v) => v.key === pendingUpdate.afterKey);
    if (afterIdx >= 0) {
      for (let i = artifacts.versions.length - 1; i > afterIdx; i--) {
        const candidate = artifacts.versions[i]!;
        if (candidate.kind === pendingUpdate.kind) return candidate.key;
      }
    }
  }
  if (current.wasLatest) return group.latest.key;
  return artifacts.byKey.has(current.key) ? current.key : group.latest.key;
}

/**
 * Picks a fresh HTML canvas to auto-open in the side panel when a newly finished reply adds one on
 * a wide screen with no other side panel open (never for historical replies on chat load/reload).
 */
export function autoOpenHtmlArtifact(
  artifacts: ConversationArtifacts,
  o: { isFresh: (messageId: string) => boolean; panelOpen: boolean; narrow: boolean },
): ArtifactVersion | undefined {
  if (o.panelOpen || o.narrow) return undefined;
  for (let i = artifacts.versions.length - 1; i >= 0; i--) {
    const v = artifacts.versions[i]!;
    if (v.kind === 'html' && o.isFresh(v.messageId)) return v;
  }
  return undefined;
}

/** Triggers a client-side file download from an in-memory Blob (works offline, no network). */
export function downloadArtifactFile(filename: string, content: BlobPart, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Rasterizes a script-free SVG `data:` URL onto a 2× offscreen canvas and downloads it as PNG. */
export async function downloadSvgAsPng(svgUrl: string, filename: string): Promise<boolean> {
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('svg load failed'));
      img.src = svgUrl;
    });
    const width = Math.max(1, img.naturalWidth || 800);
    const height = Math.max(1, img.naturalHeight || 600);
    const scale = Math.min(2, 4096 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) return false;
    downloadArtifactFile(filename, blob, 'image/png');
    return true;
  } catch {
    return false;
  }
}

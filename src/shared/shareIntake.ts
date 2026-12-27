import { SHARE_INTAKE_LIMITS } from './types';

/** Display name of the universal Apple Shortcut installed on iPhone/iPad. */
export const IOS_SHORTCUT_NAME = 'Send to Harness Relay';

/** Schema version of the JSON payload sent via `shortcuts://run-shortcut` when pairing an iPhone Shortcut. */
export const SHARE_PAIR_VERSION = 1;

/** File name inside iPhone's Shortcuts folder where the universal shortcut persists paired server config. */
export const IOS_SHORTCUT_CONFIG_PATH = 'HarnessRelay/config.json';

/** Pairing payload sent from Harness Relay PWA to the installed Apple Shortcut via `shortcuts://run-shortcut`. */
export interface ShortcutPairingPayload {
  relaySharePair: typeof SHARE_PAIR_VERSION;
  url: string;
  token: string;
}

/**
 * Pure security gate for claiming a temporary share intake batch (`POST /api/share-intake/:id/claim`).
 * Mirrors `share_intake_claim_allowed` in `bend/security.bend`.
 */
export function shareIntakeClaimAllowed(o: { signedIn: boolean; exists: boolean; expired: boolean; consumed: boolean }): boolean {
  return o.signedIn && o.exists && !o.expired && !o.consumed;
}

/**
 * Pure security gate for authenticating a share-intake deposit (`POST /api/share-intake`).
 * Mirrors `share_token_verify_allowed` in `bend/security.bend`.
 */
export function shareTokenVerifyAllowed(o: { hasBearerToken: boolean; tokenActive: boolean; rateLimited: boolean }): boolean {
  return o.hasBearerToken && o.tokenActive && !o.rateLimited;
}

/**
 * Pure resource/content gate for depositing into temporary share intake staging.
 * Mirrors `share_intake_deposit_allowed` in `bend/security.bend`.
 */
export function shareIntakeDepositAllowed(o: {
  hasContent: boolean;
  fileCountOk: boolean;
  sizesOk: boolean;
  pendingUnderCap: boolean;
}): boolean {
  return o.hasContent && o.fileCountOk && o.sizesOk && o.pendingUnderCap;
}

/**
 * Validates a server origin used for iPhone Shortcut pairing: must be `https://` (or loopback `http://`
 * for local development/tests), with no credentials, query, or fragment.
 */
export function normalizeShareServerOrigin(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const u = new URL(raw.trim());
    if (u.username || u.password || u.search || u.hash) return undefined;
    const isHttps = u.protocol === 'https:';
    const isLoopbackHttp = u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost' || u.hostname === '[::1]');
    if (!isHttps && !isLoopbackHttp) return undefined;
    return u.origin;
  } catch {
    return undefined;
  }
}

/** Builds the JSON pairing payload that the universal Apple Shortcut recognizes and stores locally on the iPhone. */
export function buildShortcutPairingPayload(serverUrl: string, token: string): string {
  const origin = normalizeShareServerOrigin(serverUrl);
  if (!origin) throw new Error('Invalid server URL for shortcut pairing');
  if (!token.trim()) throw new Error('Missing share intake token');
  const payload: ShortcutPairingPayload = {
    relaySharePair: SHARE_PAIR_VERSION,
    url: origin,
    token: token.trim(),
  };
  return JSON.stringify(payload);
}

/** Builds the `shortcuts://run-shortcut` deep link that hands the pairing payload directly to Apple Shortcuts on iOS. */
export function buildShortcutRunUrl(pairingPayload: string, shortcutName = IOS_SHORTCUT_NAME): string {
  // Apple Shortcuts uses RFC 3986 percent-decoding (NSURLComponents) and treats '+' literally, not as a space.
  return `shortcuts://run-shortcut?name=${encodeURIComponent(shortcutName)}&input=text&text=${encodeURIComponent(pairingPayload)}`;
}

/**
 * Combines shared title, text, and URL into a clean initial chat draft without duplicating a URL that
 * Android or iOS already placed inside `text`.
 */
export function formatSharedPrompt(input: { title?: string; text?: string; url?: string }): string {
  const title = (input.title ?? '').trim().slice(0, SHARE_INTAKE_LIMITS.maxTitleChars);
  const text = (input.text ?? '').trim().slice(0, SHARE_INTAKE_LIMITS.maxTextChars);
  const url = (input.url ?? '').trim().slice(0, SHARE_INTAKE_LIMITS.maxUrlChars);
  const parts: string[] = [];
  if (title && title !== text && title !== url && !text.startsWith(title)) parts.push(title);
  if (text) parts.push(text);
  if (url && !text.includes(url) && title !== url) parts.push(url);
  return parts.join('\n').trim();
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  heif: 'image/heif',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  xml: 'application/xml',
  yaml: 'application/yaml',
  yml: 'application/yaml',
  html: 'text/html',
  htm: 'text/html',
  css: 'text/css',
  js: 'text/javascript',
  ts: 'text/typescript',
  py: 'text/x-python',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
};

/** Infers a sensible MIME type from a file extension when a share sender (such as iOS Shortcuts) omits it. */
export function inferShareMimeType(name: string, rawMime?: string): string {
  const clean = typeof rawMime === 'string' ? rawMime.split(';')[0]!.trim().toLowerCase() : '';
  if (clean && clean !== 'application/octet-stream' && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(clean)) {
    return clean;
  }
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase();
    if (MIME_BY_EXT[ext]) return MIME_BY_EXT[ext]!;
  }
  return 'application/octet-stream';
}

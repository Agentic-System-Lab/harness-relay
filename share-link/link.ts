// Harness Relay's share links (SHARE_LINK_URL in src/shared/share.ts): https://share.harnessrelay.app/<owner>/<id>,
// the link Share gives for a conversation shared as a secret gist. The viewer on the website
// (site/share/) names the gist after a `#`, which a link preview (a chat app's, a social network's)
// never gets, so it can only say "Shared conversation": this link names the gist in its path.
//
// GET /<owner>/<id> (or /<id>, its owner not known): a page of Open Graph and Twitter tags for link
// previews, read from the start of the gist's page (its raw file on gist.githubusercontent.com, as the
// viewer reads it, only up to its styles): its title, its description (who answered and how it began:
// shareSummary() in src/web/share.ts), its language, and its card when it has one; then, for a reader,
// a script that goes on to the viewer (`location.replace`), with a link for a browser that runs none. A
// preview fetcher known to run scripts (Apple's, which says it is facebookexternalhit) gets the page
// without it. Only a page that says Harness Relay made it (`<meta name="generator">`) lends its words:
// any other gist, one not there, or GitHub out of reach gets the page of a shared conversation in
// general, and the viewer says what it can show (a gist not under that owner may have a renamed owner,
// which the viewer finds through GitHub's API: so it is not said to be gone).
//
// GET /<owner>/<id>/card.png: the page's card (`<meta name="share-card">`, a PNG drawn in the browser
// when it was shared, src/web/shareCard.ts), checked to be a PNG of 1200×630 and no larger than
// CARD_MAX_BYTES. A page without one previews with the website's own card.
//
// It keeps nothing: no storage, and no logs (its wrangler.toml turns Workers Logs off), since the path
// is a secret gist's address. Whatever a gist holds, its work is linear in what it reads (at most
// HEAD_BYTES): any GitHub account can make a gist and ask for its link. Tested in test/share-link.test.ts; the entry point is worker.ts.

import { isSharedPage, langOf, rawUrl } from '../site/assets/share.js';
import { gistOfPath, shareViewerUrl, type SharedGist } from '../src/shared/share';

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;
export type Lang = 'en' | 'zh-TW';

/** Harness Relay's website: the viewer, its favicon and its social cards are there. */
export const SITE = 'https://harnessrelay.app/';

/** How much of the gist's page is read, from its start: enough for its head before its styles, its card included. */
export const HEAD_BYTES = 512 * 1024;

/** The largest card served, in bytes (a card of words on white is some 40–80 KB). */
export const CARD_MAX_BYTES = 300_000;

/** The card's size, as previews want it (src/web/shareCard.ts draws it so). */
export const CARD_SIZE = { width: 1200, height: 630 };

/** How long GitHub may take before the page goes without its words. */
export const GITHUB_TIMEOUT_MS = 5000;

/** The most of a title or description read before it is cut (each is cut far shorter, as a reader counts). */
const TEXT_READ = 4000;

/**
 * The website's social cards' versions, a digest of each picture as the pages name it (`og-<lang>.png?v=…`):
 * a card drawn again is a new address, which previews fetch anew. scripts/social-cards.ts writes them here
 * as it writes them into the pages (test/share-link.test.ts checks they are the cards' own).
 */
export const SITE_CARD_VERSIONS: Record<Lang, string> = { en: '7636bce607', 'zh-TW': 'a9b8ad2eaa' };

/** The start of a card's data URL (SHARE_CARD_PREFIX in src/web/share.ts). */
const CARD_PREFIX = 'data:image/png;base64,';

/** What Harness Relay's pages end their title with (shareDocument() in src/web/share.ts). */
const TITLE_END = ' · Harness Relay';

/**
 * A fetcher of link previews that runs a page's scripts, or might: it gets no script, so that it reads this
 * page rather than the viewer's. Apple's (Messages, Notes…) says it is facebookexternalhit; the others are
 * here because a page for previews never needs to send them on.
 */
export const PREVIEW_AGENT =
  /(?:bot|crawler|spider)(?:[/;)-]|\s*\(|$)|facebookexternalhit|facebot|whatsapp|preview|embedly|iframely|line-poker|kakaotalk-scrap|cardyb|google-pagerenderer|mastodon|misskey|pleroma/i;
// A bot names itself as a product (`Googlebot/2.1`, `Slackbot-LinkExpanding`, `TelegramBot (like TwitterBot)`):
// "bot" then its version, a dash, a bracket or the end; never a word of a phone's name (`CUBOT X50`).

/** The page's words, in its two languages. */
export const LINK_WORDS: Record<
  Lang,
  {
    title: string;
    about(owner?: string): string;
    opening(title?: string): string;
    open: string;
    cardAlt(title: string): string;
    projectTitle: string;
    projectAbout(owner?: string): string;
    projectOpening(title?: string): string;
    projectOpen: string;
    projectCardAlt(title: string): string;
    siteAlt: string;
  }
> = {
  en: {
    title: 'Shared conversation',
    about: (owner) => (owner ? `A conversation @${owner} shared from Harness Relay.` : 'A conversation shared from Harness Relay.'),
    opening: (title) => (title ? `Opening “${title}”…` : 'Opening the shared conversation…'),
    open: 'Open the shared conversation',
    cardAlt: (title) => `${title}, a conversation shared from Harness Relay`,
    projectTitle: 'Shared project',
    projectAbout: (owner) => (owner ? `A project @${owner} shared from Harness Relay.` : 'A project shared from Harness Relay.'),
    projectOpening: (title) => (title ? `Opening “${title}”…` : 'Opening the shared project…'),
    projectOpen: 'Open the shared project',
    projectCardAlt: (title) => `${title}, a project shared from Harness Relay`,
    siteAlt: 'Harness Relay: a team of AI agents on your computer',
  },
  'zh-TW': {
    title: '分享的對話',
    about: (owner) => (owner ? `@${owner} 從 Harness Relay 分享的對話。` : '從 Harness Relay 分享的對話。'),
    opening: (title) => (title ? `正在打開「${title}」…` : '正在打開分享的對話…'),
    open: '打開分享的對話',
    cardAlt: (title) => `「${title}」，從 Harness Relay 分享的對話`,
    projectTitle: '分享的專案',
    projectAbout: (owner) => (owner ? `@${owner} 從 Harness Relay 分享的專案。` : '從 Harness Relay 分享的專案。'),
    projectOpening: (title) => (title ? `正在打開「${title}」…` : '正在打開分享的專案…'),
    projectOpen: '打開分享的專案',
    projectCardAlt: (title) => `「${title}」，從 Harness Relay 分享的專案`,
    siteAlt: 'Harness Relay：在你電腦上的 AI agent 團隊',
  },
};

/** The website's card in a language (`site/assets/media/og-<lang>.png`, by its version), for a page without one of its own. */
export function siteCard(lang: Lang): string {
  return `${SITE}assets/media/og-${lang}.png?v=${SITE_CARD_VERSIONS[lang]}`;
}

/** What a path asks for: a share's page or its card, the website (`/`), or nothing here. */
export type Ask = { kind: 'page' | 'card'; gist: SharedGist } | { kind: 'home' } | undefined;

export function askOf(pathname: string): Ask {
  if (pathname === '/') return { kind: 'home' };
  const card = pathname.endsWith('/card.png');
  const path = (card ? pathname.slice(0, -'/card.png'.length) : pathname).replace(/^\//, '').replace(/\/$/, '');
  const gist = gistOfPath(path);
  // A card is only of a gist whose owner is known: its raw files are under it.
  if (!gist || (card && gist.owner === undefined)) return undefined;
  return { kind: card ? 'card' : 'page', gist };
}

/** An entity in a page's text or an attribute's value, as HTML reads it (those Harness Relay's pages write, and numbers). */
export function decodeEntities(s: string): string {
  const named: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
  return s.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,6}));/gi, (whole, dec: string, hex: string, name: string) => {
    if (name) return named[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '�';
  });
}

/** Escapes text for HTML: an element's text or an attribute's value in double quotes. */
export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** At most `max` characters as a reader counts them, ending in … when cut. */
export function clip(text: string, max: number): string {
  const chars =
    typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text), (s) => s.segment)
      : Array.from(text);
  return chars.length <= max
    ? text
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

/** Text on one line, without control characters. */
const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f\s]+/g, ' ').trim();

/** What the start of a page says of itself: its language, generator, share kind, title, description and card (as written, entities decoded). */
export interface Head {
  lang?: string;
  generator?: string;
  kind?: 'project';
  title?: string;
  description?: string;
  card?: string;
}

/** The attributes of a tag's text (`<meta name="…" content="…">`): double-quoted values, names in lower case. */
function attributes(tag: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const m of tag.matchAll(/\s([a-zA-Z:-]+)\s*=\s*"([^"]*)"/g)) {
    const name = m[1]!.toLowerCase();
    if (!found.has(name)) found.set(name, decodeEntities(m[2]!));
  }
  return found;
}

/**
 * The start tags named `name` in `head`, as written, in order: each from its `<name` to the first `>` after
 * it. A tag that never ends ends the search, so that a page of unclosed tags costs one pass, not one for each.
 */
function* tags(head: string, name: string): Generator<{ tag: string; end: number }> {
  const start = new RegExp(`<${name}(?=[\\s/>])`, 'gi');
  for (let m = start.exec(head); m; m = start.exec(head)) {
    const end = head.indexOf('>', m.index) + 1;
    if (end === 0) return;
    yield { tag: head.slice(m.index, end), end };
    start.lastIndex = end;
  }
}

/** Reads `html`'s start: the first of each, before its head ends. Linear in its length, whatever it holds. */
export function headOf(html: string): Head {
  const end = html.search(/<\/head[\s>]|<body[\s>]/i);
  const head = end < 0 ? html : html.slice(0, end);
  const out: Head = {};
  for (const { tag } of tags(head, 'html')) {
    const lang = attributes(tag).get('lang');
    if (lang) out.lang = lang;
    break;
  }
  for (const { end: from } of tags(head, 'title')) {
    const close = head.slice(from).search(/<\/title[\s>]/i);
    if (close >= 0) out.title = decodeEntities(head.slice(from, from + Math.min(close, TEXT_READ)));
    break;
  }
  for (const { tag } of tags(head, 'meta')) {
    const a = attributes(tag);
    const content = a.get('content');
    if (content === undefined) continue;
    const name = a.get('name')?.toLowerCase();
    if (name === 'generator' && out.generator === undefined) out.generator = content;
    else if (name === 'share-kind' && out.kind === undefined && content.trim().toLowerCase() === 'project') out.kind = 'project';
    else if (name === 'description' && out.description === undefined) out.description = content;
    else if (name === 'share-card' && out.card === undefined) out.card = content;
  }
  return out;
}

/** The conversation's title, from its page's: without the name Harness Relay adds, on one line, not too long. */
export function titleOf(head: Head): string | undefined {
  let title = oneLine((head.title ?? '').slice(0, TEXT_READ));
  // An empty title is written " · Harness Relay", read on one line as "· Harness Relay".
  if (title.endsWith(TITLE_END)) title = title.slice(0, -TITLE_END.length).trim();
  else if (title === TITLE_END.trim()) title = '';
  return title ? clip(title, 200) : undefined;
}

/** The page's description, on one line, not too long. */
export function descriptionOf(head: Head): string | undefined {
  const text = oneLine((head.description ?? '').slice(0, TEXT_READ));
  return text ? clip(text, 300) : undefined;
}

/** The bytes of base64 `data` (undefined when it is not base64). */
function decodeBase64(data: string): Uint8Array<ArrayBuffer> | undefined {
  try {
    return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return undefined;
  }
}

/**
 * The card's base64, when the page has one: only base64 of a PNG of CARD_SIZE, no larger than CARD_MAX_BYTES.
 * Its signature and size are read from its first bytes alone; a page's own preview needs no more of it.
 */
export function cardData(head: Head): string | undefined {
  const url = head.card;
  if (!url?.startsWith(CARD_PREFIX)) return undefined;
  const data = url.slice(CARD_PREFIX.length);
  if (data.length < 44 || (data.length * 3) / 4 > CARD_MAX_BYTES + 3 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
  // The signature, then the first chunk, IHDR: its width and height, big-endian (33 bytes, 44 characters).
  const start = decodeBase64(data.slice(0, 44));
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!start || signature.some((b, i) => start[i] !== b)) return undefined;
  const view = new DataView(start.buffer);
  const ihdr = String.fromCharCode(...start.slice(12, 16));
  if (ihdr !== 'IHDR' || view.getUint32(16) !== CARD_SIZE.width || view.getUint32(20) !== CARD_SIZE.height) return undefined;
  return data;
}

/** The card's PNG, whole, for its own address: as cardData() checks it. */
export function cardOf(head: Head): Uint8Array<ArrayBuffer> | undefined {
  const data = cardData(head);
  const bytes = data === undefined ? undefined : decodeBase64(data);
  return bytes && bytes.length >= 33 && bytes.length <= CARD_MAX_BYTES ? bytes : undefined;
}

/** What the gist's page could be read as: its head, not there, or GitHub failing (or out of reach). */
export type Read = { kind: 'page'; head: Head } | { kind: 'notFound' } | { kind: 'failed' };

/**
 * The start of the gist's page, from GitHub's raw files under its owner: its first HEAD_BYTES at most (a
 * range, as GitHub serves one), read until its head ends or its styles begin. No redirect is followed.
 */
export async function readHead(gist: Required<SharedGist>, fetcher: Fetcher): Promise<Read> {
  let res: Response;
  try {
    res = await fetcher(rawUrl(gist), {
      headers: { Range: `bytes=0-${HEAD_BYTES - 1}`, 'User-Agent': 'Harness Relay share links (+https://harnessrelay.app/)' },
      redirect: 'manual',
      signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'failed' };
  }
  if (res.status === 404) {
    await res.body?.cancel();
    return { kind: 'notFound' };
  }
  if ((res.status !== 200 && res.status !== 206) || !res.body) {
    await res.body?.cancel();
    return { kind: 'failed' };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      // Only what came, and the end of what came before (a tag may begin there): one pass in all.
      const from = Math.max(0, text.length - 8);
      text += decoder.decode(value.slice(0, Math.max(0, value.byteLength - Math.max(0, bytes - HEAD_BYTES))), { stream: true });
      if (bytes >= HEAD_BYTES || /<\/head[\s>]|<body[\s>]|<style[\s>]/i.test(text.slice(from))) break;
    }
  } catch {
    return { kind: 'failed' };
  } finally {
    await reader.cancel().catch(() => {});
  }
  // Up to its styles: what the page says of itself is before them.
  const styles = text.search(/<style[\s>]/i);
  return { kind: 'page', head: headOf(styles < 0 ? text : text.slice(0, styles)) };
}

/** What a share's page says for previews. */
export interface Preview {
  lang: Lang;
  kind?: 'project';
  /** The conversation's or project's title (none: the page of a shared conversation in general). */
  title?: string;
  description: string;
  /** The picture's address, and whether it is the page's own card. */
  image: string;
  ownCard: boolean;
  /** The share's link, and the viewer's address it leads to. */
  url: string;
  viewer: string;
  /** How long previews and browsers may keep it (seconds; 0: not at all). */
  maxAge: number;
}

/** The language a request's browser asks for first, as the viewer takes it. */
function askedLang(request: Request): Lang {
  return langOf(request.headers.get('Accept-Language')?.split(',')[0]?.split(';')[0]);
}

/** The preview of a share: from its page's head when it is Harness Relay's, else in general. */
export function previewOf(gist: SharedGist, read: Read | undefined, link: string, request: Request): Preview {
  const viewer = shareViewerUrl(gist.owner, gist.id);
  const general = (lang: Lang, maxAge = 300): Preview => ({
    lang,
    description: LINK_WORDS[lang].about(gist.owner),
    image: siteCard(lang),
    ownCard: false,
    url: link,
    viewer,
    maxAge,
  });
  if (!read) return general(askedLang(request));
  // Not under that owner: gone, or its owner renamed (GitHub's raw files answer 404 for the old name), which
  // the viewer finds through GitHub's API; it says which. Kept a minute only, as either can change.
  if (read.kind === 'notFound') return general(askedLang(request), 60);
  if (read.kind === 'failed') return general(askedLang(request), 0);
  const head = read.head;
  const lang = langOf(head.lang || askedLang(request));
  // Only a page Harness Relay made lends its words: the viewer shows no other.
  if (!isSharedPage(head.generator)) return general(lang);
  const card = cardData(head) !== undefined;
  const project = head.kind === 'project';
  return {
    lang,
    ...(project ? { kind: 'project' as const } : {}),
    title: titleOf(head),
    description: descriptionOf(head) ?? (project ? LINK_WORDS[lang].projectAbout(gist.owner) : LINK_WORDS[lang].about(gist.owner)),
    image: card ? `${link}/card.png` : siteCard(lang),
    ownCard: card,
    url: link,
    viewer,
    maxAge: 300,
  };
}

/** The script that sends a reader on to the viewer: it reads the address from the page's link, so its text never changes. */
export const GO_ON = "location.replace(document.getElementById('open').href)";

/** The script's hash, for the page's Content-Security-Policy. */
let goOnHash: Promise<string> | undefined;
export function scriptHash(): Promise<string> {
  goOnHash ??= crypto.subtle.digest('SHA-256', new TextEncoder().encode(GO_ON)).then((d) => {
    const b = String.fromCharCode(...new Uint8Array(d));
    return `'sha256-${btoa(b)}'`;
  });
  return goOnHash;
}

/** The favicon's three dots (`site/favicon.svg`). */
const MARK =
  '<svg viewBox="0 0 32 32" width="40" height="40" aria-hidden="true"><circle cx="9" cy="16" r="6" fill="#d97757"/><circle cx="23" cy="10" r="5" fill="#10a37f"/><circle cx="23" cy="23" r="5" fill="#7c5cff"/></svg>';

/** The page: the tags previews read, and for a reader the way on to the viewer (`goOn`: the script that takes it). */
export function previewPage(p: Preview, goOn: boolean): string {
  const words = LINK_WORDS[p.lang];
  const project = p.kind === 'project';
  const title = p.title ?? (project ? words.projectTitle : words.title);
  const opening = project ? words.projectOpening(p.title) : words.opening(p.title);
  const openLabel = project ? words.projectOpen : words.open;
  const cardAlt = project ? words.projectCardAlt(title) : words.cardAlt(title);
  const e = escapeHtml;
  const meta = (attr: 'name' | 'property', key: string, value: string) => `<meta ${attr}="${key}" content="${e(value)}">`;
  return [
    '<!doctype html>',
    `<html lang="${p.lang}">`,
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // For those the link was given to: never in a search engine's results.
    '<meta name="robots" content="noindex, nofollow">',
    '<meta name="referrer" content="no-referrer">',
    `<title>${e(title)} · Harness Relay</title>`,
    meta('name', 'description', p.description),
    `<link rel="canonical" href="${e(p.url)}">`,
    meta('property', 'og:type', 'article'),
    meta('property', 'og:site_name', 'Harness Relay'),
    meta('property', 'og:title', title),
    meta('property', 'og:description', p.description),
    meta('property', 'og:url', p.url),
    meta('property', 'og:locale', p.lang === 'zh-TW' ? 'zh_TW' : 'en_US'),
    meta('property', 'og:image', p.image),
    meta('property', 'og:image:type', 'image/png'),
    meta('property', 'og:image:width', String(CARD_SIZE.width)),
    meta('property', 'og:image:height', String(CARD_SIZE.height)),
    meta('property', 'og:image:alt', p.ownCard ? cardAlt : words.siteAlt),
    meta('name', 'twitter:card', 'summary_large_image'),
    meta('name', 'twitter:title', title),
    meta('name', 'twitter:description', p.description),
    meta('name', 'twitter:image', p.image),
    '<meta name="theme-color" content="#ffffff" media="(prefers-color-scheme: light)">',
    '<meta name="theme-color" content="#212121" media="(prefers-color-scheme: dark)">',
    `<link rel="icon" href="${SITE}favicon.svg" type="image/svg+xml">`,
    '<style>',
    ':root{color-scheme:light dark;--bg:#fff;--text:#18181b;--muted:#71717a;--border:#e4e4e7}',
    '@media (prefers-color-scheme:dark){:root{--bg:#212121;--text:#ececec;--muted:#a1a1aa;--border:#3a3a3d}}',
    "body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;padding:24px 16px;box-sizing:border-box;background:var(--bg);color:var(--text);font-family:ui-sans-serif,-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang TC','Noto Sans TC','Microsoft JhengHei',sans-serif;text-align:center}",
    'p{max-width:34em;margin:0;font-size:15px;line-height:1.6;overflow-wrap:anywhere}',
    'a{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border:1px solid var(--border);border-radius:12px;color:var(--text);font-size:14px;font-weight:600;text-decoration:none}',
    'a:hover{border-color:var(--muted)}',
    '</style>',
    '</head>',
    '<body>',
    MARK,
    `<p>${e(opening)}</p>`,
    `<a id="open" href="${e(p.viewer)}">${e(openLabel)}</a>`,
    goOn ? `<script>${GO_ON}</script>` : '',
    '</body>',
    '</html>',
    '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Headers every answer has: no sniffing, no referrer, and not in a search engine. */
function baseHeaders(more: Record<string, string>): Headers {
  return new Headers({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    ...more,
  });
}

const text = (status: number, body: string, more: Record<string, string> = {}) =>
  new Response(body, {
    status,
    headers: baseHeaders({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...more }),
  });

export async function handle(request: Request, fetcher: Fetcher): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return text(405, 'Method not allowed\n', { Allow: 'GET, HEAD' });
  const url = new URL(request.url);
  const ask = askOf(url.pathname);
  if (!ask) return text(404, 'Not found\n');
  if (ask.kind === 'home')
    return new Response(null, { status: 302, headers: baseHeaders({ Location: SITE, 'Cache-Control': 'no-store' }) });
  const { gist } = ask;
  const read = gist.owner === undefined ? undefined : await readHead(gist as Required<SharedGist>, fetcher);
  const body = (b: BodyInit | null) => (request.method === 'HEAD' ? null : b);

  if (ask.kind === 'card') {
    const png = read?.kind === 'page' && isSharedPage(read.head.generator) ? cardOf(read.head) : undefined;
    if (!png) return text(read?.kind === 'failed' ? 503 : 404, read?.kind === 'failed' ? 'Unavailable\n' : 'Not found\n');
    return new Response(body(png), {
      status: 200,
      headers: baseHeaders({
        'Content-Type': 'image/png',
        'Content-Length': String(png.byteLength),
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'public, max-age=86400',
        // Any page may show it (a preview is often drawn by a page of the app that fetched it).
        'Access-Control-Allow-Origin': '*',
      }),
    });
  }

  // The link as it is canonically written, on whichever host this runs (share.harnessrelay.app).
  const link = `${url.origin}/${gist.owner === undefined ? '' : `${encodeURIComponent(gist.owner)}/`}${encodeURIComponent(gist.id)}`;
  const preview = previewOf(gist, read, link, request);
  const goOn = !PREVIEW_AGENT.test(request.headers.get('User-Agent') ?? '');
  const html = previewPage(preview, goOn);
  return new Response(body(html), {
    status: 200,
    headers: baseHeaders({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src ${await scriptHash()}; style-src 'unsafe-inline'; img-src ${SITE}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      'Cache-Control': preview.maxAge ? `public, max-age=${preview.maxAge}` : 'no-store',
      // A preview fetcher gets the page without the script.
      Vary: 'User-Agent, Accept-Language',
    }),
  });
}

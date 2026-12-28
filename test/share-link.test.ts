import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  askOf,
  cardData,
  cardOf,
  CARD_MAX_BYTES,
  decodeEntities,
  GO_ON,
  handle,
  HEAD_BYTES,
  headOf,
  LINK_WORDS,
  PREVIEW_AGENT,
  readHead,
  siteCard,
  titleOf,
  descriptionOf,
  type Fetcher,
} from '../share-link/link';
import * as entry from '../share-link/worker';
import { cardUrl as siteCardUrl, stampShareLinks } from '../scripts/social-cards';
import { SHARE_LINK_URL, shareLinkUrl, shareViewerUrl } from '../src/shared/share';
import { SHARE_CARD_PREFIX, shareDocument } from '../src/web/share';

// Harness Relay's share links (share-link/link.ts, a Cloudflare Worker at share.harnessrelay.app): what a
// path asks for, the start of a gist's page they read (only a range of it, never following a redirect),
// what they take from it (only from a page Harness Relay made, as shareDocument() writes it), the card they
// serve, and the page they answer with: Open Graph tags for link previews, and for a reader the way on to
// the viewer. The browser half (a reader sent on, and the card a browser drew) is in e2e/specs/share.spec.ts.

const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const OWNER = 'cyyeh';
const LINK = shareLinkUrl(OWNER, ID);
const RAW = `https://gist.githubusercontent.com/${OWNER}/${ID}/raw/index.html`;
const APPLE =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_11_1) AppleWebKit/601.2.4 (KHTML, like Gecko) Version/9.0.1 Safari/601.2.4 facebookexternalhit/1.1 Facebot Twitterbot/1.0';
const SAFARI = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

/** The start of a PNG of `width`×`height`: its signature and IHDR (as much as the links read of it), then `rest` bytes. */
function png(width = 1200, height = 630, rest = 64): Buffer {
  const head = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head, 0);
  head.writeUInt32BE(13, 8);
  head.write('IHDR', 12, 'latin1');
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.alloc(rest, 7)]);
}
const CARD = png();
const cardUrl = (bytes: Buffer = CARD) => `${SHARE_CARD_PREFIX}${bytes.toString('base64')}`;

/** A page as the app shares it (shareDocument()), its styles long, as the app's are. */
function page(o: { lang?: string; title?: string; description?: string; card?: string } = {}): string {
  return shareDocument({
    lang: o.lang ?? 'zh-TW',
    title: o.title ?? '巴菲特投資與人生之道',
    css: `.x { color: red; }\n${'/* the app’s styles */\n'.repeat(5000)}`,
    body: '<p>Hello</p>',
    description: o.description ?? 'Claude Code、Codex 回答：請整理巴菲特的投資哲學',
    card: o.card ?? cardUrl(),
  });
}

/** GitHub's raw files holding `html` at RAW (a 404 elsewhere), served in the range asked for; records what it was asked. */
function github(html: string | ((url: string) => Response | Promise<Response>)) {
  const asked: { url: string; init: RequestInit }[] = [];
  const fetcher: Fetcher = async (url, init) => {
    asked.push({ url, init });
    if (typeof html === 'function') return html(url);
    if (url !== RAW) return new Response('404: Not Found', { status: 404 });
    const data = Buffer.from(html);
    const range = /^bytes=0-(\d+)$/.exec(new Headers(init.headers).get('Range') ?? '');
    const part = range ? data.subarray(0, Number(range[1]) + 1) : data;
    // In small pieces, as a network gives them.
    const pieces = Array.from({ length: Math.ceil(part.length / 4096) }, (_, i) => part.subarray(i * 4096, (i + 1) * 4096));
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent < pieces.length) c.enqueue(new Uint8Array(pieces[sent++]!));
        else c.close();
      },
    });
    return new Response(body, { status: range ? 206 : 200, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  };
  return { fetcher, asked };
}

const get = (url: string, o: { ua?: string; lang?: string; method?: string } = {}) =>
  new Request(url, {
    method: o.method ?? 'GET',
    headers: { 'User-Agent': o.ua ?? SAFARI, ...(o.lang ? { 'Accept-Language': o.lang } : {}) },
  });
/** A script element's start tag, in any case and with any attributes; and the whole element, its text the group. */
const SCRIPT_TAG = /<script\b[^>]*>/i;
const SCRIPT = /<script\b[^>]*>([\s\S]*?)<\/script[^>]*>/gi;

/** A tag's content, as a preview reads it (its entities decoded). */
const meta = (html: string, key: string) => {
  const found = new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`).exec(html)?.[1];
  return found === undefined ? undefined : decodeEntities(found);
};

describe('the share links’ address', () => {
  it('is where the app links shares, and where the Worker is deployed, alone', () => {
    expect(SHARE_LINK_URL).toBe('https://share.harnessrelay.app/');
    const toml = readFileSync(new URL('../share-link/wrangler.toml', import.meta.url), 'utf8');
    expect(toml).toContain(`routes = [{ pattern = "${new URL(SHARE_LINK_URL).host}", custom_domain = true }]`);
    expect(toml).toMatch(/^workers_dev = false$/m);
    expect(toml).toMatch(/^main = "worker.ts"$/m);
  });

  it('uses project wording for Open Graph tags and redirect page when <meta name="share-kind" content="project"> is set', async () => {
    const projectHtml = shareDocument({
      kind: 'project',
      lang: 'zh-TW',
      title: '發佈準備專案',
      css: '.x{color:red}',
      body: '<p>Project hub</p>',
      description: '已完成 2/3 個任務 · Claude Code、Codex · 準備下週發佈',
      card: cardUrl(),
    });
    const gh = github(projectHtml);
    const res = await handle(get(LINK, { ua: APPLE }), gh.fetcher);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(meta(html, 'og:title')).toBe('發佈準備專案');
    expect(meta(html, 'og:description')).toBe('已完成 2/3 個任務 · Claude Code、Codex · 準備下週發佈');
    expect(meta(html, 'og:image:alt')).toBe('「發佈準備專案」，從 Harness Relay 分享的專案');
    expect(html).toContain('打開分享的專案');
    expect(html).not.toMatch(SCRIPT_TAG);
  });

  it('keeps no logs of the gists it is asked for', () => {
    const toml = readFileSync(new URL('../share-link/wrangler.toml', import.meta.url), 'utf8');
    expect(toml).toMatch(/\[observability\]\nenabled = false/);
  });

  it('has one entry point, its handler: the Workers runtime takes every export of it for one', () => {
    expect(Object.keys(entry)).toEqual(['default']);
    expect(typeof entry.default.fetch).toBe('function');
  });
});

describe('what a path asks for', () => {
  it("is a share's page by its gist's owner and id, or its id alone, or that page's card", () => {
    expect(askOf(`/${OWNER}/${ID}`)).toEqual({ kind: 'page', gist: { owner: OWNER, id: ID } });
    expect(askOf(`/${OWNER}/${ID}/`)).toEqual({ kind: 'page', gist: { owner: OWNER, id: ID } });
    expect(askOf(`/${ID}/`)).toEqual({ kind: 'page', gist: { id: ID } });
    expect(askOf(`/${ID}`)).toEqual({ kind: 'page', gist: { id: ID } });
    expect(askOf(`/${OWNER}/${ID}/card.png`)).toEqual({ kind: 'card', gist: { owner: OWNER, id: ID } });
    expect(askOf('/')).toEqual({ kind: 'home' });
  });

  it('is nothing for any other path: no card without an owner, no other file, nothing that is not a gist', () => {
    for (const path of [
      '',
      '/favicon.ico',
      `/${ID}/card.png`,
      `/${OWNER}/${ID}/index.html`,
      `/${OWNER}/${ID}/card.png/x`,
      `/a/${OWNER}/${ID}`,
      `/${OWNER}/${ID.toUpperCase()}`,
      `/${OWNER}/a1b2c3`,
      `/../${ID}`,
      `/${OWNER}%2F${ID}`,
      `/-x/${ID}`,
    ])
      expect(askOf(path), path).toBeUndefined();
  });
});

describe("the website's card", () => {
  it('is named by its version, the digest of the picture the pages name, which scripts/social-cards.ts writes here too', () => {
    expect(siteCard('en')).toBe(siteCardUrl('en'));
    expect(siteCard('zh-TW')).toBe(siteCardUrl('zh-TW'));
    const dir = mkdtempSync(join(tmpdir(), 'share-link-'));
    try {
      const file = join(dir, 'link.ts');
      const code =
        "// SITE_CARD_VERSIONS\nexport const SITE_CARD_VERSIONS: Record<Lang, string> = { en: 'c489e6c624', 'zh-TW': '958f0c0958' };\n";
      writeFileSync(file, code);
      expect(stampShareLinks('zh-TW', 'https://harnessrelay.app/assets/media/og-zh-TW.png?v=0123456789', file)).toBe(true);
      expect(stampShareLinks('en', 'https://harnessrelay.app/assets/media/og-en.png?v=abcdef0123', file)).toBe(true);
      expect(readFileSync(file, 'utf8')).toBe(code.replace('c489e6c624', 'abcdef0123').replace('958f0c0958', '0123456789'));
      expect(stampShareLinks('en', 'https://harnessrelay.app/assets/media/og-en.png?v=abcdef0123', file)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the start of a shared page', () => {
  it('says its language, that Harness Relay made it, its title, description and card, as the app writes them', () => {
    const head = headOf(page({ title: 'A "quoted" <title> & more', description: 'Codex answered: is 1 < 2 & "so"?' }));
    expect(head).toEqual({
      lang: 'zh-TW',
      generator: 'Harness Relay',
      title: 'A "quoted" <title> & more · Harness Relay',
      description: 'Codex answered: is 1 < 2 & "so"?',
      card: cardUrl(),
    });
    expect(titleOf(head)).toBe('A "quoted" <title> & more');
  });

  it('is read in one pass, whatever a gist holds: tags that never end, titles that never close, a title of the whole page', () => {
    const size = HEAD_BYTES;
    for (const hostile of [
      '<meta'.repeat(size / 5),
      '<html'.repeat(size / 5),
      '<title>'.repeat(size / 7),
      '<meta a="'.repeat(size / 9),
      `<meta ${'a="b" '.repeat(size / 6)}`,
      `<title>${'字'.repeat(size / 3)}`,
      `<title>${'&amp;'.repeat(size / 5)}</title>`,
      `<meta name="description" content="${'x '.repeat(size / 2)}">`,
    ]) {
      const started = performance.now();
      const head = headOf(hostile);
      titleOf(head);
      descriptionOf(head);
      expect(performance.now() - started, hostile.slice(0, 12)).toBeLessThan(1500);
    }
    // What is read of a title or a description is bounded before it is measured as a reader counts.
    expect(titleOf({ title: `${'字'.repeat(HEAD_BYTES)} · Harness Relay` })).toBe(`${'字'.repeat(199)}…`);
  });

  it('is read only before the page’s body: a <meta> in a reply is not the page’s', () => {
    const html = '<html lang="en"><head><title>T</title></head><body><meta name="description" content="from a reply"></body>';
    expect(headOf(html)).toEqual({ lang: 'en', title: 'T' });
  });

  it('takes a title without the name Harness Relay adds, on one line, and none when there is nothing else', () => {
    expect(titleOf({ title: '  Plan\n the   store · Harness Relay' })).toBe('Plan the store');
    expect(titleOf({ title: ' · Harness Relay' })).toBeUndefined();
    expect(titleOf({ title: 'Harness Relay' })).toBe('Harness Relay');
    expect(titleOf({})).toBeUndefined();
    expect(titleOf({ title: `${'字'.repeat(300)} · Harness Relay` })).toBe(`${'字'.repeat(199)}…`);
  });

  it('decodes the entities a page writes, and numbers, never into a surrogate or nothing', () => {
    expect(decodeEntities('&amp;&lt;&gt;&quot;&#39;&apos;&#x5DF4;&#24052;&unknown;')).toBe("&<>\"''巴巴&unknown;");
    expect(decodeEntities('&#xD800;&#0;&#x110000;')).toBe('���');
  });
});

describe('the card', () => {
  it('is a PNG of 1200×630 the page holds as base64', () => {
    expect(Buffer.from(cardOf({ card: cardUrl() })!)).toEqual(CARD);
    expect(cardData({ card: cardUrl() })).toBe(CARD.toString('base64'));
  });

  it('is told from its first bytes for a preview, and decoded whole only for its own address', () => {
    // The same size and signature, then bytes that are base64 but do not decode (padding inside): the page
    // names it, and its address refuses it.
    const start = CARD.toString('base64').slice(0, 44);
    const broken = { card: `${SHARE_CARD_PREFIX}${start}AAAA=AAA` };
    expect(cardData({ card: `${SHARE_CARD_PREFIX}${start}` })).toBe(start);
    expect(cardData(broken)).toBeUndefined();
  });

  it('is nothing else: another type, size or file, not base64, too large', () => {
    for (const card of [
      undefined,
      'data:image/jpeg;base64,' + CARD.toString('base64'),
      'https://example.com/card.png',
      cardUrl(png(1200, 600)),
      cardUrl(png(630, 1200)),
      cardUrl(Buffer.concat([Buffer.from('GIF89a'), CARD.subarray(6)])),
      cardUrl(png(1200, 630, CARD_MAX_BYTES)),
      `${SHARE_CARD_PREFIX}not base64!`,
      `${SHARE_CARD_PREFIX}${CARD.toString('base64')}"><script>`,
      SHARE_CARD_PREFIX,
    ])
      expect(cardOf({ card }), String(card).slice(0, 40)).toBeUndefined();
  });
});

describe('reading a gist', () => {
  it('asks GitHub’s raw files for the start of the page alone, follows no redirect, and stops at its styles', async () => {
    const { fetcher, asked } = github(page());
    const read = await readHead({ owner: OWNER, id: ID }, fetcher);
    expect(read).toEqual({
      kind: 'page',
      head: expect.objectContaining({ title: '巴菲特投資與人生之道 · Harness Relay', card: cardUrl() }),
    });
    expect(asked.map((a) => a.url)).toEqual([RAW]);
    expect(new Headers(asked[0]!.init.headers).get('Range')).toBe(`bytes=0-${HEAD_BYTES - 1}`);
    expect(asked[0]!.init.redirect).toBe('manual');
    expect(asked[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('says a gist that is not there apart from GitHub failing, out of reach, or sending it elsewhere', async () => {
    expect(await readHead({ owner: 'someone', id: ID }, github(page()).fetcher)).toEqual({ kind: 'notFound' });
    for (const answer of [
      () => new Response('down', { status: 503 }),
      () => new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }),
      () => Promise.reject(new TypeError('fetch failed')),
    ])
      expect(await readHead({ owner: OWNER, id: ID }, github(answer).fetcher)).toEqual({ kind: 'failed' });
  });

  it('reads no further than HEAD_BYTES, however long a head is', async () => {
    const html = `<html lang="en"><head><title>T</title><meta name="description" content="${'x'.repeat(HEAD_BYTES)}">`;
    const read = await readHead({ owner: OWNER, id: ID }, github(() => new Response(html)).fetcher);
    expect(read).toEqual({ kind: 'page', head: { lang: 'en', title: 'T' } });
  });
});

describe('a share link’s page', () => {
  it('gives a link preview the conversation’s title, description and card, and no script to take it elsewhere', async () => {
    const { fetcher } = github(page());
    const res = await handle(get(LINK, { ua: APPLE }), fetcher);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(res.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(res.headers.get('vary')).toBe('User-Agent, Accept-Language');
    const html = await res.text();
    expect(html).toContain('<html lang="zh-TW">');
    expect(html).toContain('<title>巴菲特投資與人生之道 · Harness Relay</title>');
    expect(meta(html, 'og:title')).toBe('巴菲特投資與人生之道');
    expect(meta(html, 'og:description')).toBe('Claude Code、Codex 回答：請整理巴菲特的投資哲學');
    expect(meta(html, 'description')).toBe('Claude Code、Codex 回答：請整理巴菲特的投資哲學');
    expect(meta(html, 'og:site_name')).toBe('Harness Relay');
    expect(meta(html, 'og:url')).toBe(LINK);
    expect(meta(html, 'og:locale')).toBe('zh_TW');
    expect(meta(html, 'og:image')).toBe(`${LINK}/card.png`);
    expect(meta(html, 'og:image:width')).toBe('1200');
    expect(meta(html, 'og:image:height')).toBe('630');
    expect(meta(html, 'twitter:card')).toBe('summary_large_image');
    expect(meta(html, 'twitter:title')).toBe('巴菲特投資與人生之道');
    expect(meta(html, 'robots')).toBe('noindex, nofollow');
    expect(html).toContain(`<link rel="canonical" href="${LINK}">`);
    expect(html).not.toMatch(SCRIPT_TAG);
    // A link to the viewer all the same, for a fetcher that follows it.
    expect(html).toContain(`<a id="open" href="${shareViewerUrl(OWNER, ID)}">打開分享的對話</a>`);
  });

  it('sends a reader on to the viewer with its one script, which its policy allows by its hash alone', async () => {
    const res = await handle(get(LINK), github(page()).fetcher);
    const html = await res.text();
    expect([...html.matchAll(SCRIPT)].map((m) => m[1])).toEqual([GO_ON]);
    expect(html.indexOf('id="open"')).toBeLessThan(html.indexOf('<script>'));
    const hash = createHash('sha256').update(GO_ON).digest('base64');
    expect(res.headers.get('content-security-policy')).toBe(
      `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; img-src https://harnessrelay.app/; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    );
    expect(res.headers.get('cache-control')).toBe('public, max-age=300');
    expect(html).toContain('<p>正在打開「巴菲特投資與人生之道」…</p>');
  });

  it('knows the link preview fetchers that may run scripts, and no browser for one', () => {
    for (const ua of [
      APPLE,
      'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)',
      'Discordbot/2.0',
      'TelegramBot (like TwitterBot)',
      'WhatsApp/2.23.20.0',
      'LinkedInBot/1.0',
      'Mozilla/5.0 (compatible; Googlebot/2.1)',
      'SkypeUriPreview Preview/0.5',
      'facebookexternalhit/1.1;line-poker/1.0',
      'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)',
      'Twitterbot/1.0',
      'Mozilla/5.0 (compatible; YandexBot/3.0)',
    ])
      expect(PREVIEW_AGENT.test(ua), ua).toBe(true);
    for (const ua of [
      SAFARI,
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Line/14.0.0',
      'Mozilla/5.0 (Linux; Android 14; CUBOT_X30) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
      // A phone whose name has "bot" as a word of it.
      'Mozilla/5.0 (Linux; Android 13; CUBOT X50 Build/TP1A) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
      'Mozilla/5.0 (Linux; Android 12; CUBOT KINGKONG 7) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36',
    ])
      expect(PREVIEW_AGENT.test(ua), ua).toBe(false);
  });

  it('escapes what a page says, wherever it goes', async () => {
    const hostile = '"><script>alert(1)</script><SCRIPT>alert(3)</SCRIPT><img src=x onerror=alert(2)>';
    const html = await (await handle(get(LINK), github(page({ title: hostile, description: hostile })).fetcher)).text();
    expect(html).not.toMatch(/<script>alert/i);
    expect(html).not.toContain('<img');
    expect(meta(html, 'og:title')).toBe(hostile);
    expect(meta(html, 'og:description')).toBe(hostile);
    expect(html.match(new RegExp(SCRIPT_TAG, 'gi'))).toHaveLength(1);
  });

  it('speaks the page’s language, and shows the website’s card for a page without one of its own (shared before cards)', async () => {
    const before = page({ lang: 'en', title: 'Pelican facts' }).replace(/<meta name="(?:description|share-card)"[^>]*>\n/g, '');
    const html = await (await handle(get(LINK, { ua: APPLE }), github(before).fetcher)).text();
    expect(html).toContain('<html lang="en">');
    expect(meta(html, 'og:title')).toBe('Pelican facts');
    expect(meta(html, 'og:description')).toBe(LINK_WORDS.en.about(OWNER));
    expect(meta(html, 'og:locale')).toBe('en_US');
    expect(meta(html, 'og:image')).toBe(siteCard('en'));
    expect(meta(html, 'og:image:alt')).toBe(LINK_WORDS.en.siteAlt);
  });

  it('lends nothing of a gist Harness Relay did not share: the page of a shared conversation in general', async () => {
    const other = page({ title: 'Your account is suspended' }).replace('content="Harness Relay"', 'content="Someone"');
    const res = await handle(get(LINK, { ua: APPLE, lang: 'zh-TW,zh;q=0.9' }), github(other).fetcher);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).not.toContain('suspended');
    expect(html).not.toContain('Claude Code、Codex');
    expect(meta(html, 'og:title')).toBe('分享的對話');
    expect(meta(html, 'og:description')).toBe(LINK_WORDS['zh-TW'].about(OWNER));
    expect(meta(html, 'og:image')).toBe(siteCard('zh-TW'));
  });

  it('says nothing of a gist not under that owner (gone, or its owner renamed: the viewer finds which), kept a minute, and of a GitHub that fails, not kept', async () => {
    const missing = await handle(get(shareLinkUrl('someone', ID)), github(page()).fetcher);
    expect(missing.status).toBe(200);
    const html = await missing.text();
    expect(meta(html, 'og:title')).toBe(LINK_WORDS.en.title);
    expect(meta(html, 'og:description')).toBe(LINK_WORDS.en.about('someone'));
    expect(meta(html, 'og:image')).toBe(siteCard('en'));
    // The viewer reads GitHub's API for a renamed owner, and says when a share is gone.
    expect(html).toContain(`<a id="open" href="${shareViewerUrl('someone', ID)}">`);
    expect(missing.headers.get('cache-control')).toBe('public, max-age=60');

    const failing = await handle(get(LINK, { lang: 'zh-TW' }), github(() => new Response('down', { status: 502 })).fetcher);
    expect(failing.status).toBe(200);
    expect(failing.headers.get('cache-control')).toBe('no-store');
    expect(meta(await failing.text(), 'og:title')).toBe('分享的對話');
  });

  it('asks GitHub nothing for a link without the gist’s owner: the viewer finds it', async () => {
    const { fetcher, asked } = github(page());
    const res = await handle(get(shareLinkUrl(undefined, ID)), fetcher);
    expect(res.status).toBe(200);
    expect(asked).toEqual([]);
    expect(await res.text()).toContain(`<a id="open" href="${shareViewerUrl(undefined, ID)}">`);
  });

  it('answers a HEAD without a body, nothing but GET and HEAD, and sends its own address to the website', async () => {
    const head = await handle(get(LINK, { method: 'HEAD' }), github(page()).fetcher);
    expect(head.status).toBe(200);
    expect(head.body).toBeNull();
    const post = await handle(get(LINK, { method: 'POST' }), github(page()).fetcher);
    expect([post.status, post.headers.get('allow')]).toEqual([405, 'GET, HEAD']);
    const home = await handle(get(SHARE_LINK_URL), github(page()).fetcher);
    expect([home.status, home.headers.get('location')]).toEqual([302, 'https://harnessrelay.app/']);
    expect((await handle(get(`${SHARE_LINK_URL}robots.txt`), github(page()).fetcher)).status).toBe(404);
  });
});

describe('a share link’s card', () => {
  it('is the PNG the page holds, for any page to show, kept a day', async () => {
    const res = await handle(get(`${LINK}/card.png`, { ua: APPLE }), github(page()).fetcher);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('content-length')).toBe(String(CARD.length));
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(CARD);
  });

  it('is not there for a page without one, a gist Harness Relay did not share, or none; unavailable while GitHub fails', async () => {
    const without = page().replace(/<meta name="share-card"[^>]*>\n/, '');
    expect((await handle(get(`${LINK}/card.png`), github(without).fetcher)).status).toBe(404);
    const other = page().replace('content="Harness Relay"', 'content="Someone"');
    expect((await handle(get(`${LINK}/card.png`), github(other).fetcher)).status).toBe(404);
    expect((await handle(get(`${shareLinkUrl('someone', ID)}/card.png`), github(page()).fetcher)).status).toBe(404);
    expect((await handle(get(`${LINK}/card.png`), github(() => new Response('', { status: 500 })).fetcher)).status).toBe(503);
  });
});

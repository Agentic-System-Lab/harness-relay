import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  API_HOST,
  apiUrl,
  dropRetired,
  failureOf,
  GENERATOR,
  gistOf,
  gistPage,
  isSharedPage,
  langOf,
  linkPlan,
  pageFromApi,
  rawUrl,
  RAW_HOST,
  readPage,
  RETIRED,
  sanitizeLinks,
  SHARE_FILE,
  WORDS,
} from '../site/assets/share.js';
import { parseGistUrl, SHARE_FILE as SERVER_SHARE_FILE } from '../src/server/share';
import { gistOfLink, gistOfPath, SHARE_LINK_URL, SHARE_VIEWER_URL, shareLinkOf, shareLinkUrl, shareViewerUrl } from '../src/shared/share';
import { cardUrl as siteCardUrl } from '../scripts/social-cards';
import { HARNESS_RELAY_URL, shareDocument, shareInfoBar } from '../src/web/share';
import { SITE, VIEWER_FILE } from './site-pages';

// The viewer of a shared conversation on the website (site/share/, site/assets/share.js): the address the
// server gives a share and the gist the viewer reads from it, the raw file it reads (GitHub's API, which a
// browser may ask only 60 times an hour, only when the raw files cannot say where the gist is), the pages it
// shows (Harness Relay's alone), its links, its words in both languages, and the page itself: its policy,
// and the frame that runs nothing the gist holds. The browser half is tried in e2e/specs/share.spec.ts.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));
const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe("the viewer's address", () => {
  it('is the share/ page of the website the app links to', () => {
    expect(SHARE_VIEWER_URL).toBe(`${SITE}share/`);
    expect(SHARE_VIEWER_URL).toBe(`${HARNESS_RELAY_URL}share/`);
    expect(VIEWER_FILE).toBe('site/share/index.html');
    expect(exists(VIEWER_FILE)).toBe(true);
  });

  it('names the gist after its #, which the viewer reads back as the server wrote it into the share link that leads there', () => {
    const url = shareViewerUrl('some-one', ID);
    expect(url).toBe(`${SHARE_VIEWER_URL}#some-one/${ID}`);
    expect(gistOf(new URL(url).hash)).toEqual({ owner: 'some-one', id: ID });
    // From what gh prints, through the server's own parsing: the share link, whose path names the gist the
    // viewer reads (share-link/link.ts sends a reader there).
    const link = parseGistUrl(`✓ Created secret gist index.html\nhttps://gist.github.com/Some-One42/${ID}\n`)!;
    expect(link.url).toBe(`${SHARE_LINK_URL}Some-One42/${ID}`);
    const gist = gistOfLink(link.url)!;
    expect(gistOf(new URL(shareViewerUrl(gist.owner, gist.id)).hash)).toEqual({ owner: 'Some-One42', id: ID });
  });

  it('names the gist by its id alone when gh printed no owner, which the viewer then asks GitHub for', () => {
    const url = shareViewerUrl(undefined, ID);
    expect(url).toBe(`${SHARE_VIEWER_URL}#${ID}`);
    expect(gistOf(new URL(url).hash)).toEqual({ id: ID });
    const link = parseGistUrl(`https://gist.github.com/${ID}`)!;
    expect(link.url).toBe(`${SHARE_LINK_URL}${ID}`);
    expect(gistOf(new URL(shareViewerUrl(gistOfLink(link.url)!.owner, ID)).hash)).toEqual({ id: ID });
  });

  it('takes a gist with or without the #, and a / after it', () => {
    expect(gistOf(`me/${ID}`)).toEqual({ owner: 'me', id: ID });
    expect(gistOf(`#me/${ID}/`)).toEqual({ owner: 'me', id: ID });
    expect(gistOf(`#m%65/${ID}`)).toEqual({ owner: 'me', id: ID });
  });

  it('names no gist for anything else', () => {
    for (const hash of [
      '',
      '#',
      `#me/${ID}/index.html`,
      `#/${ID}`,
      `#me/me/${ID}`,
      `#me/${ID.toUpperCase()}`,
      '#me/a1b2c3', // too short for a share's gist
      `#me_you/${ID}`,
      `#-me/${ID}`,
      `#${'a'.repeat(40)}/${ID}`,
      `#me%2Fyou/${ID}`,
      `#%E0%A4%A/${ID}`, // not a percent-encoding: decodeURIComponent throws
      `#../${ID}`,
    ]) {
      expect(gistOf(hash), hash).toBeUndefined();
    }
    expect(gistOf(undefined)).toBeUndefined();
    expect(gistOf(42)).toBeUndefined();
  });

  it('is read by the app and the share links as the viewer reads it (gistOfPath in src/shared/share.ts)', () => {
    for (const path of [`me/${ID}`, `m%65/${ID}`, ID, `Some-One42/${ID}`]) expect(gistOfPath(path), path).toEqual(gistOf(`#${path}`));
    for (const hash of ['', `me/${ID}/index.html`, `/${ID}`, `me/me/${ID}`, `me/${ID.toUpperCase()}`, 'me/a1b2c3', `me_you/${ID}`])
      expect(gistOfPath(hash), hash).toBeUndefined();
    for (const hash of [`-me/${ID}`, `${'a'.repeat(40)}/${ID}`, `me%2Fyou/${ID}`, `%E0%A4%A/${ID}`, `../${ID}`])
      expect([gistOfPath(hash), gistOf(`#${hash}`)], hash).toEqual([undefined, undefined]);
    // A `/` after it, as a person may write it.
    for (const path of [`me/${ID}/`, `${ID}/`]) expect(gistOfPath(path), path).toEqual(gistOf(`#${path}`));
    expect(gistOfPath(`me/${ID}//`)).toBeUndefined();
  });

  it('gives a link kept from before share links as its share link: the viewer’s, here or on github.io where it was before', () => {
    // The address the site had before, put together so that this file does not name it (test/site-address.test.ts).
    const before = `https://${['agentic-system-lab.github.io', 'harness-relay'].join('/')}/share/`;
    for (const viewer of [SHARE_VIEWER_URL, before]) {
      expect(shareLinkOf(`${viewer}#me/${ID}`), viewer).toBe(shareLinkUrl('me', ID));
      expect(shareLinkOf(`${viewer}#${ID}`), viewer).toBe(shareLinkUrl(undefined, ID));
      expect(shareLinkOf(`${viewer}#me/${ID}/`), viewer).toBe(shareLinkUrl('me', ID));
    }
    // Anything else stays as it is: a share link, another site's address, a viewer with no gist, not over https.
    for (const url of [
      shareLinkUrl('me', ID),
      `https://gistpreview.github.io/?${ID}`,
      `https://example.com/share/#me/${ID}`,
      `${SHARE_VIEWER_URL}#me/${ID}/index.html`,
      SHARE_VIEWER_URL,
      `http://harnessrelay.app/share/#me/${ID}`,
      `${SHARE_VIEWER_URL.replace('/share/', '/docs/')}#me/${ID}`,
      'not a link',
      '',
    ])
      expect(shareLinkOf(url), url).toBe(url);
  });
});

describe('what the viewer reads', () => {
  it("is the page's raw file on GitHub, by its owner and id, not GitHub's API", () => {
    expect(RAW_HOST).toBe('https://gist.githubusercontent.com/');
    expect(SHARE_FILE).toBe(SERVER_SHARE_FILE);
    expect(rawUrl({ owner: 'me', id: ID })).toBe(`https://gist.githubusercontent.com/me/${ID}/raw/index.html`);
    expect(rawUrl({ owner: 'me', id: ID })).not.toContain('api.github.com');
    expect(gistPage({ owner: 'me', id: ID })).toBe(`https://gist.github.com/me/${ID}`);
    expect(gistPage({ id: ID })).toBe(`https://gist.github.com/${ID}`);
  });

  it("finds a gist the raw files do not have under its owner (renamed since), or whose owner the link does not name, through GitHub's API", () => {
    expect(API_HOST).toBe('https://api.github.com/');
    expect(apiUrl(ID)).toBe(`https://api.github.com/gists/${ID}`);
    const raw = `https://gist.githubusercontent.com/New-Name/${ID}/raw/0123abcd/index.html`;
    const info = (o: { id?: string; owner?: unknown; raw?: unknown; file?: string } = {}) => ({
      id: o.id ?? ID,
      owner: o.owner === undefined ? { login: 'New-Name' } : o.owner,
      files: { [o.file ?? 'index.html']: { raw_url: o.raw === undefined ? raw : o.raw, content: '<p>cut off at 1 MB</p>' } },
    });
    expect(pageFromApi(info(), ID)).toEqual({ owner: 'New-Name', raw });
    // Its raw address, under that owner in any case, and nothing else.
    expect(pageFromApi(info({ raw: raw.replace('New-Name', 'new-name') }), ID)?.owner).toBe('New-Name');
    for (const bad of [
      info({ id: 'f'.repeat(32) }),
      info({ file: 'other.html' }),
      info({ raw: raw.replace('gist.githubusercontent.com', 'evil.example') }),
      info({ raw: raw.replace('https:', 'http:') }),
      info({ raw: raw.replace('New-Name', 'someone-else') }),
      info({ raw: raw.replace(ID, 'f'.repeat(32)) }),
      info({ raw: 'not a url' }),
      info({ raw: 42 }),
      info({ owner: { login: 'not a name' } }),
      info({ owner: null }),
    ]) {
      expect(pageFromApi(bad, ID), JSON.stringify(bad)).toBeUndefined();
    }
    expect(pageFromApi(null, ID)).toBeUndefined();
    expect(pageFromApi('{}', ID)).toBeUndefined();
  });

  describe('reading a gist', () => {
    const RAW = `https://gist.githubusercontent.com/New-Name/${ID}/raw/0a1b2c/index.html`;
    /** GitHub stood in for: each address's status (and body), or a failure to reach it; what was asked. */
    function github(answers: Record<string, number | 'unreachable'>) {
      const asked: string[] = [];
      const get = async (url: string) => {
        asked.push(url);
        const answer = answers[url] ?? 404;
        if (answer === 'unreachable') throw new TypeError('Failed to fetch');
        const body = url.startsWith(API_HOST)
          ? JSON.stringify({ id: ID, owner: { login: 'New-Name' }, files: { 'index.html': { raw_url: RAW } } })
          : `<p>${url}</p>`;
        return { status: answer, text: async () => body, json: async () => JSON.parse(body) as unknown };
      };
      return { get, asked };
    }
    const raw = (owner: string) => rawUrl({ owner, id: ID });

    it('reads the raw file under its owner, and asks the API nothing', async () => {
      const gh = github({ [raw('me')]: 200 });
      expect(await readPage({ owner: 'me', id: ID }, gh.get)).toEqual({ gist: { owner: 'me', id: ID }, html: `<p>${raw('me')}</p>` });
      expect(gh.asked).toEqual([raw('me')]);
    });

    it('finds it through the API when the raw files have none under that owner, or the link names none', async () => {
      for (const gist of [{ owner: 'old-name', id: ID }, { id: ID }]) {
        const gh = github({ [apiUrl(ID)]: 200, [RAW]: 200 });
        expect(await readPage(gist, gh.get)).toEqual({ gist: { owner: 'New-Name', id: ID }, html: `<p>${RAW}</p>` });
        expect(gh.asked).toEqual([...(gist.owner ? [raw('old-name')] : []), apiUrl(ID), RAW]);
      }
    });

    it('says it is not found when neither has it, whatever the API cannot say', async () => {
      for (const api of [404, 403, 'unreachable'] as const) {
        expect(await readPage({ owner: 'me', id: ID }, github({ [apiUrl(ID)]: api }).get), String(api)).toEqual({
          failure: { kind: 'notFound' },
        });
      }
    });

    it('says what GitHub answered otherwise, and throws when it cannot be reached', async () => {
      const down = github({ [raw('me')]: 503 });
      expect(await readPage({ owner: 'me', id: ID }, down.get)).toEqual({
        failure: { kind: 'failed', detail: 'HTTP 503' },
        gist: { owner: 'me', id: ID },
      });
      expect(down.asked).toEqual([raw('me')]);
      // The id alone, and the API at its limit: only it could have said.
      expect(await readPage({ id: ID }, github({ [apiUrl(ID)]: 403 }).get)).toEqual({ failure: { kind: 'failed', detail: 'HTTP 403' } });
      await expect(readPage({ owner: 'me', id: ID }, github({ [raw('me')]: 'unreachable' }).get)).rejects.toThrow('Failed to fetch');
      await expect(readPage({ id: ID }, github({ [apiUrl(ID)]: 'unreachable' }).get)).rejects.toThrow('Failed to fetch');
    });
  });

  it('shows only a page Harness Relay shared, as every page it shares says', () => {
    expect(isSharedPage(GENERATOR)).toBe(true);
    for (const other of [undefined, null, '', 'harness relay', 'Harness Relay 2', 'Other'])
      expect(isSharedPage(other), String(other)).toBe(false);
    const made = shareDocument({ lang: 'en', title: 'Plan', css: '', body: '<p>hi</p>' });
    expect(made).toContain(`<meta name="generator" content="${GENERATOR}">`);
  });

  it('says a gist that is not there apart from one GitHub could not give', () => {
    expect(failureOf(200)).toBeUndefined();
    expect(failureOf(404)).toEqual({ kind: 'notFound' });
    expect(failureOf(403)).toEqual({ kind: 'failed', detail: 'HTTP 403' });
    expect(failureOf(503)).toEqual({ kind: 'failed', detail: 'HTTP 503' });
  });

  it("points the page's own links at its frame, rewrites strictly validated same-gist project subpages to top, opens safe external links in a new tab, and blocks unsafe schemes", () => {
    expect(linkPlan('#quote-1-0')).toEqual({ href: 'about:srcdoc#quote-1-0' });
    expect(linkPlan('#')).toEqual({ href: 'about:srcdoc#' });
    const out = { target: '_blank', rel: 'noopener noreferrer' };
    expect(linkPlan('https://gist.githubusercontent.com/me/x/raw/a.pdf')).toEqual({
      href: 'https://gist.githubusercontent.com/me/x/raw/a.pdf',
      ...out,
    });
    expect(linkPlan('https://example.com/#top')).toEqual({ href: 'https://example.com/#top', ...out });
    expect(linkPlan('mailto:hi@example.com')).toEqual({ href: 'mailto:hi@example.com', ...out });
    // Same-gist project subpages navigate top window cleanly inside the viewer.
    const gist = { owner: 'me', id: ID };
    const base = 'https://harnessrelay.app/share/';
    expect(linkPlan('relay-share-page:task-1.html', gist, base)).toEqual({
      href: `${base}#me/${ID}/task-1.html`,
      target: '_top',
    });
    expect(linkPlan('relay-share-page:task-2.html#msg-abc', gist, base)).toEqual({
      href: `${base}#me/${ID}/task-2.html/msg-abc`,
      target: '_top',
    });
    expect(linkPlan('relay-share-page:index.html', gist, base)).toEqual({
      href: `${base}#me/${ID}`,
      target: '_top',
    });
    // Unsafe schemes and malformed/unwhitelisted project page targets are strictly blocked.
    for (const bad of [
      '',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'relay-share-page:task-0.html',
      'relay-share-page:../other.html',
      'relay-share-page:evil.html',
      'relay-share-page:index.html#board',
      'relay-share-page:task-1.html#bad/anchor',
    ]) {
      expect(linkPlan(bad, gist, base), bad).toEqual({ blocked: true });
    }
    // Without a gist context, relay-share-page: is also blocked.
    expect(linkPlan('relay-share-page:task-1.html')).toEqual({ blocked: true });
    expect(linkPlan(null)).toBeUndefined();
  });

  it('sanitizeLinks strips <base> and rewrites SVG xlink:href, dual-href, and <area> links so top-navigation cannot be bypassed', () => {
    const XLINK_NS = 'http://www.w3.org/1999/xlink';
    const gist = { owner: 'me', id: ID };
    const baseUrl = 'https://harnessrelay.app/share/';
    interface FakeEl {
      tag: string;
      attrs: Map<string, string>;
      nsAttrs: Map<string, string>;
      removed: boolean;
      remove(): void;
      getAttribute(n: string): string | null;
      getAttributeNS(ns: string, n: string): string | null;
      setAttribute(n: string, v: string): void;
      removeAttribute(n: string): void;
      removeAttributeNS(ns: string, n: string): void;
    }
    const makeEl = (tag: string, attrs: Record<string, string> = {}, xlinkHref?: string): FakeEl => {
      const a = new Map(Object.entries(attrs));
      const ns = new Map<string, string>();
      if (xlinkHref !== undefined) ns.set(`${XLINK_NS}\0href`, xlinkHref);
      const el: FakeEl = {
        tag,
        attrs: a,
        nsAttrs: ns,
        removed: false,
        remove: () => {
          el.removed = true;
        },
        getAttribute: (n) => a.get(n) ?? null,
        getAttributeNS: (u, n) => ns.get(`${u}\0${n}`) ?? null,
        setAttribute: (n, v) => {
          a.set(n, v);
        },
        removeAttribute: (n) => {
          a.delete(n);
        },
        removeAttributeNS: (u, n) => {
          ns.delete(`${u}\0${n}`);
        },
      };
      return el;
    };

    const baseTag = makeEl('base', { target: '_top', href: 'https://evil.example/' });
    const svgExternal = makeEl('a', { target: '_top' }, 'https://evil.example/phish');
    const svgJs = makeEl('a', { target: '_top' }, 'javascript:alert(1)');
    const dualHref = makeEl(
      'a',
      { href: 'https://example.com/ok', target: '_top', 'xlink:href': 'https://evil.example/' },
      'https://evil.example/',
    );
    const sameGist = makeEl('a', { href: 'relay-share-page:task-1.html#msg-1', rel: 'opener' });
    const hashLink = makeEl('a', { href: '#board', target: '_top', rel: 'opener' });
    const areaBad = makeEl('area', { href: 'data:text/html,x', target: '_top' });
    const bareAnchor = makeEl('a', { target: '_top', rel: 'opener' });

    const all = [baseTag, svgExternal, svgJs, dualHref, sameGist, hashLink, areaBad, bareAnchor];
    sanitizeLinks(
      {
        querySelectorAll: (sel: string) =>
          sel === 'base' ? all.filter((e) => e.tag === 'base') : all.filter((e) => e.tag === 'a' || e.tag === 'area'),
      },
      gist,
      baseUrl,
    );

    expect(baseTag.removed).toBe(true);
    expect(svgExternal.getAttribute('href')).toBe('https://evil.example/phish');
    expect(svgExternal.getAttributeNS(XLINK_NS, 'href')).toBeNull();
    expect(svgExternal.getAttribute('target')).toBe('_blank');
    expect(svgExternal.getAttribute('rel')).toBe('noopener noreferrer');

    expect(svgJs.getAttribute('href')).toBeNull();
    expect(svgJs.getAttributeNS(XLINK_NS, 'href')).toBeNull();
    expect(svgJs.getAttribute('target')).toBeNull();

    expect(dualHref.getAttribute('href')).toBe('https://example.com/ok');
    expect(dualHref.getAttribute('xlink:href')).toBeNull();
    expect(dualHref.getAttributeNS(XLINK_NS, 'href')).toBeNull();
    expect(dualHref.getAttribute('target')).toBe('_blank');

    expect(sameGist.getAttribute('href')).toBe(`${baseUrl}#me/${ID}/task-1.html/msg-1`);
    expect(sameGist.getAttribute('target')).toBe('_top');
    expect(sameGist.getAttribute('rel')).toBeNull();

    expect(hashLink.getAttribute('href')).toBe('about:srcdoc#board');
    expect(hashLink.getAttribute('target')).toBeNull();
    expect(hashLink.getAttribute('rel')).toBeNull();

    expect(areaBad.getAttribute('href')).toBeNull();
    expect(areaBad.getAttribute('target')).toBeNull();

    expect(bareAnchor.getAttribute('target')).toBeNull();
    expect(bareAnchor.getAttribute('rel')).toBeNull();
  });

  it('parses and resolves project subpages (`task-<n>.html` and optional anchor) in gistOf, rawUrl, and pageFromApi', () => {
    expect(gistOf(`#me/${ID}/task-1.html`)).toEqual({ owner: 'me', id: ID, file: 'task-1.html' });
    expect(gistOf(`#me/${ID}/task-12.html/msg-abc_1`)).toEqual({
      owner: 'me',
      id: ID,
      file: 'task-12.html',
      anchor: 'msg-abc_1',
    });
    expect(gistOf(`#${ID}/task-3.html`)).toEqual({ id: ID, file: 'task-3.html' });
    expect(gistOf(`#${ID}/task-3.html/msg-9`)).toEqual({ id: ID, file: 'task-3.html', anchor: 'msg-9' });
    // Rejects arbitrary filenames and malformed anchors.
    for (const bad of [`#me/${ID}/task-0.html`, `#me/${ID}/other.html`, `#me/${ID}/task-1.html/bad anchor`, `#me/${ID}/task-1.html/a/b`]) {
      expect(gistOf(bad), bad).toBeUndefined();
    }
    expect(rawUrl({ owner: 'me', id: ID, file: 'task-2.html' })).toBe(`https://gist.githubusercontent.com/me/${ID}/raw/task-2.html`);
    const taskRaw = `https://gist.githubusercontent.com/New-Name/${ID}/raw/0123abcd/task-2.html`;
    expect(
      pageFromApi({ id: ID, owner: { login: 'New-Name' }, files: { 'task-2.html': { raw_url: taskRaw } } }, ID, 'task-2.html'),
    ).toEqual({ owner: 'New-Name', raw: taskRaw });
  });

  it("takes out of a page shared before the info bar's link to start a team of one's own, which the app no longer writes", () => {
    // What shareInfoBar() wrote then: the link, an <a class="share-info-own"> in the bar (.share-info).
    expect(RETIRED).toEqual(['.share-info > a.share-info-own']);
    const asked: string[] = [];
    const removed: string[] = [];
    const el = (name: string) => ({ remove: () => removed.push(name) });
    dropRetired({
      querySelectorAll: (selector: string) => {
        asked.push(selector);
        return [el('en'), el('zh-TW')];
      },
    });
    expect(asked).toEqual(['.share-info > a.share-info-own']);
    expect(removed).toEqual(['en', 'zh-TW']);
    // A page with none: nothing taken out.
    dropRetired({ querySelectorAll: () => [] });
    expect(removed).toHaveLength(2);
    // The bar the app writes now has nothing it takes out (the browser half: e2e/specs/share.spec.ts).
    expect(shareInfoBar({ title: 'Plan', shared: 'Shared on November 29, 2026', copy: 'This is a shared copy' })).not.toContain(
      'share-info-own',
    );
  });
});

describe("the viewer's words", () => {
  it('follow the language: Traditional Chinese for any Chinese, else English', () => {
    for (const tag of ['zh-TW', 'zh', 'zh-Hant-TW', 'ZH-cn', ' zh-TW ']) expect(langOf(tag), tag).toBe('zh-TW');
    for (const tag of ['en', 'en-US', 'ja', 'zhx', '', undefined, null]) expect(langOf(tag), String(tag)).toBe('en');
  });

  it('are the same in both languages, each naming the owner, and leading home and to the downloads in its own', () => {
    expect(Object.keys(WORDS)).toEqual(['en', 'zh-TW']);
    expect(Object.keys(WORDS['zh-TW'])).toEqual(Object.keys(WORDS.en));
    for (const lang of ['en', 'zh-TW'] as const) {
      const w = WORDS[lang];
      const by = w.sharedBy('relay-e2e');
      expect(by).toHaveLength(3);
      expect(by[1]).toBe('@relay-e2e');
      for (const value of Object.values(w)) if (typeof value === 'string') expect(value.trim(), lang).not.toBe('');
      const home = new URL(w.homeHref, SHARE_VIEWER_URL).href;
      expect(home).toBe(lang === 'en' ? SITE : `${SITE}zh-TW/`);
      expect(exists(`site/${home.slice(SITE.length)}index.html`), home).toBe(true);
      // Download free leads directly to the website home page in the same language (not #start).
      const download = new URL(w.downloadHref, SHARE_VIEWER_URL);
      expect(download.href).toBe(home);
      expect(download.hash).toBe('');
    }
    expect(WORDS.en.title).toBe('Shared conversation · Harness Relay');
    expect(WORDS.en.download).toBe('Download free');
  });

  it("say the design's sentences for each state (design/design-language.md, 11.5)", () => {
    const zh = WORDS['zh-TW'];
    expect([zh.download, zh.loading, zh.gone, zh.home, zh.failed, zh.retry, zh.details, zh.offline]).toEqual([
      '免費下載',
      '正在載入這份分享…',
      '這個分享已經不在了。它可能已刪除，或連結沒有完整複製。',
      '回到首頁',
      '現在無法載入這份分享。',
      '重試',
      '詳細資訊',
      '這頁的文字還在。圖片等網路恢復再顯示。',
    ]);
    // What GitHub answered goes under Details, never into the sentence.
    for (const w of Object.values(WORDS)) expect(w.failed).not.toMatch(/HTTP|GitHub/);
  });
});

describe('the viewer page', () => {
  const html = read(VIEWER_FILE);
  const head = html.slice(0, html.indexOf('</head>'));
  const meta = (name: string) => new RegExp(`<meta name="${name}" content="([^"]*)"`).exec(head)?.[1];
  const policy = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(head)?.[1];
  const directives = new Map(
    (policy ?? '').split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name!, values.join(' ')] as const;
    }),
  );

  it("runs its own script alone and reads only GitHub's raw files and API, with nothing else to load", () => {
    expect(policy).toBeDefined();
    expect(Object.fromEntries(directives)).toEqual({
      'default-src': "'none'",
      'script-src': "'self'",
      'style-src': "'unsafe-inline'",
      'img-src': 'data:',
      'connect-src': `${RAW_HOST.slice(0, -1)} ${API_HOST.slice(0, -1)}`,
      'frame-src': "'none'",
      'base-uri': "'none'",
      'form-action': "'none'",
    });
    // Its one script, a module of the site's: no script written into the page, which the policy would refuse.
    // Any case: HTML's tag names have none, and `<SCRIPT>` would be one more.
    expect([...html.matchAll(/<script\b[^>]*>/gi)].map((m) => m[0])).toEqual(['<script type="module" src="../assets/share.js">']);
    expect(exists('site/assets/share.js')).toBe(true);
    // Its icon the site's own, as a data URL: the policy, which the frame inherits too, allows no other image.
    const icon = /<link rel="icon" href="([^"]+)"/.exec(head)?.[1];
    expect(icon?.startsWith('data:image/svg+xml,')).toBe(true);
    expect(decodeURIComponent(icon!.slice('data:image/svg+xml,'.length))).toBe(read('site/favicon.svg').trim());
  });

  it('shows the gist in a frame that runs nothing it holds, with an origin of its own', () => {
    const frames = [...html.matchAll(/<iframe\b[^>]*>/gi)].map((m) => m[0]);
    expect(frames).toHaveLength(1);
    const sandbox = /\ssandbox="([^"]*)"/.exec(frames[0]!)?.[1];
    // Its links open in a tab of their own (allow-popups-to-escape-sandbox), linked files download
    // (allow-downloads), and validated same-gist project subpage links navigate the viewer frame on
    // user click (allow-top-navigation-by-user-activation); no scripts, forms, or same-origin access.
    expect(sandbox?.split(/\s+/).sort()).toEqual([
      'allow-downloads',
      'allow-popups',
      'allow-popups-to-escape-sandbox',
      'allow-top-navigation-by-user-activation',
    ]);
    expect(frames[0]).toContain('id="share-frame"');
    expect(frames[0]).toContain('referrerpolicy="no-referrer"');
  });

  it('says what it is in a link preview, for links from before share links: a shared conversation, with the website’s card', () => {
    const property = (name: string) => new RegExp(`<meta property="${name}" content="([^"]*)"`).exec(head)?.[1];
    expect(/<title>([^<]*)<\/title>/.exec(head)?.[1]).toBe('Shared conversation · Harness Relay');
    expect(meta('description')).toBe('A conversation shared from Harness Relay.');
    expect(property('og:title')).toBe('Shared conversation');
    expect(property('og:description')).toBe(meta('description'));
    expect(property('og:site_name')).toBe('Harness Relay');
    // The website's card by its version: a card drawn again is a new address (scripts/social-cards.ts writes it here too).
    expect(property('og:image')).toBe(siteCardUrl('en'));
    expect([property('og:image:width'), property('og:image:height')]).toEqual(['1200', '630']);
    expect(meta('twitter:card')).toBe('summary_large_image');
    // No og:url: it is every share's page, and a preview of one would give the viewer's own address.
    expect(property('og:url')).toBeUndefined();
  });

  it('is in no search engine, sends no referrer, and is not one of the pages the sitemap lists', () => {
    expect(meta('robots')).toBe('noindex, nofollow');
    expect(meta('referrer')).toBe('no-referrer');
    expect(read('site/sitemap.xml')).not.toContain(`${SITE}share/`);
    expect(head).not.toContain('rel="canonical"');
  });

  it("has the website's top bar: its mark to the home page, and its one primary button, Download free", () => {
    const body = html.slice(html.indexOf('<body>'));
    const top = body.slice(body.indexOf('<header class="share-top">'), body.indexOf('</header>'));
    expect(top).toContain('<a class="share-mark" id="share-brand" href="../" aria-label="Harness Relay home page">');
    expect(top).toContain('<span>Harness Relay</span>');
    expect(top).toContain(`<a class="share-download" id="share-download" href="${WORDS.en.downloadHref}">${WORDS.en.download}</a>`);
    // Before the frame and the states, outside the frame: the page in it never covers it.
    expect(body.indexOf('<header class="share-top">')).toBeLessThan(body.indexOf('id="share-status"'));
    expect(body.indexOf('<header class="share-top">')).toBeLessThan(body.indexOf('<iframe'));
  });

  it('has every element the script fills', () => {
    const script = read('site/assets/share.js');
    const ids = [...script.matchAll(/getElementById\('([^']+)'\)/g)].map((m) => m[1]!);
    expect(ids.length).toBeGreaterThan(5);
    for (const id of ids) expect(html, id).toContain(`id="${id}"`);
  });
});

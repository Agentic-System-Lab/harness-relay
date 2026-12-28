// Harness Relay's viewer of a shared conversation (site/share/): the page Share made, a secret gist on
// GitHub that the link names after its `#` (`#<owner>/<id>`, never sent to any server). It reads the
// gist's file from GitHub's raw files (gist.githubusercontent.com), not from GitHub's API, which lets
// a browser that is not signed in ask only 60 times an hour (gistpreview.github.io, which shared pages
// were read on before, reads the API): the API is asked only when the raw files have no such gist
// under that owner (renamed since), or the link names none. It shows only a page Harness Relay made
// (GENERATOR), in a frame that runs no script and has an origin of its own (`sandbox` without
// `allow-scripts` or `allow-same-origin`), so a gist can never run anything on this website. Its
// functions are tested in test/site-share.test.ts.

/** Where GitHub serves a gist's files as they are (as text, with CORS: any page may read them). */
export const RAW_HOST = 'https://gist.githubusercontent.com/';

/** GitHub's API, asked only when the raw files cannot say where the gist is (60 times an hour a browser). */
export const API_HOST = 'https://api.github.com/';

/** The page's file in its gist (`SHARE_FILE` in src/server/share.ts). */
export const SHARE_FILE = 'index.html';

/** Whitelisted task subpage filename inside a shared project gist (`task-1.html`..`task-9999.html`). */
export const TASK_FILE = /^task-[1-9]\d{0,3}\.html$/;

/** Safe in-page anchor id carried when navigating from a project board/card into a task subpage. */
export const PAGE_ANCHOR = /^[A-Za-z0-9_-]{1,128}$/;

/** Internal placeholder href scheme linking between pages inside the same shared project gist. */
export const PAGE_SCHEME = 'relay-share-page:';

/** What every page Harness Relay shares says made it (`<meta name="generator">`, shareDocument() in src/web/share.ts). */
export const GENERATOR = 'Harness Relay';

/** A GitHub account's name, as gist addresses have it. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A gist's id, as Harness Relay's shares have them (`validGistId` in src/server/share.ts). */
const GIST_ID = /^[0-9a-f]{20,}$/;

/**
 * The gist (and optional project subpage + anchor) a viewer address's fragment names:
 * - `#<owner>/<id>` or `#<id>` (the root `index.html`)
 * - `#<owner>/<id>/<task-N.html>[/<anchor>]` or `#<id>/<task-N.html>[/<anchor>]`
 * Undefined for anything else.
 */
export function gistOf(hash) {
  if (typeof hash !== 'string') return undefined;
  const parts = hash.replace(/^#/, '').replace(/\/$/, '').split('/');
  if (parts.length < 1 || parts.length > 4) return undefined;
  let decoded;
  try {
    decoded = parts.map((p) => decodeURIComponent(p));
  } catch {
    return undefined;
  }
  let owner;
  let id;
  let rest;
  if (GIST_ID.test(decoded[0])) {
    id = decoded[0];
    rest = decoded.slice(1);
  } else if (decoded.length >= 2 && OWNER.test(decoded[0]) && GIST_ID.test(decoded[1])) {
    owner = decoded[0];
    id = decoded[1];
    rest = decoded.slice(2);
  } else {
    return undefined;
  }
  if (rest.length > 2) return undefined;
  const [file, anchor] = rest;
  if (file !== undefined && !TASK_FILE.test(file)) return undefined;
  if (anchor !== undefined && !PAGE_ANCHOR.test(anchor)) return undefined;
  const out = owner === undefined ? { id } : { owner, id };
  if (file !== undefined) out.file = file;
  if (anchor !== undefined) out.anchor = anchor;
  return out;
}

/** The gist's page file, as GitHub serves it raw (its newest version); the gist's owner must be known. */
export function rawUrl(gist) {
  const file = gist.file && TASK_FILE.test(gist.file) ? gist.file : SHARE_FILE;
  return `${RAW_HOST}${encodeURIComponent(gist.owner)}/${encodeURIComponent(gist.id)}/raw/${encodeURIComponent(file)}`;
}

/** Where GitHub's API describes the gist. */
export function apiUrl(id) {
  return `${API_HOST}gists/${encodeURIComponent(id)}`;
}

/**
 * The gist's owner and its page file's raw address, from GitHub's API answer about gist `id`: only an
 * address of that gist on RAW_HOST, under that owner. Undefined for anything else.
 */
export function pageFromApi(info, id, file = SHARE_FILE) {
  if (!info || typeof info !== 'object' || info.id !== id) return undefined;
  const targetFile = file === SHARE_FILE || TASK_FILE.test(file) ? file : SHARE_FILE;
  const owner = info.owner?.login;
  const raw = info.files?.[targetFile]?.raw_url;
  if (typeof owner !== 'string' || !OWNER.test(owner) || typeof raw !== 'string') return undefined;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return undefined;
  }
  const [rawOwner, rawId] = url.pathname.split('/').slice(1, 3);
  if (`${url.origin}/` !== RAW_HOST || rawOwner?.toLowerCase() !== owner.toLowerCase() || rawId !== id) return undefined;
  return { owner, raw: url.href };
}

/** The gist's own page on GitHub. */
export function gistPage(gist) {
  const owner = gist.owner === undefined ? '' : `${encodeURIComponent(gist.owner)}/`;
  return `https://gist.github.com/${owner}${encodeURIComponent(gist.id)}`;
}

/** The viewer's language for a language tag: Traditional Chinese for any Chinese, else English. */
export function langOf(tag) {
  return typeof tag === 'string' && /^zh(?:-|$)/i.test(tag.trim()) ? 'zh-TW' : 'en';
}

/** Whether a page is one Harness Relay shared, by what its `<meta name="generator">` says. */
export function isSharedPage(generator) {
  return generator === GENERATOR;
}

/**
 * What the viewer says, in its two languages (design/design-language.md, 11.5): the website's top bar, the
 * gist's owner, and its states: loading; a share that is not there (removed, or its link not copied whole),
 * or an address that names none, with the way home; a gist Harness Relay did not share; GitHub failing,
 * with Retry and what it answered under Details; and no connection.
 */
export const WORDS = {
  en: {
    title: 'Shared conversation · Harness Relay',
    brand: 'Harness Relay home page',
    download: 'Download free',
    downloadHref: '../',
    loading: 'Loading this share…',
    sharedBy: (owner) => ['Shared by ', `@${owner}`, ' as a GitHub gist'],
    viewGist: 'View on GitHub',
    gone: "This share isn't here anymore. It may have been deleted, or the link wasn't copied whole.",
    notShared: "This isn't a conversation shared from Harness Relay, so it isn't shown here.",
    failed: "This share can't be loaded right now.",
    retry: 'Retry',
    details: 'Details',
    noConnection: 'no connection',
    offline: "This page's text is still here. Pictures will show once you're back online.",
    home: 'Back to the home page',
    homeHref: '../',
    jumpTarget: 'Jump to linked reply',
  },
  'zh-TW': {
    title: '分享的對話 · Harness Relay',
    brand: 'Harness Relay 首頁',
    download: '免費下載',
    downloadHref: '../zh-TW/',
    loading: '正在載入這份分享…',
    sharedBy: (owner) => ['由 ', `@${owner}`, ' 以 GitHub gist 分享'],
    viewGist: '在 GitHub 上查看',
    gone: '這個分享已經不在了。它可能已刪除，或連結沒有完整複製。',
    notShared: '這不是從 Harness Relay 分享的對話，所以不在這裡顯示。',
    failed: '現在無法載入這份分享。',
    retry: '重試',
    details: '詳細資訊',
    noConnection: '沒有網路連線',
    offline: '這頁的文字還在。圖片等網路恢復再顯示。',
    home: '回到首頁',
    homeHref: '../zh-TW/',
    jumpTarget: '跳至來源回覆',
  },
};

/**
 * Builds the canonical viewer URL for a page inside the same gist (`index.html` or `task-<n>.html`,
 * with an optional in-page anchor id).
 */
export function viewerPageHref(gist, file, anchor, baseUrl) {
  const base =
    baseUrl ??
    (typeof location !== 'undefined' && location.origin && location.origin !== 'null'
      ? `${location.origin}${location.pathname}`
      : 'https://harnessrelay.app/share/');
  const prefix = `${gist.owner === undefined ? '' : `${encodeURIComponent(gist.owner)}/`}${encodeURIComponent(gist.id)}`;
  if (file === SHARE_FILE) return `${base}#${prefix}`;
  return `${base}#${prefix}/${encodeURIComponent(file)}${anchor ? `/${encodeURIComponent(anchor)}` : ''}`;
}

/**
 * How the frame takes a link:
 * - Same-page anchor (`#…`): points at `about:srcdoc#…` inside the frame so it scrolls and matches `:target`.
 * - Same-gist project subpage (`relay-share-page:<file>[#<anchor>]`): strictly validated against whitelisted
 *   filenames (`index.html` or `task-<n>.html`) and anchor ids, rewritten to the viewer's own URL on the
 *   current gist with `target: '_top'` for seamless same-tab navigation with browser history.
 * - Safe external link (`http:`, `https:`, `mailto:`): opens in a new tab with `noopener noreferrer`.
 * - Anything else (`javascript:`, `data:`, invalid `relay-share-page:`, unknown schemes): `{ blocked: true }`.
 */
export function linkPlan(href, gist, baseUrl) {
  if (typeof href !== 'string') return undefined;
  const trimmed = href.trim();
  if (!trimmed) return { blocked: true };
  if (trimmed.startsWith('#')) return { href: `about:srcdoc${trimmed}` };
  if (trimmed.startsWith(PAGE_SCHEME)) {
    if (!gist) return { blocked: true };
    const rest = trimmed.slice(PAGE_SCHEME.length);
    const hash = rest.indexOf('#');
    const file = hash < 0 ? rest : rest.slice(0, hash);
    const anchor = hash < 0 ? undefined : rest.slice(hash + 1);
    const validFile = file === SHARE_FILE || TASK_FILE.test(file);
    const validAnchor = anchor === undefined || (file !== SHARE_FILE && PAGE_ANCHOR.test(anchor));
    if (!validFile || !validAnchor) return { blocked: true };
    return { href: viewerPageHref(gist, file, anchor, baseUrl), target: '_top' };
  }
  if (/^(?:https?:|mailto:)/i.test(trimmed)) return { href: trimmed, target: '_blank', rel: 'noopener noreferrer' };
  return { blocked: true };
}

/**
 * What pages shared by an earlier version hold that the viewer no longer shows: the info bar's link to
 * start a team of one's own (`.share-info-own`), which shareInfoBar() in src/web/share.ts no longer writes.
 */
export const RETIRED = ['.share-info > a.share-info-own'];

/** Takes out of a shared page what an earlier version put there and the viewer no longer shows (RETIRED). */
export function dropRetired(page) {
  for (const el of page.querySelectorAll(RETIRED.join(', '))) el.remove();
}

/** What went wrong reading the gist, from its answer: none (`ok`), not there, or another failure (its answer, for Details). */
export function failureOf(status) {
  if (status >= 200 && status < 300) return undefined;
  return status === 404 ? { kind: 'notFound' } : { kind: 'failed', detail: `HTTP ${status}` };
}

// --- The page ---------------------------------------------------------------------------

/** The viewer's own elements (site/share/index.html). */
function parts(doc) {
  return {
    brand: doc.getElementById('share-brand'),
    download: doc.getElementById('share-download'),
    bar: doc.getElementById('share-bar'),
    by: doc.getElementById('share-by'),
    gist: doc.getElementById('share-gist'),
    offline: doc.getElementById('share-offline'),
    status: doc.getElementById('share-status'),
    message: doc.getElementById('share-message'),
    retry: doc.getElementById('share-retry'),
    home: doc.getElementById('share-home'),
    details: doc.getElementById('share-details'),
    detailsLabel: doc.getElementById('share-details-label'),
    detail: doc.getElementById('share-detail'),
    frame: doc.getElementById('share-frame'),
  };
}

/** The website's top bar, in the viewer's language: its home page, and Download free. */
function fillTop(el, words) {
  el.brand.setAttribute('href', words.homeHref);
  el.brand.setAttribute('aria-label', words.brand);
  el.download.textContent = words.download;
  el.download.setAttribute('href', words.downloadHref);
}

/** The bar's words: who shared it (when that is known), and the gist's page on GitHub. */
function fillBar(el, words, gist) {
  if (gist.owner === undefined) {
    el.by.replaceChildren();
  } else {
    const [before, owner, after] = words.sharedBy(gist.owner);
    const name = document.createElement('b');
    name.textContent = owner;
    el.by.replaceChildren(before, name, after);
  }
  el.gist.textContent = words.viewGist;
  el.gist.href = gistPage(gist);
  el.bar.hidden = false;
}

/**
 * A state in place of the page, with what can be done about it: `home` (the way to the website's home
 * page), `retry` (read the gist again), `detail` (what GitHub answered, under Details). The gist's bar
 * shows when there is a gist.
 */
function say(el, words, text, gist, o = {}) {
  el.frame.hidden = true;
  el.frame.removeAttribute('srcdoc');
  el.status.hidden = false;
  el.message.textContent = text;
  el.home.hidden = !o.home;
  el.home.textContent = words.home;
  el.home.setAttribute('href', words.homeHref);
  el.retry.hidden = !o.retry;
  el.retry.textContent = words.retry;
  el.details.hidden = !o.detail;
  el.details.open = false;
  el.detailsLabel.textContent = words.details;
  el.detail.textContent = o.detail ?? '';
  fillTop(el, words);
  if (gist) fillBar(el, words, gist);
  else el.bar.hidden = true;
}

/** No connection: the page shown stays, and says its pictures wait for the network (9.3). */
function sayOffline(el, words) {
  el.offline.textContent = words.offline;
  el.offline.hidden = navigator.onLine !== false;
}

/** The viewer's language now: the shared page's, else the browser's. */
function browserLang() {
  return langOf(navigator.languages?.[0] ?? navigator.language);
}

/** Uses the shared page's icon (a data URL: the page loads nothing) as the viewer's. */
function useIcon(page) {
  const href = page.querySelector('link[rel~="icon"]')?.getAttribute('href');
  if (!href?.startsWith('data:')) return;
  const icon = document.querySelector('link[rel~="icon"]');
  if (icon) icon.setAttribute('href', href);
}

const ASK = { credentials: 'omit', referrerPolicy: 'no-referrer' };

/**
 * The gist's page: from the raw files under its owner, or, when they have none there (the owner
 * renamed since) or the owner is not known, where GitHub's API says it is. `{ gist, html }`, the gist
 * with its owner as GitHub has it now; or `{ failure }`. Throws when GitHub cannot be reached at all.
 */
export async function readPage(gist, get = fetch) {
  const targetFile = gist.file && TASK_FILE.test(gist.file) ? gist.file : SHARE_FILE;
  let res = gist.owner === undefined ? undefined : await get(rawUrl(gist), ASK);
  if (!res || res.status === 404) {
    // The raw files said it is not there: whatever the API cannot say (its limit reached, or out of
    // reach), it is not found.
    const notFound = { failure: { kind: 'notFound' } };
    let api;
    try {
      api = await get(apiUrl(gist.id), ASK);
    } catch (err) {
      if (res) return notFound;
      throw err;
    }
    const failure = failureOf(api.status);
    if (failure) return res ? notFound : { failure };
    const found = pageFromApi(await api.json().catch(() => undefined), gist.id, targetFile);
    if (!found) return notFound;
    gist = {
      owner: found.owner,
      id: gist.id,
      ...(gist.file ? { file: gist.file } : {}),
      ...(gist.anchor ? { anchor: gist.anchor } : {}),
    };
    res = await get(found.raw, ASK);
  }
  const failure = failureOf(res.status);
  return failure ? { failure, gist } : { gist, html: await res.text() };
}

/** In-memory cache of fetched pages for this tab so navigating between a project hub and its tasks is instant. */
const PAGE_CACHE_MAX = 32;
const pageCache = new Map();

function cacheKey(gist) {
  return `${gist.owner ?? ''}/${gist.id}/${gist.file ?? SHARE_FILE}`;
}

function rememberPage(gist, html) {
  const key = cacheKey(gist);
  if (pageCache.has(key)) pageCache.delete(key);
  else if (pageCache.size >= PAGE_CACHE_MAX) pageCache.delete(pageCache.keys().next().value);
  pageCache.set(key, { gist, html });
}

let shown = 0;
/** The state on screen: `failed` while GitHub could not be read, which the network coming back retries. */
/** XLink namespace URI for SVG `<a xlink:href="...">` links. */
const XLINK_NS = 'http://www.w3.org/1999/xlink';

/**
 * Strips `<base>` elements (preventing `<base target="_top">` hijacking) and rewrites every `<a>`
 * and `<area>` element—including SVG `<a xlink:href>`—through `linkPlan()`, removing `xlink:href`
 * unconditionally and stripping `href`, `target`, and `rel` for blocked or empty links.
 */
export function sanitizeLinks(page, gist, baseUrl) {
  for (const base of page.querySelectorAll('base')) base.remove();
  for (const a of page.querySelectorAll('a, area')) {
    const raw = a.getAttribute('href') ?? a.getAttributeNS?.(XLINK_NS, 'href') ?? a.getAttribute('xlink:href');
    a.removeAttributeNS?.(XLINK_NS, 'href');
    a.removeAttribute('xlink:href');
    if (raw === null) {
      a.removeAttribute('target');
      a.removeAttribute('rel');
      continue;
    }
    const plan = linkPlan(raw, gist, baseUrl);
    if (!plan || plan.blocked) {
      a.removeAttribute('href');
      a.removeAttribute('target');
      a.removeAttribute('rel');
      continue;
    }
    a.setAttribute('href', plan.href);
    if (plan.target) {
      a.setAttribute('target', plan.target);
      if (plan.rel) a.setAttribute('rel', plan.rel);
      else a.removeAttribute('rel');
    } else {
      a.removeAttribute('target');
      a.removeAttribute('rel');
    }
  }
}

let state = '';

async function show() {
  const run = ++shown;
  const el = parts(document);
  let gist = gistOf(location.hash);
  let lang = browserLang();
  let words = WORDS[lang];
  document.documentElement.lang = lang;
  document.title = words.title;
  sayOffline(el, words);
  state = '';
  if (!gist) return say(el, words, words.gone, undefined, { home: true });

  const cached = pageCache.get(cacheKey(gist));
  let read;
  if (cached) {
    read = {
      gist: {
        owner: cached.gist.owner,
        id: cached.gist.id,
        ...(gist.file ? { file: gist.file } : {}),
        ...(gist.anchor ? { anchor: gist.anchor } : {}),
      },
      html: cached.html,
    };
  } else {
    say(el, words, words.loading, gist);
    try {
      read = await readPage(gist);
    } catch {
      if (run !== shown) return;
      state = 'failed';
      return say(el, words, words.failed, gist, { retry: true, detail: words.noConnection });
    }
    if (run !== shown) return;
    if (!read.failure) rememberPage(read.gist ?? gist, read.html);
  }
  gist = read.gist ?? gist;
  if (read.failure?.kind === 'notFound') return say(el, words, words.gone, gist, { home: true });
  if (read.failure) {
    state = 'failed';
    return say(el, words, words.failed, gist, { retry: true, detail: read.failure.detail });
  }

  // Parsed here only to read it and point its links: a parsed document runs nothing and loads nothing.
  const page = new DOMParser().parseFromString(read.html, 'text/html');
  lang = langOf(page.documentElement.getAttribute('lang') || lang);
  words = WORDS[lang];
  document.documentElement.lang = lang;
  sayOffline(el, words);
  if (!isSharedPage(page.querySelector('meta[name="generator"]')?.getAttribute('content')))
    return say(el, words, words.notShared, gist, { home: true });
  dropRetired(page);
  sanitizeLinks(page, gist);
  if (gist.anchor) {
    const targetEl = page.getElementById(gist.anchor);
    if (targetEl) {
      targetEl.classList.add('share-linked-target');
      const nav = page.querySelector('.share-project-nav');
      if (nav) {
        const jump = page.createElement('a');
        jump.className = 'share-jump-target';
        jump.setAttribute('href', `about:srcdoc#${gist.anchor}`);
        jump.textContent = `↓ ${words.jumpTarget}`;
        nav.append(jump);
      }
    }
  }
  document.title = page.title.trim() || words.title;
  useIcon(page);
  fillTop(el, words);
  fillBar(el, words, gist);
  el.status.hidden = true;
  el.frame.title = document.title;
  // The doctype too, or the frame lays the page out in quirks mode.
  el.frame.srcdoc = `<!doctype html>\n${page.documentElement.outerHTML}`;
  el.frame.hidden = false;
}

if (typeof document !== 'undefined') {
  window.addEventListener('hashchange', () => void show());
  document.getElementById('share-retry')?.addEventListener('click', () => void show());
  const connection = () => {
    sayOffline(parts(document), WORDS[langOf(document.documentElement.lang)]);
    // Back online after GitHub could not be reached: try again.
    if (navigator.onLine !== false && state === 'failed') void show();
  };
  window.addEventListener('offline', connection);
  window.addEventListener('online', connection);
  void show();
}

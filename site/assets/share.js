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

/** What every page Harness Relay shares says made it (`<meta name="generator">`, shareDocument() in src/web/share.ts). */
export const GENERATOR = 'Harness Relay';

/** A GitHub account's name, as gist addresses have it. */
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A gist's id, as Harness Relay's shares have them (`validGistId` in src/server/share.ts). */
const GIST_ID = /^[0-9a-f]{20,}$/;

/** The gist a viewer address's fragment names: `#<owner>/<id>`, or `#<id>` (its owner then unknown), or undefined. */
export function gistOf(hash) {
  if (typeof hash !== 'string') return undefined;
  const parts = hash.replace(/^#/, '').replace(/\/$/, '').split('/');
  if (parts.length > 2) return undefined;
  let decoded;
  try {
    decoded = parts.map((p) => decodeURIComponent(p));
  } catch {
    return undefined;
  }
  const [owner, id] = decoded.length === 2 ? decoded : [undefined, decoded[0]];
  if (!GIST_ID.test(id) || (owner !== undefined && !OWNER.test(owner))) return undefined;
  return owner === undefined ? { id } : { owner, id };
}

/** The gist's page file, as GitHub serves it raw (its newest version); the gist's owner must be known. */
export function rawUrl(gist) {
  return `${RAW_HOST}${encodeURIComponent(gist.owner)}/${encodeURIComponent(gist.id)}/raw/${SHARE_FILE}`;
}

/** Where GitHub's API describes the gist. */
export function apiUrl(id) {
  return `${API_HOST}gists/${encodeURIComponent(id)}`;
}

/**
 * The gist's owner and its page file's raw address, from GitHub's API answer about gist `id`: only an
 * address of that gist on RAW_HOST, under that owner. Undefined for anything else.
 */
export function pageFromApi(info, id) {
  if (!info || typeof info !== 'object' || info.id !== id) return undefined;
  const owner = info.owner?.login;
  const raw = info.files?.[SHARE_FILE]?.raw_url;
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
    downloadHref: '../#start',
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
  },
  'zh-TW': {
    title: '分享的對話 · Harness Relay',
    brand: 'Harness Relay 首頁',
    download: '免費下載',
    downloadHref: '../zh-TW/#start',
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
  },
};

/**
 * How the frame takes a link. One within the page (`#…`, a review point's @name) would resolve against
 * this viewer's address in a srcdoc frame, and open the viewer in it: pointed at the frame's own
 * document instead, it scrolls there, and its words match `:target`. Every other link opens in a tab
 * of its own, which never learns what opened it (`noopener`: else, in Firefox, a page it opens could
 * move this tab elsewhere) nor gets a referrer.
 */
export function linkPlan(href) {
  if (typeof href !== 'string') return undefined;
  if (href.startsWith('#')) return { href: `about:srcdoc${href}` };
  return { href, target: '_blank', rel: 'noopener noreferrer' };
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
    const found = pageFromApi(await api.json().catch(() => undefined), gist.id);
    if (!found) return notFound;
    gist = { owner: found.owner, id: gist.id };
    res = await get(found.raw, ASK);
  }
  const failure = failureOf(res.status);
  return failure ? { failure, gist } : { gist, html: await res.text() };
}

let shown = 0;
/** The state on screen: `failed` while GitHub could not be read, which the network coming back retries. */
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
  say(el, words, words.loading, gist);

  let read;
  try {
    read = await readPage(gist);
  } catch {
    if (run !== shown) return;
    state = 'failed';
    return say(el, words, words.failed, gist, { retry: true, detail: words.noConnection });
  }
  if (run !== shown) return;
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
  for (const a of page.querySelectorAll('a[href], area[href]')) {
    const plan = linkPlan(a.getAttribute('href'));
    a.setAttribute('href', plan.href);
    if (plan.target) {
      a.setAttribute('target', plan.target);
      a.setAttribute('rel', plan.rel);
    } else {
      a.removeAttribute('target');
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

/**
 * Draws the website's social cards again (`npx tsx scripts/social-cards.ts`): `site/assets/media/og-en.png` and
 * `og-zh-TW.png`, the picture a link to the site shows on social media and in chat apps (1200×630).
 *
 * Each card is the landing page itself, in its language, made into a card in a browser: its own markup and
 * stylesheet (`site/assets/site.css`), light theme, without its scripts. It keeps the page's mark and name, who
 * the page is for, its headline and the sentence under it (design language, 7.1), and the first example's question in the ask box
 * over the result it brings and the decision card that waits for the user before anything is sent (the meeting
 * notes, the example that runs through the site, the docs and the app). Nothing is drawn by hand, so a change
 * to the page's words or components is a card drawn again; `test/site-social-cards.test.ts` checks that each
 * card says what its page says. Chinese takes the system's fonts, as the page does: draw it where PingFang TC
 * or Noto Sans TC / Noto Sans CJK TC is installed.
 *
 * Social media and chat apps keep a picture by its address, so the pages name each card with a version, a
 * digest of the picture itself (`og-en.png?v=…`): a card drawn differently is a new address, which they fetch
 * again. Drawn into the site's own folder, the script writes that address into every page of its language
 * (`og:image` and the landing page's structured data); the tests check that each page names the card as it is.
 *
 * Options: --lang en|zh-TW (repeatable; default both), --out <dir> (default site/assets/media),
 * --chrome <path> (a Chromium of your own; also DEMO_CHROME).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { withPngText } from './demo/stills';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CARD_LANGS = ['en', 'zh-TW'] as const;
export type CardLang = (typeof CARD_LANGS)[number];
export const CARD_SIZE = { width: 1200, height: 630 };

/** The landing page each card is made from. */
export const cardPage = (lang: CardLang): string => join(ROOT, lang === 'en' ? 'site/index.html' : 'site/zh-TW/index.html');
const MEDIA = join(ROOT, 'site/assets/media');
export const cardFile = (lang: CardLang, out = MEDIA): string => join(out, `og-${lang}.png`);

/** Where the site is published: the cards' addresses are absolute, as social media needs them. */
export const SITE = 'https://harnessrelay.app/';

/** The card's version: a digest of the picture, so that a card drawn differently has a new address. */
export const cardVersion = (png: Buffer): string => createHash('sha256').update(png).digest('hex').slice(0, 10);

/** The address every page of the card's language names it by (`og:image`, structured data). */
export const cardUrl = (lang: CardLang, png: Buffer = readFileSync(cardFile(lang))): string =>
  `${SITE}assets/media/og-${lang}.png?v=${cardVersion(png)}`;

/** Writes `url` for the card of `lang` into every page of the site that names it. Returns the pages changed. */
export function stampPages(lang: CardLang, url: string, folder = join(ROOT, 'site')): string[] {
  // The card's address as the pages write it, then any version it had: plain text, no address in a pattern.
  const card = `${SITE}assets/media/og-${lang}.png`;
  const stamp = (html: string) => {
    const [first, ...rest] = html.split(card);
    return first + rest.map((after) => url + after.replace(/^\?v=[0-9a-f]+/, '')).join('');
  };
  const changed: string[] = [];
  for (const name of readdirSync(folder, { recursive: true, encoding: 'utf8' })) {
    if (!name.endsWith('.html')) continue;
    const file = join(folder, name);
    const html = readFileSync(file, 'utf8');
    const next = stamp(html);
    if (next === html) continue;
    writeFileSync(file, next);
    changed.push(relative(ROOT, file));
  }
  return changed;
}

/** The share links' Worker, which shows the website's card for a share without one of its own (SITE_CARD_VERSIONS). */
export const SHARE_LINKS = join(ROOT, 'share-link', 'link.ts');

/** Writes the version in `url` for the card of `lang` into the share links' SITE_CARD_VERSIONS. Returns whether it changed. */
export function stampShareLinks(lang: CardLang, url: string, file = SHARE_LINKS): boolean {
  const version = /\?v=([0-9a-f]+)$/.exec(url)?.[1];
  if (!version) return false;
  const key = lang === 'en' ? 'en' : `'${lang}'`;
  const code = readFileSync(file, 'utf8');
  // `<key>: '<version>'` inside SITE_CARD_VERSIONS' one line: plain text, no version in a pattern.
  const lines = code.split('\n');
  const line = lines.findIndex((l) => l.startsWith('export const SITE_CARD_VERSIONS'));
  if (line < 0) return false;
  const at = lines[line]!.indexOf(`${key}: '`);
  if (at < 0) return false;
  const from = at + key.length + 3;
  const to = lines[line]!.indexOf("'", from);
  lines[line] = lines[line]!.slice(0, from) + version + lines[line]!.slice(to);
  const next = lines.join('\n');
  if (next === code) return false;
  writeFileSync(file, next);
  return true;
}

/** What a card says: who the page is for, its headline, its sentence, the question in its ask box, and its result and decision cards' words. */
export interface CardText {
  reader: string;
  title: string;
  lead: string;
  question: string;
  result: string;
  decision: string;
}

/** A short digest of what a card says, kept in its PNG (whose text is Latin-1): a page that says something else no longer matches it. */
export const cardDigest = (text: CardText): string =>
  createHash('sha256')
    .update(JSON.stringify([text.reader, text.title, text.lead, text.question, text.result, text.decision]))
    .digest('hex')
    .slice(0, 16);

/** The card's origin, and the digest of what it says, kept in the PNG as text (as the site's other pictures keep their origin). */
export const cardOrigin = (lang: CardLang, said: CardText): string =>
  `Origin: social preview card drawn by scripts/social-cards.ts with Playwright from ${
    lang === 'en' ? 'site/index.html' : 'site/zh-TW/index.html'
  } and site/assets/site.css (who it is for, its headline, sentence, ask box and the meeting notes' result and decision cards); no generated imagery.\n` +
  `Says: ${cardDigest(said)}\n`;

/**
 * The card's layout, over the page's own styles: the mark, who the page is for, the headline and the sentence on the left, the ask
 * box with the first example's question and the cards it brings on the right.
 */
const CARD_CSS = `
html, body { margin: 0; width: ${CARD_SIZE.width}px; height: ${CARD_SIZE.height}px; overflow: hidden; background: var(--bg); }
.og-card { box-sizing: border-box; width: 100%; height: 100%; display: grid; grid-template-columns: 500px 600px;
  column-gap: 40px; padding: 64px 0 0 72px; }
.og-text { display: flex; flex-direction: column; gap: 22px; }
.og-text .brand { margin: 0 0 14px; font-size: 26px; gap: 14px; pointer-events: none; }
.og-text .brand svg { width: 38px; height: 38px; }
.og-text .hero-for { margin: 0 0 -10px; font-size: 22px; line-height: 30px; text-align: left; }
.og-text h1 { font-size: 66px; line-height: 76px; text-align: left; text-wrap: balance; }
:lang(zh) .og-text h1 { font-size: 70px; line-height: 84px; }
.og-text h1 .phrase { display: inline-block; }
.og-text .lead { font-size: 21px; line-height: 1.5; max-width: 500px; text-align: left; text-wrap: pretty; }
/* Chinese breaks at its punctuation, not inside a word (做/好). */
:lang(zh) .og-text .lead { word-break: keep-all; }
/* The app's parts at the page's size, scaled to fit the card with room around them (510px wide). */
.og-stage { display: grid; align-content: start; gap: 14px; width: 600px; padding-top: 6px; zoom: 0.85; }
.og-stage .ask { margin: 0; width: 100%; max-width: none; }
.og-stage .ask-examples { display: none; }
.og-stage .ask-input { min-height: 0; height: 64px; resize: none; color: var(--text); }
.og-stage .ask-send { opacity: 1; }
.og-stage .result-card, .og-stage .decision-card { margin: 0; }
.og-stage .decision-outcome { display: none; }
`;

/** Runs in the page: the card, from the page's own parts. Kept as text: tsx adds helpers a page has not got. */
const BUILD_CARD = `(() => {
  const pick = (selector) => {
    const el = document.querySelector(selector);
    if (!el) throw new Error('The landing page has no ' + selector);
    return el.cloneNode(true);
  };
  const sprite = document.querySelector('svg defs')?.closest('svg')?.cloneNode(true);
  const brand = pick('.site-header .brand');
  const reader = pick('.hero-for');
  const title = pick('#hero-title');
  title.removeAttribute('id');
  const lead = pick('.hero-story');
  const ask = pick('form.ask');
  const question = document.querySelector('.ask-example')?.getAttribute('data-ask-fill');
  if (!question) throw new Error('The landing page has no example question');
  const input = ask.querySelector('.ask-input');
  input.removeAttribute('id');
  input.textContent = question;
  ask.querySelector('.ask-send')?.removeAttribute('disabled');
  const result = pick('[data-mock-replies] .result-card');
  const decision = pick('[data-mock-replies] .decision-card');
  const card = document.createElement('div');
  card.className = 'og-card';
  const text = document.createElement('div');
  text.className = 'og-text';
  text.append(brand, reader, title, lead);
  const stage = document.createElement('div');
  stage.className = 'og-stage';
  stage.append(ask, result, decision);
  card.append(text, stage);
  document.documentElement.classList.remove('js');
  document.documentElement.setAttribute('data-theme', 'light');
  document.body.replaceChildren(...(sprite ? [sprite] : []), card);
  const words = (el) => el.textContent.replace(/\\s+/g, ' ').trim();
  return { reader: words(reader), title: words(title), lead: words(lead), question, result: words(result), decision: words(decision) };
})()`;

export async function drawCards(
  langs: readonly CardLang[],
  out: string,
  chrome?: string,
): Promise<Record<string, CardText & { url: string; pages: string[] }>> {
  const browser = await chromium.launch({ executablePath: chrome || undefined });
  const said: Record<string, CardText & { url: string; pages: string[] }> = {};
  try {
    for (const lang of langs) {
      const context = await browser.newContext({
        viewport: CARD_SIZE,
        deviceScaleFactor: 1,
        colorScheme: 'light',
        reducedMotion: 'reduce',
        locale: lang === 'en' ? 'en-US' : 'zh-TW',
      });
      const page = await context.newPage();
      // The page as it is without its scripts (its inline ones only pick a theme and a language).
      await page.route(/\.js$/, (route) => route.abort());
      await page.goto(pathToFileURL(cardPage(lang)).href);
      const text = (await page.evaluate(BUILD_CARD)) as CardText;
      await page.addStyleTag({ content: CARD_CSS });
      await page.evaluate('document.fonts.ready');
      const shot = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, ...CARD_SIZE } });
      const png = withPngText(shot, 'impeccable:prompt', cardOrigin(lang, text));
      mkdirSync(out, { recursive: true });
      writeFileSync(cardFile(lang, out), png);
      // Into the site's own folder: the pages name the card by its new address.
      const url = cardUrl(lang, png);
      said[lang] = { ...text, url, pages: resolve(out) === MEDIA ? stampPages(lang, url) : [] };
      if (resolve(out) === MEDIA && stampShareLinks(lang, url)) said[lang].pages.push(relative(ROOT, SHARE_LINKS));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return said;
}

function parseArgs(argv: string[]): { langs: CardLang[]; out: string; chrome?: string } {
  const langs: CardLang[] = [];
  let out = MEDIA;
  let chrome = process.env.DEMO_CHROME;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => {
      const v = argv[++i];
      if (!v) throw new Error(`${arg} needs a value`);
      return v;
    };
    if (arg === '--lang') {
      const lang = value();
      if (!(CARD_LANGS as readonly string[]).includes(lang)) throw new Error(`--lang: ${lang} (choose from ${CARD_LANGS.join(', ')})`);
      langs.push(lang as CardLang);
    } else if (arg === '--out') out = resolve(value());
    else if (arg === '--chrome') chrome = value();
    else throw new Error(`Unknown option: ${arg}`);
  }
  return { langs: langs.length ? langs : [...CARD_LANGS], out, chrome };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { langs, out, chrome } = parseArgs(process.argv.slice(2));
  drawCards(langs, out, chrome).then(
    (said) => {
      for (const lang of langs) {
        const card = said[lang]!;
        console.log(
          `${cardFile(lang, out)}: “${card.title}”, ${card.url}${card.pages.length ? ` (named so in ${card.pages.length} pages)` : ''}`,
        );
      }
    },
    (e: Error) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}

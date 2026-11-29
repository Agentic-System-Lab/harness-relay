/**
 * Draws the website's social cards again (`npx tsx scripts/social-cards.ts`): `site/assets/media/og-en.png` and
 * `og-zh-TW.png`, the picture a link to the site shows on social media and in chat apps (1200×630).
 *
 * Each card is the landing page itself, in its language, made into a card in a browser: its own markup and
 * stylesheet (`site/assets/site.css`), light theme, without its scripts. It keeps the page's mark and name, its
 * headline and the sentence under it (design language, 7.1), and the first example's question in the ask box
 * over the result it brings and the decision card that waits for the user before anything is sent (the meeting
 * notes, the example that runs through the site, the docs and the app). Nothing is drawn by hand, so a change
 * to the page's words or components is a card drawn again; `test/site-social-cards.test.ts` checks that each
 * card says what its page says. Chinese takes the system's fonts, as the page does: draw it where PingFang TC
 * or Noto Sans TC / Noto Sans CJK TC is installed.
 *
 * Options: --lang en|zh-TW (repeatable; default both), --out <dir> (default site/assets/media),
 * --chrome <path> (a Chromium of your own; also DEMO_CHROME).
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { withPngText } from './demo/stills';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const CARD_LANGS = ['en', 'zh-TW'] as const;
export type CardLang = (typeof CARD_LANGS)[number];
export const CARD_SIZE = { width: 1200, height: 630 };

/** The landing page each card is made from. */
export const cardPage = (lang: CardLang): string => join(ROOT, lang === 'en' ? 'site/index.html' : 'site/zh-TW/index.html');
export const cardFile = (lang: CardLang, out = join(ROOT, 'site/assets/media')): string => join(out, `og-${lang}.png`);

/** What a card says: the page's headline, its sentence, and the question in its ask box. */
export interface CardText {
  title: string;
  lead: string;
  question: string;
}

/** A short digest of what a card says, kept in its PNG (whose text is Latin-1): a page that says something else no longer matches it. */
export const cardDigest = (text: CardText): string =>
  createHash('sha256')
    .update(JSON.stringify([text.title, text.lead, text.question]))
    .digest('hex')
    .slice(0, 16);

/** The card's origin, and the digest of what it says, kept in the PNG as text (as the site's other pictures keep their origin). */
export const cardOrigin = (lang: CardLang, said: CardText): string =>
  `Origin: social preview card drawn by scripts/social-cards.ts with Playwright from ${
    lang === 'en' ? 'site/index.html' : 'site/zh-TW/index.html'
  } and site/assets/site.css (its headline, sentence, ask box and the meeting notes' result and decision cards); no generated imagery.\n` +
  `Says: ${cardDigest(said)}\n`;

/**
 * The card's layout, over the page's own styles: the mark, the headline and the sentence on the left, the ask
 * box with the first example's question and the cards it brings on the right.
 */
const CARD_CSS = `
html, body { margin: 0; width: ${CARD_SIZE.width}px; height: ${CARD_SIZE.height}px; overflow: hidden; background: var(--bg); }
.og-card { box-sizing: border-box; width: 100%; height: 100%; display: grid; grid-template-columns: 500px 600px;
  column-gap: 40px; padding: 64px 0 0 72px; }
.og-text { display: flex; flex-direction: column; gap: 28px; }
.og-text .brand { margin: 0 0 20px; font-size: 26px; gap: 14px; pointer-events: none; }
.og-text .brand svg { width: 38px; height: 38px; }
.og-text h1 { font-size: 76px; line-height: 88px; text-align: left; text-wrap: balance; }
:lang(zh) .og-text h1 { font-size: 80px; line-height: 96px; }
.og-text h1 .phrase { display: inline-block; }
.og-text .lead { font-size: 27px; line-height: 1.5; max-width: 480px; text-align: left; }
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
  text.append(brand, title, lead);
  const stage = document.createElement('div');
  stage.className = 'og-stage';
  stage.append(ask, result, decision);
  card.append(text, stage);
  document.documentElement.classList.remove('js');
  document.documentElement.setAttribute('data-theme', 'light');
  document.body.replaceChildren(...(sprite ? [sprite] : []), card);
  const words = (el) => el.textContent.replace(/\\s+/g, ' ').trim();
  return { title: words(title), lead: words(lead), question };
})()`;

export async function drawCards(langs: readonly CardLang[], out: string, chrome?: string): Promise<Record<string, CardText>> {
  const browser = await chromium.launch({ executablePath: chrome || undefined });
  const said: Record<string, CardText> = {};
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
      said[lang] = (await page.evaluate(BUILD_CARD)) as CardText;
      await page.addStyleTag({ content: CARD_CSS });
      await page.evaluate('document.fonts.ready');
      const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, ...CARD_SIZE } });
      mkdirSync(out, { recursive: true });
      writeFileSync(cardFile(lang, out), withPngText(png, 'impeccable:prompt', cardOrigin(lang, said[lang]!)));
      await context.close();
    }
  } finally {
    await browser.close();
  }
  return said;
}

function parseArgs(argv: string[]): { langs: CardLang[]; out: string; chrome?: string } {
  const langs: CardLang[] = [];
  let out = join(ROOT, 'site/assets/media');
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
      for (const lang of langs) console.log(`${cardFile(lang, out)}: “${said[lang]!.title}”`);
    },
    (e: Error) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}

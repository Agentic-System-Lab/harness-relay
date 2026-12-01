import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pngChunks, pngText } from '../scripts/demo/stills';
import {
  CARD_LANGS,
  CARD_SIZE,
  cardDigest,
  cardFile,
  cardPage,
  cardUrl,
  cardVersion,
  SITE as CARD_SITE,
  stampPages,
  type CardText,
} from '../scripts/social-cards';
import { markupText, SITE, SITE_PAGES, unescapeHtml } from './site-pages';

/** What a landing page says where its social card takes its words from (scripts/social-cards.ts). */
function pageText(html: string): CardText {
  const words = (s: string) => markupText(s).replace(/\s+/g, ' ').trim();
  const reader = /<p class="hero-for">([\s\S]*?)<\/p>/.exec(html)?.[1];
  const title = /<h1 id="hero-title">([\s\S]*?)<\/h1>/.exec(html)?.[1];
  const lead = /<p class="lead hero-story">([\s\S]*?)<\/p>/.exec(html)?.[1];
  const question = /<button class="ask-example"[^>]*data-ask-fill="([^"]*)"/.exec(html)?.[1];
  // The first example's reply in the preview: its result card, then its decision card, up to the reply's end.
  const replies = html.slice(html.indexOf('data-mock-replies'));
  const result = /<div class="result-card">([\s\S]*?)<div class="decision-card"/.exec(replies)?.[1];
  const decision = /(<div class="decision-card"[\s\S]*?)<\/article>/.exec(replies)?.[1];
  if ([reader, title, lead, question, result, decision].includes(undefined)) throw new Error('The landing page has not all the card shows');
  return {
    reader: words(reader!),
    title: words(title!),
    lead: words(lead!),
    question: unescapeHtml(question!),
    result: words(result!),
    decision: words(decision!),
  };
}

describe('the social cards', () => {
  it('are published where the site is', () => {
    expect(CARD_SITE).toBe(SITE);
  });

  for (const lang of CARD_LANGS)
    describe(lang, () => {
      const html = readFileSync(cardPage(lang), 'utf8');
      const png = readFileSync(cardFile(lang));

      it('is a 1200×630 PNG, its origin kept in it', () => {
        const head = pngChunks(png)[0]!;
        expect(head.type).toBe('IHDR');
        expect([head.data.readUInt32BE(0), head.data.readUInt32BE(4)]).toEqual([CARD_SIZE.width, CARD_SIZE.height]);
        const origin = pngText(png, 'impeccable:prompt');
        expect(origin).toContain('scripts/social-cards.ts');
        expect(origin).toContain(lang === 'en' ? 'site/index.html' : 'site/zh-TW/index.html');
        expect(origin).toContain('no generated imagery');
      });

      it('says what its page says now: who it is for, its headline, sentence, first example, and that example’s result and decision cards (draw it again when they change)', () => {
        const said = pageText(html);
        // The design language's words (7.1), which the headline names no member in.
        expect(said.reader).toBe(lang === 'en' ? 'For power users of agents' : '給已經在用 agent 的進階使用者');
        expect(said.title).toBe(lang === 'en' ? 'Trust your work to an AI team' : '把事情放心交給一支 AI 團隊');
        expect(said.decision).toContain(lang === 'en' ? 'Needs your decision' : '需要你決定');
        expect(pngText(png, 'impeccable:prompt')).toContain(`Says: ${cardDigest(said)}\n`);
      });

      it('is named by every page of its language at its current version, which social media fetch again when it changes', () => {
        const url = cardUrl(lang);
        expect(url).toBe(`${SITE}assets/media/og-${lang}.png?v=${cardVersion(png)}`);
        const pages = SITE_PAGES.filter((page) => page.lang === lang);
        expect(pages.length).toBeGreaterThan(2);
        for (const page of pages) {
          const head = readFileSync(new URL(`../${page.file}`, import.meta.url), 'utf8');
          expect(head, page.file).toContain(`<meta property="og:image" content="${url}" />`);
          expect(head, page.file).toContain(`<meta property="og:image:width" content="${CARD_SIZE.width}" />`);
          expect(head, page.file).toContain(`<meta property="og:image:height" content="${CARD_SIZE.height}" />`);
          expect(head, page.file).toContain('<meta name="twitter:card" content="summary_large_image" />');
          // No page names an older version, or the card without one.
          const named = [...head.matchAll(/assets\/media\/og-[^"\s]*/g)].map((m) => m[0]);
          expect(new Set(named), page.file).toEqual(new Set([`assets/media/og-${lang}.png?v=${cardVersion(png)}`]));
        }
      });
    });

  it('takes a digest of all it says: a change to any of it is another card', () => {
    const text = {
      reader: 'For power users of agents',
      title: 'Trust your work to an AI team',
      lead: 'Say the result you want.',
      question: 'Plan a trip',
      result: 'trip.pdf',
      decision: 'Send it?',
    };
    const digest = cardDigest(text);
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    for (const key of Object.keys(text) as (keyof CardText)[]) expect(cardDigest({ ...text, [key]: `${text[key]}!` })).not.toBe(digest);
  });

  it('versions a card by its picture, and writes its new address into the pages that name it, whatever version they named', () => {
    expect(cardVersion(Buffer.from('a'))).not.toBe(cardVersion(Buffer.from('b')));
    expect(cardVersion(Buffer.from('a'))).toMatch(/^[0-9a-f]{10}$/);
    const site = mkdtempSync(join(tmpdir(), 'relay-cards-'));
    try {
      const page = (url: string) => `<meta property="og:image" content="${url}" />\n"image": "${url}"\n`;
      writeFileSync(join(site, 'old.html'), page(`${SITE}assets/media/og-en.png`));
      writeFileSync(join(site, 'versioned.html'), page(`${SITE}assets/media/og-en.png?v=0123456789`));
      writeFileSync(join(site, 'other.html'), page(`${SITE}assets/media/og-zh-TW.png?v=0123456789`));
      writeFileSync(join(site, 'notes.txt'), page(`${SITE}assets/media/og-en.png`));
      const url = `${SITE}assets/media/og-en.png?v=abcdef0123`;
      expect(stampPages('en', url, site).length).toBe(2);
      expect(readFileSync(join(site, 'old.html'), 'utf8')).toBe(page(url));
      expect(readFileSync(join(site, 'versioned.html'), 'utf8')).toBe(page(url));
      // Another language's card, and what is not a page, stay as they were.
      expect(readFileSync(join(site, 'other.html'), 'utf8')).toBe(page(`${SITE}assets/media/og-zh-TW.png?v=0123456789`));
      expect(readFileSync(join(site, 'notes.txt'), 'utf8')).toBe(page(`${SITE}assets/media/og-en.png`));
      expect(stampPages('en', url, site)).toEqual([]);
    } finally {
      rmSync(site, { recursive: true, force: true });
    }
  });
});

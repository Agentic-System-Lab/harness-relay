import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pngChunks, pngText } from '../scripts/demo/stills';
import { CARD_LANGS, CARD_SIZE, cardDigest, cardFile, cardPage, type CardText } from '../scripts/social-cards';
import { markupText, unescapeHtml } from './site-pages';

/** What a landing page says where its social card takes its words from (scripts/social-cards.ts). */
function pageText(html: string): CardText {
  const title = /<h1 id="hero-title">([\s\S]*?)<\/h1>/.exec(html)?.[1];
  const lead = /<p class="lead hero-story">([\s\S]*?)<\/p>/.exec(html)?.[1];
  const question = /<button class="ask-example"[^>]*data-ask-fill="([^"]*)"/.exec(html)?.[1];
  if (title === undefined || lead === undefined || question === undefined)
    throw new Error('The landing page has no headline, sentence or example');
  const words = (s: string) => markupText(s).replace(/\s+/g, ' ').trim();
  return { title: words(title), lead: words(lead), question: unescapeHtml(question) };
}

describe('the social cards', () => {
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

      it('says what its page says now: its headline, its sentence and its first example (draw it again when they change)', () => {
        const said = pageText(html);
        // The design language's words (7.1), which the headline names no member in.
        expect(said.title).toBe(lang === 'en' ? 'Hand your work to an AI team' : '把事情交給一支 AI 團隊');
        expect(pngText(png, 'impeccable:prompt')).toContain(`Says: ${cardDigest(said)}\n`);
      });

      it('is the picture its page gives social media', () => {
        expect(html).toContain(
          `<meta property="og:image" content="https://agentic-system-lab.github.io/harness-relay/assets/media/og-${lang}.png" />`,
        );
        expect(html).toContain(`<meta property="og:image:width" content="${CARD_SIZE.width}" />`);
        expect(html).toContain(`<meta property="og:image:height" content="${CARD_SIZE.height}" />`);
        expect(html).toContain('<meta name="twitter:card" content="summary_large_image" />');
      });
    });

  it('takes a digest of all three: a change to any of them is another card', () => {
    const text = { title: 'Hand your work to an AI team', lead: 'Say the result you want.', question: 'Plan a trip' };
    const digest = cardDigest(text);
    expect(digest).toMatch(/^[0-9a-f]{16}$/);
    for (const key of ['title', 'lead', 'question'] as const) expect(cardDigest({ ...text, [key]: `${text[key]}!` })).not.toBe(digest);
  });
});

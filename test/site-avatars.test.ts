import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { countLabel, filterAvatars, nextTabIndex, safeSpriteSrc, wire } from '../site/assets/avatars.js';
import { indexPage, pageToMarkdown, searchDocs } from '../site/assets/docs.js';
import { AVATAR_OUTFITS, AVATAR_SPECIES } from '../src/shared/avatar';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

// The member characters & role outfits docs page (site/docs/avatars/ and site/zh-TW/docs/avatars/):
// keeps all 108 site sprites in sync with src/web/public/avatars/, verifies both language pages list
// every species and outfit with the app's own localized names, checks Markdown/search cleanliness,
// and tests the gallery's pure helpers and defensive DOM wiring.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const readBin = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url));
const exists = (path: string) => existsSync(new URL(`../${path}`, import.meta.url));

describe('site avatars docs gallery helpers', () => {
  const sample = [
    { species: 'claude', outfit: 'default', searchText: 'Claude Code Ember Fox Classic look default' },
    { species: 'claude', outfit: 'lead', searchText: 'Claude Code Ember Fox Lead regalia coordinator' },
    { species: 'codex', outfit: 'reviewer', searchText: 'Codex Horned Owl Inspector gear audit qa' },
    { species: 'acp', outfit: 'security', searchText: 'Custom ACP Aero Hare-Bot Guardian gear sandbox' },
  ];

  it('filters by member, outfit, and multi-term case-insensitive search queries', () => {
    expect(filterAvatars(sample)).toHaveLength(4);
    expect(filterAvatars(sample, { species: 'claude' }).map((i) => i.outfit)).toEqual(['default', 'lead']);
    expect(filterAvatars(sample, { outfit: 'reviewer' }).map((i) => i.species)).toEqual(['codex']);
    expect(filterAvatars(sample, { species: 'claude', outfit: 'lead' })).toHaveLength(1);
    expect(filterAvatars(sample, { species: 'codex', outfit: 'lead' })).toEqual([]);
    expect(filterAvatars(sample, { query: '  OWL   AUDIT ' }).map((i) => i.species)).toEqual(['codex']);
    expect(filterAvatars(sample, { query: 'fox sandbox' })).toEqual([]);
  });

  it('navigates WAI-ARIA horizontal tabs with arrow, Home, and End keys', () => {
    expect(nextTabIndex(0, 'ArrowRight', 2)).toBe(1);
    expect(nextTabIndex(1, 'ArrowRight', 2)).toBe(0);
    expect(nextTabIndex(0, 'ArrowLeft', 2)).toBe(1);
    expect(nextTabIndex(1, 'Home', 2)).toBe(0);
    expect(nextTabIndex(0, 'End', 2)).toBe(1);
    expect(nextTabIndex(0, 'Enter', 2)).toBeNull();
    expect(nextTabIndex(0, 'ArrowRight', 0)).toBeNull();
  });

  it('formats filtered counts in both languages', () => {
    expect(countLabel(9, 108, 'Showing {shown} of {total}')).toBe('Showing 9 of 108');
    expect(countLabel(0, 108, '顯示 {shown} / {total} 張')).toBe('顯示 0 / 108 張');
  });

  it('validates sprite URLs strictly against closed allowlists', () => {
    expect(safeSpriteSrc('../../assets/avatars', 'claude', 'lead')).toBe('../../assets/avatars/claude/lead.webp');
    expect(safeSpriteSrc('../../../assets/avatars/', 'acp', 'default')).toBe('../../../assets/avatars/acp/default.webp');
    expect(safeSpriteSrc('javascript:alert(1)//', 'claude', 'lead')).toBeNull();
    expect(safeSpriteSrc('https://evil.example', 'claude', 'lead')).toBeNull();
    expect(safeSpriteSrc('../../assets/avatars', '../evil', 'lead')).toBeNull();
    expect(safeSpriteSrc('../../assets/avatars', 'claude', 'lead" onerror="x')).toBeNull();
  });

  it('handles missing documents, absent gallery containers, and malformed JSON safely in wire()', () => {
    expect(() => wire(null)).not.toThrow();
    const emptyDoc = { querySelector: () => null } as unknown as Document;
    expect(() => wire(emptyDoc)).not.toThrow();
    const badJsonDoc = {
      querySelector: (selector: string) =>
        selector === '[data-avatar-gallery]' ? {} : selector === '[data-avatar-data]' ? { textContent: '{not valid json' } : null,
    } as unknown as Document;
    expect(() => wire(badJsonDoc)).not.toThrow();
  });
});

describe('site avatars sprites and bilingual docs pages', () => {
  it('ships all 108 WebP sprites byte-identical to the app sprites, each with a valid provenance sidecar', () => {
    expect(AVATAR_SPECIES).toHaveLength(12);
    expect(AVATAR_OUTFITS).toHaveLength(9);
    for (const species of AVATAR_SPECIES) {
      for (const outfit of AVATAR_OUTFITS) {
        const appPath = `src/web/public/avatars/${species}/${outfit}.webp`;
        const sitePath = `site/assets/avatars/${species}/${outfit}.webp`;
        const sidecarPath = `${sitePath}.json`;
        expect(exists(sitePath), sitePath).toBe(true);
        expect(exists(sidecarPath), sidecarPath).toBe(true);
        expect(readBin(sitePath).equals(readBin(appPath)), `${sitePath} matches ${appPath}`).toBe(true);
        const meta = JSON.parse(read(sidecarPath)) as { prompt?: string; createdAt?: string };
        expect(meta.prompt, sidecarPath).toContain(species);
        expect(meta.prompt, sidecarPath).toContain(outfit);
        expect(meta.createdAt, sidecarPath).toBeTruthy();
      }
    }
  });

  it.each([
    ['en', 'site/docs/avatars/index.html', '../../assets/avatars', en],
    ['zh-TW', 'site/zh-TW/docs/avatars/index.html', '../../../assets/avatars', zhTW],
  ] as const)('lists every species and outfit in %s with the app locale names and loads avatars.js', (_lang, file, basePath, locale) => {
    const html = read(file);
    expect(html).toContain(`<script type="module" src="${basePath.replace('/avatars', '/avatars.js')}"></script>`);
    expect(html).not.toMatch(/class="pill[" ]/);

    const dataMatch = html.match(/<script type="application\/json" data-avatar-data>([\s\S]*?)<\/script>/);
    expect(dataMatch, `${file} embedded avatar JSON`).not.toBeNull();
    const payload = JSON.parse(dataMatch![1]) as {
      basePath: string;
      members: { id: string; name: string }[];
      outfits: { id: string; name: string }[];
    };
    expect(payload.basePath).toBe(basePath);
    expect(payload.members.map((m) => m.id)).toEqual([...AVATAR_SPECIES]);
    expect(payload.outfits.map((o) => o.id)).toEqual([...AVATAR_OUTFITS]);

    for (const species of AVATAR_SPECIES) {
      const expectedName = locale.avatars.species[species];
      expect(payload.members.find((m) => m.id === species)?.name, `${file} species ${species}`).toBe(expectedName);
      expect(html, `${file} species ${species}`).toContain(expectedName);
      for (const outfit of AVATAR_OUTFITS) {
        expect(html, `${file} matrix button ${species}:${outfit}`).toContain(`data-avatar-open="${species}:${outfit}"`);
        expect(html, `${file} sprite ${species}/${outfit}`).toContain(`${basePath}/${species}/${outfit}.webp`);
      }
    }

    for (const outfit of AVATAR_OUTFITS) {
      const expectedOutfit = locale.avatars.outfits[outfit];
      expect(payload.outfits.find((o) => o.id === outfit)?.name, `${file} outfit ${outfit}`).toBe(expectedOutfit);
      expect(html, `${file} outfit ${outfit}`).toContain(expectedOutfit);
    }
  });

  it.each([
    ['en', 'site/docs/avatars/index.html', 'https://harnessrelay.app/docs/avatars/', 'Ember Fox', 'Lead regalia', 'Classic lookdefault'],
    [
      'zh-TW',
      'site/zh-TW/docs/avatars/index.html',
      'https://harnessrelay.app/zh-TW/docs/avatars/',
      '暖焰靈狐',
      '首席領航裝',
      '預設原畫造型default',
    ],
  ] as const)(
    'produces clean docs search hits and Markdown copy in %s without gallery chrome',
    (_lang, file, url, mascot, outfit, mashed) => {
      const html = read(file);
      const indexed = { href: url, ...indexPage(html) };

      const mascotHit = searchDocs([indexed], mascot)[0];
      expect(mascotHit?.id).toBe('members');
      const outfitHit = searchDocs([indexed], outfit)[0];
      expect(outfitHit?.id).toBe('outfits');

      const md = pageToMarkdown(html, url);
      expect(md).toContain(mascot);
      expect(md).toContain(outfit);
      expect(md).not.toContain(mashed);
      expect(md).not.toContain('|  |  |  |');
      expect(md).not.toContain('No matching characters or outfits');
      expect(md).not.toContain('沒有符合條件的角色或服裝');
      expect(md).not.toContain('Click any character to inspect details');
      expect(md).not.toContain('點任一張角色圖看詳細說明');
    },
  );

  it('links to the characters and outfits gallery from Add members in both languages', () => {
    for (const file of ['site/docs/agents/index.html', 'site/zh-TW/docs/agents/index.html']) {
      const html = read(file);
      const section = html.slice(
        html.indexOf('<section id="character-avatars"'),
        html.indexOf('</section>', html.indexOf('<section id="character-avatars"')),
      );
      expect(section, file).toContain('href="../avatars/"');
    }
  });
});

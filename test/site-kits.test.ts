import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { RECOMMENDED_TOOLS, SCENARIO_KITS } from '../src/shared/recommendedTools';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import { unescapeHtml } from './site-pages';

// The landing page's Recommended scenario kits showcase (#kits, site/DESIGN-GUIDELINES.md): keeps both
// languages in step with src/shared/recommendedTools.ts and the app's locale strings, verifies ARIA tab
// wiring and interactive preview controls, and checks the responsive and no-JS styles.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = read('site/assets/site.css');
const js = read('site/assets/site.js');
const PAGES = [
  { file: 'site/index.html', lang: 'en' as const, loc: en.tools.recommendations },
  { file: 'site/zh-TW/index.html', lang: 'zh-TW' as const, loc: zhTW.tools.recommendations },
];

const byId = new Map(RECOMMENDED_TOOLS.map((tool) => [tool.id, tool]));

const kitsSection = (html: string) => {
  const match = html.match(/<section class="section" id="kits"[\s\S]*?<\/section>/);
  expect(match, 'the #kits section').not.toBeNull();
  return match![0];
};

describe("the landing page's scenario kits showcase", () => {
  it('sits right above Use cases, with all thirteen kits and every single tool rendered in both languages', () => {
    for (const { file, lang, loc } of PAGES) {
      const html = read(file);
      expect(html.indexOf('id="ai-native"'), file).toBeLessThan(html.indexOf('id="kits"'));
      expect(html.indexOf('id="kits"'), file).toBeLessThan(html.indexOf('id="use-cases"'));

      const section = kitsSection(html);
      // Never reuse .pill (reserved for member pills, checked by test/site-theme.test.ts).
      expect(section.match(/class="pill[" ]/g), file).toBeNull();

      const tabs = [
        ...section.matchAll(
          /<button class="kit-tab"[^>]*id="kit-tab-([\w-]+)"[^>]*aria-controls="kit-panel-\1"[^>]*data-kit-tab="\1"><span class="kit-tab-name">([^<]+)<\/span><span class="kit-tab-count">(\d+)<\/span><\/button>/g,
        ),
      ];
      expect(
        tabs.map((m) => m[1]),
        file,
      ).toEqual(SCENARIO_KITS.map((k) => k.id));

      const panels = [
        ...section.matchAll(
          /<article class="ui kit-panel(?: is-active)?" id="kit-panel-([\w-]+)" role="tabpanel" aria-labelledby="kit-tab-\1" data-kit-panel="\1">([\s\S]*?)<\/article>/g,
        ),
      ];
      expect(
        panels.map((m) => m[1]),
        file,
      ).toEqual(SCENARIO_KITS.map((k) => k.id));

      const expectedCatalog =
        lang === 'en'
          ? `${SCENARIO_KITS.length} kits · ${RECOMMENDED_TOOLS.length} tools`
          : `${SCENARIO_KITS.length} 種情境 · ${RECOMMENDED_TOOLS.length} 項工具`;

      SCENARIO_KITS.forEach((kit, idx) => {
        const where = `${file} ${kit.id}`;
        const copy = loc.kits[kit.id];
        expect(unescapeHtml(tabs[idx][2]), where).toBe(copy.name);
        expect(Number(tabs[idx][3]), where).toBe(kit.items.length);

        const body = panels[idx][2];
        expect(body, where).toContain(`<span class="kit-panel-catalog">${expectedCatalog}</span>`);
        expect(unescapeHtml(body.match(/<h3>([^<]+)<\/h3>/)?.[1] ?? ''), where).toBe(copy.name);
        expect(body, where).toContain('data-kit-apply');
        expect(body, where).toContain('href="docs/tools/#recommended-kits"');

        // Every tool in the kit is rendered inside its scrollable list in exact catalog order.
        const renderedIds = [...body.matchAll(/<li class="kit-item" data-kit-item="([^"]+)"/g)].map((m) => m[1]);
        expect(renderedIds, where).toEqual([...kit.items]);

        const counts = { skill: 0, mcp: 0, cli: 0, relay: 0 };
        for (const id of kit.items) counts[byId.get(id)!.kind]++;
        if (lang === 'en') {
          expect(body, where).toContain(`<li class="chip">${counts.skill} offline ${counts.skill === 1 ? 'skill' : 'skills'}</li>`);
          expect(body, where).toContain(`<li class="chip">${counts.mcp} HTTPS ${counts.mcp === 1 ? 'MCP' : 'MCPs'}</li>`);
          expect(body, where).toContain(`<li class="chip">${counts.cli} local ${counts.cli === 1 ? 'CLI' : 'CLIs'}</li>`);
          expect(body, where).toContain(`<li class="chip">${counts.relay} built-in ${counts.relay === 1 ? 'app' : 'apps'}</li>`);
        } else {
          expect(body, where).toContain(`<li class="chip">${counts.skill} 個離線技能</li>`);
          expect(body, where).toContain(`<li class="chip">${counts.mcp} 個 HTTPS MCP</li>`);
          expect(body, where).toContain(`<li class="chip">${counts.cli} 個本機 CLI</li>`);
          expect(body, where).toContain(`<li class="chip">${counts.relay} 個內建 App</li>`);
        }
      });
    }
  });

  it('wires tab switching, keyboard navigation, and the on-demand preview toggle with clean no-JS and mobile fallbacks', () => {
    expect(js).toContain("document.querySelector('[data-kits]')");
    expect(js).toContain("closest('[data-kit-apply]')");
    expect(js).toContain("panel.classList.toggle('is-applied')");

    expect(css).toContain('html:not(.js) .kit-apply {\n  display: none;\n}');
    expect(css).toContain('.js .kit-panel:not(.is-active) {\n  display: none;\n}');
    expect(css).toMatch(/\.kit-tab \{[\s\S]*?min-height: 44px;/);
    expect(css).toMatch(/\.kit-apply \{[\s\S]*?min-height: 44px;/);
    // The complete tool list scrolls inside its card with edge fades.
    const itemsRule = css.slice(css.indexOf('\n.kit-items {'), css.indexOf('}', css.indexOf('\n.kit-items {')));
    expect(itemsRule).toContain('overflow-y: auto;');
    expect(itemsRule).toContain('overscroll-behavior: contain;');
    expect(itemsRule).toContain('max-height:');
    expect(css).toContain('.kit-items.more-below {');
    // Narrow screens collapse to one column and pick a kit from a dropdown, not a sideways strip.
    const narrow = css.slice(css.indexOf('@media (max-width: 920px) {'), css.indexOf('\n}\n', css.indexOf('@media (max-width: 920px) {')));
    expect(narrow).toContain('.js .kits-stage {');
    expect(narrow).toContain('.js .kits-rail {\n    display: none;');
    expect(narrow).toContain('.js .kit-picker {\n    display: block;');
    expect(narrow).not.toContain('overflow-x: auto');
    expect(js).toContain("picker.className = 'kit-picker'");
    expect(js).toContain("button.setAttribute('aria-haspopup', 'listbox')");
  });
});

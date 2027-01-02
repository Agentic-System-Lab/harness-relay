import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXTERNAL_BOT_ALL_TOOLS } from '../src/shared/externalBots';

// The landing page's External Bots showcase (#external-bots, site/DESIGN-GUIDELINES.md): verifies
// both languages stay in step on supported personal assistants, all five scenarios, real MCP tool
// names from src/shared/externalBots.ts, ARIA tab wiring, and responsive / no-JS fallbacks.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const css = read('site/assets/site.css');
const js = read('site/assets/site.js');
const PAGES = [
  { file: 'site/index.html', lang: 'en' as const },
  { file: 'site/zh-TW/index.html', lang: 'zh-TW' as const },
];

const EXPECTED_SCENARIOS = ['commute', 'project-inspect', 'single-task', 'project-extend', 'new-project'] as const;
const EXPECTED_ASSISTANTS = ['Grok Bot', 'Claude Duet', 'OpenAI Dot', 'Meta Muse'] as const;
const KNOWN_TOOLS = new Set<string>(EXTERNAL_BOT_ALL_TOOLS);

const botsSection = (html: string) => {
  const match = html.match(/<section class="section" id="external-bots"[\s\S]*?<\/section>/);
  expect(match, 'the #external-bots section').not.toBeNull();
  return match![0];
};

describe("the landing page's external personal assistant bots showcase", () => {
  it('sits between #more and #safety with all four personal assistants, five scenarios, and valid MCP tool names in both languages', () => {
    for (const { file } of PAGES) {
      const html = read(file);
      expect(html.indexOf('id="more"'), file).toBeLessThan(html.indexOf('id="external-bots"'));
      expect(html.indexOf('id="external-bots"'), file).toBeLessThan(html.indexOf('id="safety"'));

      const section = botsSection(html);
      // Never reuse .pill (reserved for team member pills, checked by test/site-theme.test.ts).
      expect(section.match(/class="pill[" ]/g), file).toBeNull();

      for (const assistant of EXPECTED_ASSISTANTS) {
        expect(section, `${file} ${assistant}`).toContain(assistant);
      }

      const tabs = [
        ...section.matchAll(
          /<button[\s\S]*?id="bot-tab-([\w-]+)"[\s\S]*?aria-controls="bot-panel-\1"[\s\S]*?data-bot-tab="\1"[\s\S]*?<\/button>/g,
        ),
      ];
      expect(
        tabs.map((m) => m[1]),
        file,
      ).toEqual([...EXPECTED_SCENARIOS]);

      const panels = [
        ...section.matchAll(
          /<article[\s\S]*?id="bot-panel-([\w-]+)"[\s\S]*?role="tabpanel"[\s\S]*?aria-labelledby="bot-tab-\1"[\s\S]*?data-bot-panel="\1"[\s\S]*?<\/article>/g,
        ),
      ];
      expect(
        panels.map((m) => m[1]),
        file,
      ).toEqual([...EXPECTED_SCENARIOS]);

      // Every relay_* MCP tool name referenced in the section must exist in src/shared/externalBots.ts.
      const referencedTools = [...new Set([...section.matchAll(/<code>(relay_[a-z_]+)<\/code>/g)].map((m) => m[1]))];
      expect(referencedTools.length, file).toBeGreaterThanOrEqual(11);
      for (const tool of referencedTools) {
        expect(KNOWN_TOOLS.has(tool), `${file}: unknown MCP tool ${tool}`).toBe(true);
      }

      // Links to the setup guide in the docs.
      expect(section, file).toContain('href="docs/external-bots/"');
    }
  });

  it('wires scenario tabs, assistant dropdown selector, and mobile picker with clean no-JS and responsive fallbacks', () => {
    expect(js).toContain("document.getElementById('external-bots')");
    expect(js).toContain("querySelector('[data-bot-client-select]')");
    expect(js).toContain("picker.className = 'bot-picker'");

    expect(css).toContain('.js .bot-panel:not(.is-active) {\n  display: none;\n}');
    expect(css).toMatch(/\.bot-tab \{[\s\S]*?min-height: 48px;/);
    expect(css).toMatch(/\.bot-client-select \{[\s\S]*?min-height: 44px;/);
    const narrow = css.slice(css.indexOf('@media (max-width: 920px) {'), css.indexOf('\n}\n', css.indexOf('@media (max-width: 920px) {')));
    expect(narrow).toContain('.js .bots-stage {');
    expect(narrow).toContain('.js .bots-rail {\n    display: none;');
    expect(narrow).toContain('.js .bot-picker {\n    display: block;');
  });
});

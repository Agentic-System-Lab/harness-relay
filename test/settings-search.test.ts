import { describe, expect, it } from 'vitest';
import { PROVIDERS, PROVIDER_LABEL, isOpenProvider } from '../src/shared/types';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import { LIMIT_GROUPS, limitGroupAnchor } from '../src/web/runtimeLimits';
import {
  APPS_ITEMS,
  CATEGORY_SECTIONS,
  LIBRARY_ITEMS,
  OAUTH_SETTINGS,
  SETTINGS_CATEGORIES,
  categoryOf,
  itemHref,
  routeFromHash,
  settingsHref,
} from '../src/web/route';
import {
  BACKENDS_ROWS,
  HOME_SCREEN_ROWS,
  LABS_ROWS,
  LEAD_ROWS,
  SESSIONS_ROWS,
  VOICE_DIARIZATION_ANCHOR,
  envAnchor,
  entryHref,
  entryShown,
  keywordList,
  searchSettings,
  settingsEntries,
  settingsTerms,
  type SettingsEntry,
} from '../src/web/settingsSearch';
import { SCENARIO_KITS } from '../src/shared/recommendedTools';

const entries = { en: settingsEntries(en), 'zh-TW': settingsEntries(zhTW) };
const ids = (list: SettingsEntry[]) => list.map((e) => e.id);
const first = (lang: keyof typeof entries, query: string) => searchSettings(entries[lang], query)[0]?.id;

describe('settings search: what it finds', () => {
  it.each(Object.entries(entries))('lists every card, every row of Apps and tools, and the folded rows, once each (%s)', (_, list) => {
    expect(new Set(ids(list)).size).toBe(list.length);
    // Every card a category holds (its own top aside, but Apps' and Plan & license's, which are their card's too).
    const cards = SETTINGS_CATEGORIES.flatMap((c) => CATEGORY_SECTIONS[c].filter((s) => s === 'apps' || s === 'plan' || s !== c));
    for (const section of cards)
      expect(
        list.some((e) => e.section === section && !e.item && !e.anchor),
        section,
      ).toBe(true);
    for (const item of [...APPS_ITEMS, ...LIBRARY_ITEMS])
      expect(
        list.filter((e) => e.item === item),
        item,
      ).toHaveLength(1);
    for (const anchor of [
      ...Object.values(LEAD_ROWS),
      ...Object.values(BACKENDS_ROWS),
      ...Object.values(LABS_ROWS),
      ...Object.values(SESSIONS_ROWS),
      ...Object.values(HOME_SCREEN_ROWS),
      VOICE_DIARIZATION_ANCHOR,
      ...PROVIDERS.filter((p) => !isOpenProvider(p)).map(envAnchor),
      OAUTH_SETTINGS,
      ...LIMIT_GROUPS.map((g) => limitGroupAnchor(g.id)),
    ])
      expect(
        list.filter((e) => e.anchor === anchor),
        anchor,
      ).toHaveLength(1);
    for (const kit of SCENARIO_KITS) {
      expect(
        list.filter((e) => e.id === `apps#recommended-kit:${kit.id}`),
        kit.id,
      ).toHaveLength(1);
    }
    for (const p of PROVIDERS) expect(list.find((e) => e.id === p)?.title).toBe(PROVIDER_LABEL[p]);
  });

  it('lists them in the same order in both languages, each with a name, a sentence, a place and other words', () => {
    expect(ids(entries.en)).toEqual(ids(entries['zh-TW']));
    for (const list of Object.values(entries)) {
      for (const e of list) {
        expect(e.title.trim(), e.id).not.toBe('');
        expect(e.description.trim(), e.id).not.toBe('');
        expect(e.keywords.length, e.id).toBeGreaterThan(0);
        expect(e.where.length, e.id).toBeGreaterThan(0);
      }
    }
  });

  it('places each one in the category that holds its card, as the page names it (or Settings for header actions)', () => {
    for (const [lang, list] of Object.entries(entries)) {
      const t = lang === 'en' ? en : zhTW;
      for (const e of list) {
        expect(e.where[0], e.id).toBe(e.section === 'tour' ? t.settings.title : t.settings.categories[categoryOf(e.section)]);
      }
    }
    const mail = entries.en.find((e) => e.id === 'mail')!;
    expect(mail.where).toEqual(['Tools', 'Mail and calendar']);
    expect(entries.en.find((e) => e.id === 'mcp')!.where).toEqual(['Tools', 'Tool library']);
    expect(entries['zh-TW'].find((e) => e.id === 'lead#longTerm')!.where).toEqual(['成員', '首席成員']);
    expect(entries.en.find((e) => e.id === 'tour')?.first).toBeUndefined();
    expect(entries['zh-TW'].find((e) => e.id === 'tour')?.first).toBeUndefined();
  });

  it('leads each one where its own link does: a row of Apps and tools to its row, the others to their card', () => {
    for (const e of entries.en) {
      const href = entryHref(e);
      expect(href, e.id).toBe(e.item ? itemHref(e.item) : settingsHref(e.section));
      // An address this version knows, which opens that card (or row) in its category.
      expect(routeFromHash(href), e.id).toEqual({ page: 'settings', section: e.section, ...(e.item ? { item: e.item } : {}) });
    }
    expect(entryHref(entries.en.find((e) => e.id === 'computer')!)).toBe('#/settings/apps/computer');
    expect(entryHref(entries.en.find((e) => e.id === 'jobs')!)).toBe('#/settings/tools/jobs');
    expect(entryHref(entries.en.find((e) => e.id === 'lead#longTerm')!)).toBe('#/settings/lead');
    expect(entryHref(entries.en.find((e) => e.id === 'apps#oauth')!)).toBe('#/settings/apps');
  });

  it('reads the locales’ other words, separated by commas, ideographic commas or 、', () => {
    expect(keywordList(' dark mode, light ,, 深色，淺色、夜間 ')).toEqual(['dark mode', 'light', '深色', '淺色', '夜間']);
    expect(keywordList('')).toEqual([]);
    expect(Object.keys(en.settings.search.keywords).sort()).toEqual(Object.keys(zhTW.settings.search.keywords).sort());
  });
});

describe('settings search: ranking', () => {
  it('finds nothing for an empty search, or one of spaces', () => {
    expect(searchSettings(entries.en, '')).toEqual([]);
    expect(searchSettings(entries.en, '   ')).toEqual([]);
    expect(settingsTerms('  ')).toEqual([]);
  });

  it('puts the name that matches first, ignoring case and full-width letters', () => {
    expect(first('en', 'labs')).toBe('labs');
    expect(first('en', 'LABS')).toBe('labs');
    expect(first('en', 'ｌａｂｓ')).toBe('labs');
    expect(first('en', 'sandbox')).toBe('sandboxes');
    expect(first('en', 'voice')).toBe('voice');
    expect(first('en', 'mcp')).toBe('mcp');
    expect(first('en', 'Codex')).toBe('codex');
    expect(first('zh-TW', '沙箱')).toBe('sandboxes');
    expect(first('zh-TW', '語音')).toBe('voice');
    expect(first('zh-TW', '實驗室')).toBe('labs');
  });

  it('finds a setting by the words people use for it, in either language', () => {
    expect(first('en', 'dark mode')).toBe('theme');
    expect(first('zh-TW', '深色')).toBe('theme');
    expect(first('zh-TW', 'dark')).toBe('theme');
    expect(first('en', 'Gmail')).toBe('mail');
    expect(first('zh-TW', '信箱')).toBe('mail');
    expect(first('en', 'Ollama')).toBe('backends#ollama');
    expect(first('zh-TW', 'Ollama')).toBe('backends#ollama');
    expect(first('en', 'OAuth')).toBe('apps#oauth');
    expect(first('zh-TW', '密鑰')).toBe('handoffs');
    expect(first('en', 'deploy')).toBe('publish');
    expect(first('zh-TW', '手機')).toBe('home-screen');
    expect(ids(searchSettings(entries['zh-TW'], '手機'))).toContain('home-screen');
    expect(first('en', 'onboarding')).toBe('tour');
    expect(first('en', 'agy')).toBe('antigravity');
    expect(first('zh-TW', 'gemini')).toBe('antigravity');
    expect(first('en', 'CodeAct')).toBe('labs');
    expect(first('en', 'runtime limits')).toBe('limits');
    expect(first('en', 'RELAY_MAX_TEAM_AGENTS')).toBe('limits');
    expect(first('zh-TW', '執行上限')).toBe('limits');
    expect(first('zh-TW', '客製化')).toBe('limits');
    expect(first('en', 'team templates')).toBe('templates');
    expect(first('en', 'manage team templates')).toBe('templates');
    expect(first('en', 'templates')).toBe('templates');
    expect(first('en', 'teams')).toBe('templates');
    expect(first('en', 'Microsoft Teams')).toBe('teams');
    expect(first('zh-TW', '團隊範本')).toBe('templates');
    expect(first('zh-TW', '管理團隊範本')).toBe('templates');
    expect(first('zh-TW', '團隊')).toBe('templates');
    expect(first('zh-TW', '範本')).toBe('templates');
    expect(entries.en.find((e) => e.id === 'templates')!.where).toEqual(['Teams']);
    expect(entries['zh-TW'].find((e) => e.id === 'templates')!.where).toEqual(['團隊']);
    expect(entryHref(entries.en.find((e) => e.id === 'templates')!)).toBe('#/settings/templates');
  });

  it('needs every word to match somewhere in the same setting', () => {
    expect(ids(searchSettings(entries.en, 'mail password'))).toEqual(['mail']);
    expect(ids(searchSettings(entries['zh-TW'], '郵件 密碼'))).toEqual(['mail']);
    expect(searchSettings(entries.en, 'mail zzzz-nothing')).toEqual([]);
    expect(searchSettings(entries.en, 'qwertyuiop')).toEqual([]);
  });

  it('finds the folded rows of the lead member, and both memories, the lead member’s first by its name', () => {
    expect(first('en', 'long-term memory')).toBe('lead#longTerm');
    expect(first('zh-TW', '長期記憶')).toBe('lead#longTerm');
    const memories = ids(searchSettings(entries['zh-TW'], '記憶'));
    expect(memories.slice(0, 2).sort()).toEqual(['lead#longTerm', 'memory']);
    expect(first('en', 'name new chats')).toBe('lead#chatTitles');
    expect(first('en', 'agent config')).toBe('lead#config');
    expect(first('zh-TW', '自訂代理設定')).toBe('lead#config');
    expect(ids(searchSettings(entries.en, 'lead config'))).toContain('lead#config');
    expect(ids(searchSettings(entries['zh-TW'], '首席成員設定'))).toContain('lead#config');
    expect(first('zh-TW', '探索')).toBe('lead#suggestions');
    expect(first('en', 'focus reading')).toBe('lead#focus');
    expect(first('zh-TW', '重點閱讀')).toBe('lead#focus');
    expect(first('en', 'key points')).toBe('lead#focus');
  });

  it("finds Runtime limits' folded groups by their names and by the names and variables of the limits in them", () => {
    expect(first('en', 'RELAY_TURN_HEARTBEAT_MIN')).toBe('limits#recovery');
    expect(first('en', 'Silence before a turn is tried again')).toBe('limits#recovery');
    expect(first('zh-TW', '回合沒有動靜多久就重試')).toBe('limits#recovery');
    expect(first('en', 'RELAY_PAUSE_REMINDER_HOURS')).toBe('limits#automations');
    expect(first('en', 'RELAY_AUTONOMOUS_BUDGET_USD')).toBe('limits#automations');
    expect(first('en', 'RELAY_AUTONOMOUS_BUDGET_TOKENS')).toBe('limits#automations');
    expect(first('zh-TW', '自主執行的預設美金安全上限')).toBe('limits#automations');
    expect(first('zh-TW', '自動化等你回答多久就提醒')).toBe('limits#automations');
    expect(first('en', 'Wait before an event is sent again')).toBe('limits#automations');
    expect(first('zh-TW', '背景工作最長時限')).toBe('limits#jobs');
    const recovery = entries.en.find((e) => e.id === 'limits#recovery')!;
    expect(recovery).toMatchObject({ section: 'limits', anchor: 'settings-limits-recovery', title: 'Failures & restarts' });
    expect(recovery.where).toEqual(['Advanced', 'Runtime limits']);
  });

  it('keeps page order among results that match alike, and lists every member for what each card has', () => {
    const keys = ids(searchSettings(entries.en, 'API key'));
    const members = PROVIDERS.filter((p) => keys.includes(p));
    // Every member with a sign-in has API keys on its card; in page order among themselves.
    expect(members).toEqual(PROVIDERS.filter((p) => ['claude', 'codex', 'grok', 'cursor', 'antigravity', 'copilot', 'muse'].includes(p)));
    expect(keys.filter((k) => members.includes(k as never))).toEqual(members);
    // A category's name finds what it holds, after any name that matches.
    const advanced = ids(searchSettings(entries.en, 'advanced'));
    expect(advanced).toContain('labs');
    expect(advanced).toContain('sandboxes');
    expect(advanced).not.toContain('theme');
    const toolsCat = ids(searchSettings(entries.en, 'tools'));
    expect(toolsCat).toContain('mcp');
  });

  it('counts the words every member card shares less than a card’s own: an update is the version’s first', () => {
    expect(first('en', 'update')).toBe('version');
    expect(first('zh-TW', '更新')).toBe('version');
    expect(ids(searchSettings(entries.en, 'update'))).toContain('claude');
    expect(first('en', 'API key')).toBe('backends#keys');
    expect(ids(searchSettings(entries.en, 'API key'))).toContain('backends');
    // A member's own names still find it first.
    expect(first('en', 'anthropic')).toBe('claude');
  });

  it('takes at most eight words, without repeats, and none of marks alone', () => {
    expect(settingsTerms('a b c d e f g h i j')).toHaveLength(8);
    expect(settingsTerms('Mail mail MAIL')).toEqual(['mail']);
    // A mark alone would match nearly every sentence.
    expect(settingsTerms('. - ,')).toEqual([]);
    expect(searchSettings(entries.en, '.')).toEqual([]);
    expect(searchSettings(entries['zh-TW'], '、')).toEqual([]);
    expect(first('en', 'mail .')).toBe('mail');
  });

  it('puts a category’s first card first for the category’s name, before the cards named after it', () => {
    // Members' work history starts with the word; the members list is what Members is.
    expect(first('en', 'members')).toBe('overview');
    expect(first('zh-TW', '成員')).toBe('overview');
    expect(ids(searchSettings(entries.en, 'members'))[1]).toBe('sessions');
    expect(first('en', 'advanced')).toBe('version');
    expect(first('zh-TW', '進階')).toBe('version');
    // A card named as its category still comes first: Appearance (the theme) before the language.
    expect(first('en', 'appearance')).toBe('theme');
    expect(first('en', 'notifications')).toBe('notifications');
    expect(first('en', 'plan')).toBe('plan');
    expect(first('zh-TW', '方案與授權')).toBe('plan');
    expect(entries.en.find((e) => e.id === 'plan')!.where).toEqual(['Plan & license']);
    expect(entries['zh-TW'].find((e) => e.id === 'plan')!.where).toEqual(['方案與授權']);
  });

  it('finds a word in the plural as its singular, and the words people use to sign in and for limits', () => {
    expect(first('en', 'models')).toBe('backends');
    expect(first('en', 'endpoints')).toBe('backends#endpoints');
    expect(ids(searchSettings(entries.en, 'endpoints'))).toContain('backends');
    // As typed first: a plural that matches as it is keeps its own score.
    const exact = searchSettings(entries.en, 'servers');
    expect(exact[0]?.id).toBe('mcp');
    for (const word of ['login', 'logout', 'quota']) expect(first('en', word), word).toBe('claude');
    expect(first('en', 'credits')).toBe('copilot#limit');
    expect(first('en', 'workflows')).toBe('claude');
    expect(first('en', 'ultracode')).toBe('claude');
    expect(first('zh-TW', '額度')).toBe('claude');
    for (const word of ['暗黑模式', '佈景主題', '主題']) expect(first('zh-TW', word), word).toBe('theme');
    // A name in the plural finds what the name does; a word that ends in s as it is (canvas) is found as it is.
    expect(ids(searchSettings(entries.en, 'gmails'))).toEqual(ids(searchSettings(entries.en, 'gmail')));
    expect(first('en', 'canvas')).toBe('ui');
  });

  it('indexes per-turn/session limits only for CLIs in AGENT_LIMITS (including open agents) with their disclosure anchor', () => {
    const enHits = ids(searchSettings(entries.en, 'Cost limit per turn'));
    expect(enHits[0]).toBe('claude#limit');
    expect(enHits).not.toContain('codex');
    expect(enHits).not.toContain('grok');
    const zhHits = ids(searchSettings(entries['zh-TW'], '每一輪的費用上限'));
    expect(zhHits[0]).toBe('claude#limit');
    expect(zhHits).not.toContain('codex');
    const claudeLimit = entries.en.find((e) => e.id === 'claude#limit')!;
    expect(claudeLimit).toMatchObject({ section: 'claude', anchor: 'settings-limit-claude', where: ['Members', 'Anthropic Claude Code'] });
    const openIds = entries.en.filter((e) => e.id.endsWith('#limit')).map((e) => e.id);
    expect(openIds).toEqual(['claude#limit', 'copilot#limit', 'opencode#limit', 'goose#limit']);
    const stepHits = ids(searchSettings(entries.en, 'steps per turn'));
    expect(stepHits).toContain('opencode#limit');
  });

  it('finds all Settings subheadings and every scenario kit, skill, and official MCP server in both languages', () => {
    // Subheadings across Model connections, Labs, Sessions, Voice, and Phone/Home Screen.
    expect(first('en', 'API keys for open-source members')).toBe('backends#keys');
    expect(first('zh-TW', '開源成員的 API Key')).toBe('backends#keys');
    expect(first('en', 'Ollama (local)')).toBe('backends#ollama');
    expect(first('zh-TW', 'Ollama（本機）')).toBe('backends#ollama');
    expect(first('en', 'Custom endpoints')).toBe('backends#endpoints');
    expect(first('zh-TW', '自訂端點')).toBe('backends#endpoints');
    expect(first('en', 'Decision model')).toBe('labs#decision');
    expect(first('zh-TW', '決策模型')).toBe('labs#decision');
    expect(first('en', "How members use Harness Relay's tools")).toBe('labs#tools');
    expect(first('zh-TW', '成員怎麼使用 Harness Relay 的工具')).toBe('labs#tools');
    expect(first('en', 'Multi-speaker diarization')).toBe('voice#diarization');
    expect(first('zh-TW', '多人語者區分')).toBe('voice#diarization');
    expect(first('en', 'Add to Home Screen')).toBe('home-screen#install');
    expect(first('zh-TW', '加入主畫面')).toBe('home-screen#install');
    expect(first('en', 'Device notifications')).toBe('home-screen#notifications');
    expect(first('zh-TW', '裝置通知')).toBe('home-screen#notifications');
    expect(first('en', en.settings.agentHome)).toBe('sessions#home');
    expect(first('zh-TW', zhTW.settings.agentHome)).toBe('sessions#home');
    expect(first('en', en.settings.agentsView)).toBe('sessions#view');
    expect(first('zh-TW', zhTW.settings.agentsView)).toBe('sessions#view');
    expect(first('en', 'RELAY_PREVIEW_DOMAIN')).toBe('remote-preview');
    expect(first('zh-TW', 'RELAY_PREVIEW_DOMAIN')).toBe('remote-preview');
    expect(first('zh-TW', '遠端預覽')).toBe('remote-preview');
    expect(first('en', 'Remote app previews')).toBe('remote-preview');

    // Scenario kits, bundled skills, official MCPs, and Suggest a tool shortcut.
    expect(first('en', 'Data Engineering, BI & AI')).toBe('apps#recommended-kit:data-analytics');
    expect(first('zh-TW', '資料工程、分析與 AI 建模')).toBe('apps#recommended-kit:data-analytics');
    expect(first('zh-TW', '投資與市場研究')).toBe('apps#recommended-kit:investing-research');
    expect(first('zh-TW', '招募與人資')).toBe('apps#recommended-kit:hr-recruiting');
    expect(first('en', 'Game Dev & 3D Modeling')).toBe('apps#recommended-kit:game-dev');
    expect(first('zh-TW', '遊戲開發與 3D 建模')).toBe('apps#recommended-kit:game-dev');
    expect(first('en', 'Hardware Design & Embedded')).toBe('apps#recommended-kit:hardware-design');
    expect(first('zh-TW', '硬體設計與嵌入式系統')).toBe('apps#recommended-kit:hardware-design');
    expect(first('en', 'Cybersecurity & AppSec')).toBe('apps#recommended-kit:cybersecurity');
    expect(first('zh-TW', '資安防護與應用安全')).toBe('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Figma'))).toContain('apps#recommended-kit:product-design');
    expect(ids(searchSettings(entries.en, 'PostHog'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'Neon'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'dbt'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'Metabase'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'Dagster'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'uv'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'Greenhouse'))).toContain('apps#recommended-kit:hr-recruiting');
    expect(ids(searchSettings(entries.en, 'Ramp'))).toContain('apps#recommended-kit:finance-legal');
    expect(ids(searchSettings(entries.en, 'Klaviyo'))).toContain('apps#recommended-kit:marketing-research');
    expect(ids(searchSettings(entries.en, 'Framer'))).toContain('apps#recommended-kit:product-design');
    expect(ids(searchSettings(entries.en, 'Honeycomb'))).toContain('apps#recommended-kit:engineering');
    expect(ids(searchSettings(entries.en, 'KiCad'))).toContain('apps#recommended-kit:hardware-design');
    expect(ids(searchSettings(entries.en, 'Espressif'))).toContain('apps#recommended-kit:hardware-design');
    expect(ids(searchSettings(entries.en, 'Microchip'))).toContain('apps#recommended-kit:hardware-design');
    expect(ids(searchSettings(entries.en, 'OWASP'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Semgrep'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Manim'))).toContain('apps#recommended-kit:marketing-research');
    expect(ids(searchSettings(entries.en, 'Manim'))).toContain('apps#recommended-kit:deep-research');
    expect(ids(searchSettings(entries.en, 'HyperFrames'))).toContain('apps#recommended-kit:marketing-research');
    expect(ids(searchSettings(entries.en, 'HyperFrames'))).toContain('apps#recommended-kit:product-design');
    expect(ids(searchSettings(entries['zh-TW'], '數學動畫'))).toContain('apps#recommended-kit:deep-research');
    expect(ids(searchSettings(entries['zh-TW'], '程式化影片'))).toContain('apps#recommended-kit:marketing-research');
    expect(ids(searchSettings(entries.en, 'Trivy'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Socket'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Promptfoo'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Prompt Injection'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'SARIF'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'SOC 2'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries['zh-TW'], '資安'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries['zh-TW'], '滲透測試'))).toContain('apps#recommended-kit:cybersecurity');
    expect(ids(searchSettings(entries.en, 'Quartr'))).toContain('apps#recommended-kit:investing-research');
    expect(ids(searchSettings(entries.en, 'Meshy'))).toContain('apps#recommended-kit:game-dev');
    expect(ids(searchSettings(entries.en, '3d-retopology-uv'))).toContain('apps#recommended-kit:game-dev');
    expect(ids(searchSettings(entries.en, 'Unity'))).toContain('apps#recommended-kit:game-dev');
    expect(ids(searchSettings(entries.en, 'Blender'))).toContain('apps#recommended-kit:game-dev');
    expect(ids(searchSettings(entries.en, 'Expo'))).toContain('apps#recommended-kit:engineering');
    expect(ids(searchSettings(entries.en, 'BrowserStack'))).toContain('apps#recommended-kit:engineering');
    expect(ids(searchSettings(entries.en, 'RevenueCat'))).toContain('apps#recommended-kit:engineering');
    expect(ids(searchSettings(entries.en, 'DuckDB'))).toContain('apps#recommended-kit:data-analytics');
    expect(ids(searchSettings(entries.en, 'FFmpeg'))).toContain('apps#recommended-kit:marketing-research');
    expect(ids(searchSettings(entries['zh-TW'], '建議工具或情境'))).toContain('apps#recommended');
  });
});

describe('settings search: what the page shows', () => {
  const entry = (id: string) => entries.en.find((e) => e.id === id)!;
  const none = { settings: false, env: false };
  const loaded = { settings: true, env: false };
  const all = { settings: true, env: true };

  it('lists what comes with the settings only once they came', () => {
    for (const id of ['lead', 'lead#longTerm', 'lead#suggestions', 'lead#chatTitles', 'lead#focus', 'sessions', 'hooks', 'checks']) {
      expect(entryShown(entry(id), none), id).toBe(false);
      expect(entryShown(entry(id), loaded), id).toBe(true);
    }
  });

  it('lists Environment variables rows on sign-in member cards only while a member’s CLI has variables to pass on', () => {
    expect(entryShown(entry('claude#env'), none)).toBe(false);
    expect(entryShown(entry('claude#env'), loaded)).toBe(false);
    expect(entryShown(entry('claude#env'), all)).toBe(true);
    expect(first('en', 'environment variables')).toBe('claude#env');
    expect(first('zh-TW', '環境變數')).toBe('claude#env');
    expect(entry('claude#env').where).toEqual(['Members', 'Anthropic Claude Code']);
  });

  it('shows Plan & license only when commercial licensing enforcement is active', () => {
    expect(entryShown(entry('plan'), none)).toBe(false);
    expect(entryShown(entry('plan'), all)).toBe(false);
    expect(entryShown(entry('plan'), { ...none, licenseEnforced: true })).toBe(true);
    expect(entryShown(entry('plan'), { ...all, licenseEnforced: true })).toBe(true);
  });

  it('lists every other card, row and member whatever the page has', () => {
    const always = entries.en.filter(
      (e) => !['lead', 'sessions', 'plan'].includes(e.section) && !e.id.endsWith('#env') && e.item !== 'hooks' && e.item !== 'checks',
    );
    expect(always.length).toBeGreaterThan(40);
    for (const e of always) expect(entryShown(e, none), e.id).toBe(true);
  });
});

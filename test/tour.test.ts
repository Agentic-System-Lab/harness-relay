import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { scrollBy, TOPIC_LINKS } from '../src/web/components/Onboarding';
import { itemTab, routeFromHash } from '../src/web/route';
import {
  changed,
  countsAsUserAppliedRecommendation,
  countUserAppliedRecommendations,
  dismissKitsPrompt,
  guideOnStart,
  markRead,
  parseGuide,
  pendingTour,
  quietTour,
  readKitsCollapsed,
  readKitsPromptDismissed,
  shouldAutoExpandKits,
  shouldShowFirstRunSteps,
  shouldShowKitPrompt,
  TOUR_STEPS,
  TOUR_VERSION,
  unread,
  writeKitsCollapsed,
  type TopicId,
} from '../src/web/tour';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

const ALL = TOUR_STEPS.map((s) => s.id);
const guide = (value: object) => JSON.stringify(value);

/** A localStorage of a few keys, for the functions that read and write the browser's. */
function storage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
  });
  return values;
}

describe('guided tour', () => {
  it('has one topic for each step of both locales, each named once', () => {
    expect(TOUR_STEPS).toHaveLength(en.tour.steps.length);
    expect(TOUR_STEPS).toHaveLength(zhTW.tour.steps.length);
    expect(new Set(ALL).size).toBe(ALL.length);
  });

  it.each([en, zhTW])('names the way there of each topic that has one, in $langName', (messages) => {
    TOUR_STEPS.forEach((s, n) => {
      const rawLink = TOPIC_LINKS[s.id];
      const links = rawLink ? (Array.isArray(rawLink) ? rawLink : [rawLink]) : [];
      const rawAction = messages.tour.steps[n]!.action;
      const actions = rawAction ? (Array.isArray(rawAction) ? rawAction : [rawAction]) : [];
      expect(actions.length, s.id).toBe(links.length);
      for (const label of actions) expect(label.length, s.id).toBeGreaterThan(0);
    });
  });

  it("leads each topic's button where it says, the computer's to Settings' Computer (Cua) row", () => {
    for (const [id, raw] of Object.entries(TOPIC_LINKS)) {
      const links = Array.isArray(raw) ? raw : [raw];
      for (const link of links) {
        const route = routeFromHash(link.href);
        // A page this version has, never the home page an unknown address opens (except explicit Home workflow cards).
        if (link.homeWorkflows) expect(route.page, id).toBe('home');
        else expect(route.page, id).not.toBe('home');
        if (link.item) expect(route, id).toEqual({ page: 'settings', section: itemTab(link.item), item: link.item });
        else if (link.section) expect(route, id).toEqual({ page: 'settings', section: link.section });
      }
    }
    // Mindset topic opens the team workflow playbooks UI on Home.
    expect(TOPIC_LINKS.mindset).toEqual({ href: '#/', homeWorkflows: true });
    // While the team works: Virtual Office HQ and the tool library's Background jobs row itself.
    expect(TOPIC_LINKS.team).toEqual([{ href: '#/office' }, { href: '#/settings/tools/jobs', item: 'jobs' }]);
    // Projects: New project flow.
    expect(TOPIC_LINKS.tasks).toEqual({ href: '#/new-project' });
    expect(TOPIC_LINKS.computer).toEqual({ href: '#/settings/apps/computer', item: 'computer' });
    expect(TOPIC_LINKS.apps).toEqual({ href: '#/settings/apps', section: 'apps', anchor: 'recommended-tools' });
    expect(TOPIC_LINKS.labs).toEqual({ href: '#/settings/labs', section: 'labs' });
    // Labs (the last topic) follows Customize settings; Apps & scenario kits sits right under Get a member ready;
    // Automations precedes Projects.
    expect(TOUR_STEPS[2]!.id).toBe('apps');
    expect(TOUR_STEPS.findIndex((s) => s.id === 'automations')).toBeLessThan(TOUR_STEPS.findIndex((s) => s.id === 'tasks'));
    expect(TOUR_STEPS.at(-2)!.id).toBe('customize');
    expect(TOUR_STEPS.at(-1)!.id).toBe('labs');
    const customizeIdx = TOUR_STEPS.findIndex((s) => s.id === 'customize');
    expect(en.tour.steps[customizeIdx]!.body).toContain('Settings → Teams');
    expect(en.tour.steps[customizeIdx]!.body).toContain('token cost optimization');
    expect(en.tour.steps[customizeIdx]!.body).toContain('Question usage');
    expect(zhTW.tour.steps[customizeIdx]!.body).toContain('設定 → 團隊');
    expect(zhTW.tour.steps[customizeIdx]!.body).toContain('省 Token 優化');
    expect(zhTW.tour.steps[customizeIdx]!.body).toContain('問題用量明細');
    expect(TOPIC_LINKS.customize).toEqual([
      { href: '#/settings/tools', section: 'tools' },
      { href: '#/settings/limits', section: 'limits' },
    ]);
  });

  it('keeps each topic short', () => {
    for (const step of [...en.tour.steps, ...zhTW.tour.steps]) {
      expect(step.title.length, step.title).toBeLessThanOrEqual(24);
      expect(step.body.length, step.title).toBeLessThanOrEqual(190);
    }
  });

  it('welcomes a first visit (the home page offers the tour), then asks about the topics left', () => {
    expect(guideOnStart(parseGuide(null, null))).toBe('welcome');
    // One topic read: the others are left, none of them read before.
    const one = parseGuide(null, guide({ seen: { welcome: 91 } }));
    expect(guideOnStart(one)).toBe('ask');
    expect(unread(one)).toEqual(ALL.slice(1));
    expect(unread(one).some((id) => changed(one, id))).toBe(false);
    // Every topic read: nothing.
    const all = parseGuide(null, guide({ seen: Object.fromEntries(TOUR_STEPS.map((s) => [s.id, s.revision])) }));
    expect(unread(all)).toEqual([]);
    expect(guideOnStart(all)).toBeNull();
  });

  it('counts a tour finished before the checklist as read up to its version', () => {
    // The version the last tour had, or a test's: nothing to read.
    expect(guideOnStart(parseGuide(String(TOUR_VERSION), null))).toBeNull();
    expect(guideOnStart(parseGuide('999', null))).toBeNull();
    // An older one: the topics changed since, plus those that did not exist yet.
    const old = parseGuide('20', null);
    expect(unread(old)).toEqual([
      'welcome',
      'agents',
      'apps',
      'mindset',
      'chat',
      'team',
      'replies',
      'previews',
      'automations',
      'tasks',
      'phone',
      'computer',
      'customize',
      'labs',
    ]);
    expect(unread(old).filter((id) => !changed(old, id))).toEqual([
      'mindset',
      'replies',
      'previews',
      'tasks',
      'computer',
      'customize',
      'labs',
    ]);
    expect(guideOnStart(old)).toBe('ask');
    const last = parseGuide('47', null);
    // Getting a member ready now tells of the lead member's long-term memory and suggestions (53): changed too.
    expect(unread(last)).toEqual([
      'welcome',
      'agents',
      'apps',
      'mindset',
      'chat',
      'team',
      'replies',
      'previews',
      'automations',
      'tasks',
      'phone',
      'computer',
      'customize',
      'labs',
    ]);
    expect(unread(last).filter((id) => changed(last, id))).toEqual([
      'welcome',
      'agents',
      'apps',
      'chat',
      'team',
      'replies',
      'automations',
      'phone',
    ]);
    // The tour before it had versions.
    expect(unread(parseGuide('1', null))).toEqual(ALL);
    // A topic read since counts, whatever the old version.
    // Getting a member ready read in 63, before it told of one-click local Ollama (71): asked about again, as changed.
    const before = parseGuide('20', guide({ seen: { welcome: 91, agents: 63, chat: 98 } }));
    expect(unread(before)[0]).toBe('agents');
    expect(changed(before, 'agents')).toBe(true);
    const agents = TOUR_STEPS.findIndex((s) => s.id === 'agents');
    expect(en.tour.steps[agents]!.body).toContain('Search settings');
    expect(en.tour.steps[agents]!.body).toContain('agent config');
    expect(en.tour.steps[agents]!.body).toContain('Ollama');
    expect(en.tour.steps[agents]!.body).toContain('ACP');
    expect(en.tour.steps[agents]!.body).toContain('avatars');
    expect(en.tour.steps[agents]!.body).toContain('Pause');
    expect(en.tour.steps[agents]!.body).toContain('dry-run');
    expect(en.tour.steps[agents]!.body).toContain('experience distillation');
    expect(zhTW.tour.steps[agents]!.body).toContain('搜尋設定');
    expect(zhTW.tour.steps[agents]!.body).toContain('代理設定');
    expect(zhTW.tour.steps[agents]!.body).toContain('Ollama');
    expect(zhTW.tour.steps[agents]!.body).toContain('ACP');
    expect(zhTW.tour.steps[agents]!.body).toContain('卡通頭像');
    expect(zhTW.tour.steps[agents]!.body).toContain('暫停');
    expect(zhTW.tour.steps[agents]!.body).toContain('乾跑測試');
    expect(zhTW.tour.steps[agents]!.body).toContain('經驗沈澱');
    const chat = TOUR_STEPS.findIndex((s) => s.id === 'chat');
    expect(en.tour.steps[chat]!.body).toContain('upload VTT/SRT/TXT');
    expect(zhTW.tour.steps[chat]!.body).toContain('上傳逐字稿檔');
    expect(changed(parseGuide('20', guide({ seen: { chat: 64 } })), 'chat')).toBe(true);
    expect(changed(parseGuide('20', guide({ seen: { agents: 94 } })), 'agents')).toBe(true);
    expect(unread(parseGuide('20', guide({ seen: { welcome: 91, agents: 101, chat: 98 } })))).toEqual([
      'apps',
      'mindset',
      'team',
      'replies',
      'previews',
      'automations',
      'tasks',
      'phone',
      'computer',
      'customize',
      'labs',
    ]);
  });

  it('asks again about While the team works, read before it told of background jobs (54), as changed', () => {
    const before = guide({ seen: Object.fromEntries(TOUR_STEPS.map((s) => [s.id, s.id === 'team' ? 51 : s.revision])), quiet: 53 });
    const state = parseGuide(null, before);
    expect(unread(state)).toEqual(['team']);
    expect(changed(state, 'team')).toBe(true);
    expect(guideOnStart(state)).toBe('ask');
    const team = TOUR_STEPS.findIndex((s) => s.id === 'team');
    expect(en.tour.steps[team]!.body).toContain('Long commands run as jobs that wake members.');
    expect(en.tour.steps[team]!.body).toContain('Search');
    expect(zhTW.tour.steps[team]!.body).toContain('耗時的指令會交給背景工作，跑完再叫醒成員。');
    expect(zhTW.tour.steps[team]!.body).toContain('搜尋');
    // Labs moved on in 103 (Proactive assistant), so a browser that read it in 60 is asked again.
    expect(changed(parseGuide(null, guide({ seen: { labs: 103 } })), 'labs')).toBe(false);
    expect(changed(parseGuide(null, guide({ seen: { labs: 60 } })), 'labs')).toBe(true);
    const labs = TOUR_STEPS.findIndex((s) => s.id === 'labs');
    expect(en.tour.steps[labs]!.body).not.toContain('background jobs');
  });

  it('marks a topic read in an earlier revision as changed', () => {
    const state = parseGuide(null, guide({ seen: { welcome: 91, agents: 20 } }));
    expect(unread(state)[0]).toBe('agents');
    expect(changed(state, 'agents')).toBe(true);
    expect(changed(state, 'chat')).toBe(false);
    expect(changed(state, 'welcome')).toBe(false);
  });

  it('stops asking after "Not now" until a topic changes', () => {
    expect(guideOnStart(parseGuide(null, guide({ seen: { welcome: 91 }, quiet: TOUR_VERSION })))).toBeNull();
    // Answered before the newest topic changed: asked about it.
    const newest = TOUR_STEPS.find((s) => s.revision === TOUR_VERSION)!;
    const older = TOUR_STEPS.find((s) => s.revision < TOUR_VERSION)!;
    expect(guideOnStart(parseGuide(null, guide({ seen: { [older.id]: older.revision }, quiet: TOUR_VERSION - 1 })))).toBe('ask');
    const rest = guide({
      seen: Object.fromEntries(TOUR_STEPS.filter((s) => s.id !== older.id).map((s) => [s.id, s.revision])),
      quiet: TOUR_VERSION - 1,
    });
    // Only a topic older than the answer left: not asked.
    expect(newest.id).not.toBe(older.id);
    expect(guideOnStart(parseGuide(null, rest))).toBeNull();
  });

  it('reads what it cannot use as nothing read', () => {
    for (const broken of ['{', 'null', '[]', guide({ seen: 'x' }), guide({ seen: { welcome: -1, nope: 3 }, quiet: 'x' })]) {
      const state = parseGuide(null, broken);
      expect(state, broken).not.toBeNull();
      expect(unread(state), broken).toEqual(ALL);
      expect(guideOnStart(state), broken).toBe('ask');
    }
    expect(unread(parseGuide('broken', null))).toEqual(ALL);
  });

  it('remembers what this browser read, and its "Not now"', () => {
    const values = storage();
    try {
      expect(pendingTour()).toBe('welcome');
      markRead('welcome');
      expect(pendingTour()).toBe('ask');
      quietTour();
      expect(pendingTour()).toBeNull();
      expect(JSON.parse(values.get('relay:guide')!)).toEqual({ seen: { welcome: 91 }, quiet: TOUR_VERSION });
      for (const id of ALL) markRead(id as TopicId);
      expect(unread(parseGuide(null, values.get('relay:guide')!))).toEqual([]);
      // The tour's old key is left as it was.
      expect(values.has('relay:onboarded')).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
    const old = storage({ 'relay:onboarded': '47', 'relay:guide': guide({ quiet: 47 }) });
    try {
      expect(pendingTour()).toBe('ask');
      for (const id of [
        'welcome',
        'agents',
        'apps',
        'mindset',
        'chat',
        'team',
        'replies',
        'previews',
        'tasks',
        'automations',
        'phone',
        'computer',
        'labs',
        'customize',
      ] as const)
        markRead(id);
      expect(pendingTour()).toBeNull();
      expect(old.get('relay:onboarded')).toBe('47');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('opens nothing by itself where the page cannot use its storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    });
    try {
      expect(pendingTour()).toBeNull();
      expect(() => markRead('welcome')).not.toThrow();
      expect(() => quietTour()).not.toThrow();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("scrolls a long topic's text with the keys, while the focus is on its buttons", () => {
    expect(scrollBy('ArrowDown', 300, 900)).toBe(40);
    expect(scrollBy('ArrowUp', 300, 900)).toBe(-40);
    expect(scrollBy('PageDown', 300, 900)).toBe(260);
    expect(scrollBy('PageUp', 300, 900)).toBe(-260);
    expect(scrollBy('PageDown', 30, 900)).toBe(40);
    // All the way: a number the browser takes (Infinity would be 0 to it).
    expect(scrollBy('End', 300, 900)).toBe(900);
    expect(scrollBy('Home', 300, 900)).toBe(-900);
    expect(scrollBy('ArrowRight', 300, 900)).toBeUndefined();
    expect(scrollBy(' ', 300, 900)).toBeUndefined();
  });

  it('has a topic at each version, so a version always has something to show', () => {
    expect(Math.max(...TOUR_STEPS.map((s) => s.revision))).toBe(TOUR_VERSION);
    expect(unread(parseGuide(String(TOUR_VERSION - 1), null)).length).toBeGreaterThan(0);
  });

  it('gets a new version when its topics change', () => {
    const fingerprint = createHash('sha256')
      .update(JSON.stringify([zhTW.tour.steps, en.tour.steps]))
      .digest('hex')
      .slice(0, 12);
    // The topics changed? Raise TOUR_VERSION in src/web/tour.ts and give it to each topic changed, so
    // that browsers which read them are asked about them again, then update both values here. For a
    // change not worth asking about again (a typo), update only the fingerprint.
    expect({ version: TOUR_VERSION, fingerprint }).toEqual({ version: 103, fingerprint: '2a8ca70f2059' });
    const mindsetIdx = TOUR_STEPS.findIndex((s) => s.id === 'mindset');
    expect(mindsetIdx).toBe(3);
    expect(en.tour.steps[mindsetIdx]!.body).toContain('sandboxed edits');
    expect(zhTW.tour.steps[mindsetIdx]!.body).toContain('沙盒改檔差異');
    const repliesIdx = TOUR_STEPS.findIndex((s) => s.id === 'replies');
    expect(en.tour.steps[repliesIdx]!.body).toContain('model policy');
    expect(en.tour.steps[repliesIdx]!.body).toContain('Explain plainly');
    expect(en.tour.steps[repliesIdx]!.body).toContain('Let the team decide');
    expect(zhTW.tour.steps[repliesIdx]!.body).toContain('模型政策');
    expect(zhTW.tour.steps[repliesIdx]!.body).toContain('白話解釋');
    expect(zhTW.tour.steps[repliesIdx]!.body).toContain('交給團隊決定');
    expect(en.tour.steps[0]!.body).toContain('Anthropic Claude Code');
    expect(en.tour.steps[0]!.body).toContain('OpenAI Codex');
    expect(en.tour.steps[0]!.body).toContain('GitHub Copilot');
    expect(zhTW.tour.steps[0]!.body).toContain('Anthropic Claude Code');
    expect(zhTW.tour.steps[0]!.body).toContain('OpenAI Codex');
    expect(zhTW.tour.steps[0]!.body).toContain('GitHub Copilot');
    expect(changed(parseGuide(null, guide({ seen: { welcome: 17 } })), 'welcome')).toBe(true);
    const phoneIdx = TOUR_STEPS.findIndex((s) => s.id === 'phone');
    expect(en.tour.steps[phoneIdx]!.body).toContain('2-step Tailscale setup');
    expect(en.tour.steps[phoneIdx]!.body).toContain('Home Screen');
    expect(en.tour.steps[phoneIdx]!.body).toContain('External bots');
    expect(zhTW.tour.steps[phoneIdx]!.body).toContain('兩步 Tailscale 設定');
    expect(zhTW.tour.steps[phoneIdx]!.body).toContain('加入主畫面');
    expect(zhTW.tour.steps[phoneIdx]!.body).toContain('外部 Bot');
    expect(changed(parseGuide(null, guide({ seen: { phone: 90 } })), 'phone')).toBe(true);
    const teamIdx = TOUR_STEPS.findIndex((s) => s.id === 'team');
    expect(en.tour.steps[teamIdx]!.body).toContain('Pin chats, groups & projects');
    expect(en.tour.steps[teamIdx]!.body).toContain('Virtual Office');
    expect(en.tour.steps[teamIdx]!.body).toContain('drag to reorder');
    expect(zhTW.tour.steps[teamIdx]!.body).toContain('對話、群組與專案皆可釘選並拖曳排序');
    expect(zhTW.tour.steps[teamIdx]!.body).toContain('虛擬辦公室');
    expect(changed(parseGuide(null, guide({ seen: { team: 80 } })), 'team')).toBe(true);
    const tasksIdx = TOUR_STEPS.findIndex((s) => s.id === 'tasks');
    expect(en.tour.steps[tasksIdx]!.body).toContain('auto-advance');
    expect(en.tour.steps[tasksIdx]!.body).toContain('extra folders');
    expect(en.tour.steps[tasksIdx]!.body).toContain('share');
    expect(zhTW.tour.steps[tasksIdx]!.body).toContain('自動往下進行');
    expect(zhTW.tour.steps[tasksIdx]!.body).toContain('多資料夾');
    expect(zhTW.tour.steps[tasksIdx]!.body).toContain('分享');
    const appsIdx = TOUR_STEPS.findIndex((s) => s.id === 'apps');
    expect(en.tour.steps[appsIdx]!.body).toContain('custom ACP');
    expect(en.tour.steps[appsIdx]!.body).toContain('Browser');
    expect(en.tour.steps[appsIdx]!.body).toContain('without OAuth setup');
    expect(en.tour.steps[appsIdx]!.body).toContain('Shadow DOM');
    expect(en.tour.steps[appsIdx]!.body).toContain('local Chromium');
    expect(en.tour.steps[appsIdx]!.body).toContain('suggest & enable tools in chat');
    expect(zhTW.tour.steps[appsIdx]!.body).toContain('自訂 ACP');
    expect(zhTW.tour.steps[appsIdx]!.body).toContain('內建瀏覽器');
    expect(zhTW.tour.steps[appsIdx]!.body).toContain('免設 OAuth 快速連結');
    expect(zhTW.tour.steps[appsIdx]!.body).toContain('Shadow DOM');
    expect(zhTW.tour.steps[appsIdx]!.body).toContain('本機瀏覽器');
    expect(zhTW.tour.steps[appsIdx]!.body).toContain('主動建議並一鍵啟用');
    expect(changed(parseGuide(null, guide({ seen: { apps: 93 } })), 'apps')).toBe(true);
  });

  it('shows the 2-step first-run guide only on a fresh setup until a chat exists or an old tour base was completed', () => {
    expect(shouldShowFirstRunSteps(null, false)).toBe(true);
    expect(shouldShowFirstRunSteps(parseGuide(null, guide({ seen: { welcome: 17 } })), false)).toBe(true);
    expect(shouldShowFirstRunSteps(null, true)).toBe(false);
    expect(shouldShowFirstRunSteps(parseGuide('999', null), false)).toBe(false);
  });

  it('auto-expands Recommended kits only while nothing is applied and not collapsed, ignores default-on Browser when counting user-applied kits, and gates creation prompts until applied or dismissed', () => {
    expect(countsAsUserAppliedRecommendation({ kind: 'relay', group: 'browser', status: 'always' })).toBe(false);
    expect(countsAsUserAppliedRecommendation({ kind: 'relay', group: 'browser', status: 'on-demand' })).toBe(false);
    expect(countsAsUserAppliedRecommendation({ kind: 'relay', group: 'mail', status: 'always' })).toBe(true);
    expect(countsAsUserAppliedRecommendation({ kind: 'skill', status: 'on-demand' })).toBe(true);
    expect(countsAsUserAppliedRecommendation({ kind: 'skill', status: 'not-applied' })).toBe(false);
    expect(
      countUserAppliedRecommendations([
        { kind: 'relay', group: 'browser', status: 'always' },
        { kind: 'skill', status: 'not-applied' },
      ]),
    ).toBe(0);
    expect(
      countUserAppliedRecommendations([
        { kind: 'relay', group: 'browser', status: 'always' },
        { kind: 'skill', status: 'on-demand' },
      ]),
    ).toBe(1);

    expect(shouldAutoExpandKits(0, false)).toBe(true);
    expect(shouldAutoExpandKits(0, true)).toBe(false);
    expect(shouldAutoExpandKits(1, false)).toBe(false);
    expect(shouldShowKitPrompt(undefined, false)).toBe(false);
    expect(shouldShowKitPrompt(0, false)).toBe(true);
    expect(shouldShowKitPrompt(0, true)).toBe(false);
    expect(shouldShowKitPrompt(2, false)).toBe(false);
    const store = storage();
    try {
      expect(readKitsCollapsed()).toBe(false);
      writeKitsCollapsed(true);
      expect(readKitsCollapsed()).toBe(true);
      expect(store.get('relay:kits-collapsed')).toBe('1');
      writeKitsCollapsed(false);
      expect(readKitsCollapsed()).toBe(false);
      expect(store.has('relay:kits-collapsed')).toBe(false);

      expect(readKitsPromptDismissed()).toBe(false);
      dismissKitsPrompt();
      expect(readKitsPromptDismissed()).toBe(true);
      expect(store.get('relay:kits-prompt-dismissed')).toBe('1');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

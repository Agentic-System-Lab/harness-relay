import { existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AVATAR_OUTFITS,
  AVATAR_SPECIES,
  SHARE_PROFILE_CLOSE_ID,
  avatarAnimationFor,
  avatarSpeciesFor,
  avatarSrc,
  memberAvatarShown,
  memberProfileClickable,
  memberProfileElementId,
  modalAnimationActive,
  profileRegionScrollsY,
  resolveAvatarOutfit,
  sharedMemberProfileLinked,
  type ProfileRegion,
} from '../src/shared/avatar';
import { findMentions } from '../src/shared/mentions';
import { PROVIDERS } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { readConfig } from '../src/server/config';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { withLang } from '../src/server/i18n';
import { buildPlannerPrompt, buildRevisePrompt, buildTemplatePrompt, type PlannerContext } from '../src/server/planner';
import { builtinPresets } from '../src/server/presets';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import {
  AVATARS_KEY,
  memberAvatarsPref,
  memberProfileIdFor,
  memberProfileKey,
  resolveMemberProfileView,
  saveMemberAvatarsPref,
  subscribeMemberAvatars,
} from '../src/web/avatars';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

const ROOT = resolve(import.meta.dirname, '..');

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    map,
  };
}

describe('member character avatars & dynamic outfits', () => {
  it('maps every built-in CLI to its own species and custom ACP / unknown providers to acp', () => {
    for (const p of PROVIDERS) expect(avatarSpeciesFor(p)).toBe(p);
    expect(avatarSpeciesFor('acp:my-agent')).toBe('acp');
    expect(avatarSpeciesFor('acp:local-bot')).toBe('acp');
    expect(avatarSpeciesFor('unknown-legacy')).toBe('acp');
    expect(AVATAR_SPECIES).toEqual([...PROVIDERS, 'acp']);
  });

  it('ships all 108 app WebP sprites (12 species x 9 outfits) and 12 site WebP sprites on disk', () => {
    for (const species of AVATAR_SPECIES) {
      const siteSprite = join(ROOT, 'site/assets/avatars', `${species}.webp`);
      expect(existsSync(siteSprite), `missing site sprite: ${siteSprite}`).toBe(true);
      expect(statSync(siteSprite).size, `empty site sprite: ${siteSprite}`).toBeGreaterThan(1000);
      for (const outfit of AVATAR_OUTFITS) {
        const appSprite = join(ROOT, 'src/web/public/avatars', species, `${outfit}.webp`);
        expect(existsSync(appSprite), `missing app sprite: ${appSprite}`).toBe(true);
        expect(statSync(appSprite).size, `empty app sprite: ${appSprite}`).toBeGreaterThan(1000);
      }
    }
  });

  it('resolves fitted role outfits deterministically in both English and Traditional Chinese', () => {
    expect(resolveAvatarOutfit({ name: 'Architect', role: 'Design system interfaces' })).toBe('architect');
    expect(resolveAvatarOutfit({ name: '架構師', role: '負責拆解任務與系統設計' })).toBe('architect');
    expect(resolveAvatarOutfit({ name: 'Builder', role: 'Implement code and tests' })).toBe('builder');
    expect(resolveAvatarOutfit({ name: '實作者', role: '修改程式碼並執行測試' })).toBe('builder');
    expect(resolveAvatarOutfit({ name: 'Reviewer', role: 'Review PR for bugs' })).toBe('reviewer');
    expect(resolveAvatarOutfit({ name: '審查者', role: '把關品質與邊界條件' })).toBe('reviewer');
    expect(resolveAvatarOutfit({ name: '測試工程師', role: '撰寫測試驗證邊界情況' })).toBe('reviewer');
    expect(resolveAvatarOutfit({ name: '安全專家', role: '稽核沙盒與權限邊界' })).toBe('security');
    expect(resolveAvatarOutfit({ name: 'UI設計師', role: '規劃視覺與互動原型' })).toBe('designer');
    expect(resolveAvatarOutfit({ name: '分析師', role: '整理數據與財務評估' })).toBe('researcher');
    expect(resolveAvatarOutfit({ name: '整合者', role: '撰寫最終摘要與文案' })).toBe('writer');
    expect(resolveAvatarOutfit({ name: 'Claude', role: 'Write code', isLead: true })).toBe('lead');
    expect(resolveAvatarOutfit({ name: '首席成員', role: '' })).toBe('lead');

    // Snake_case, kebab-case, and camelCase English role names match cleanly.
    expect(resolveAvatarOutfit({ name: 'Backend_Dev', role: '' })).toBe('builder');
    expect(resolveAvatarOutfit({ name: 'Adversarial_Reviewer', role: '' })).toBe('reviewer');
    expect(resolveAvatarOutfit({ name: 'System_Architect', role: '' })).toBe('architect');
    expect(resolveAvatarOutfit({ name: 'UI_Designer', role: '' })).toBe('designer');
    expect(resolveAvatarOutfit({ name: 'Tech_Lead', role: '' })).toBe('lead');
    expect(resolveAvatarOutfit({ name: 'FrontendEngineer', role: '' })).toBe('builder');
    expect(resolveAvatarOutfit({ name: 'Backend_Dev', role: 'Review existing API design and implement endpoints' })).toBe('builder');

    // Unroled plain brand-named members and generic parallel-comparison prompts keep the default base sprite.
    expect(resolveAvatarOutfit({ name: 'Claude', role: '' })).toBe('default');
    expect(resolveAvatarOutfit({ name: 'Codex2', role: 'Answer this question.' })).toBe('default');
    expect(resolveAvatarOutfit({ name: 'Codex_2', role: 'Solve this problem.' })).toBe('default');
    expect(resolveAvatarOutfit({ name: 'Grok', role: '獨立提出你認為最好的完整解法，附上關鍵程式碼與理由。' })).toBe('default');
    expect(resolveAvatarOutfit({ name: 'Claude', role: 'Solve the problem by auditing security vulnerabilities.' })).toBe('security');
    expect(resolveAvatarOutfit({ name: 'Claude', role: 'Review security vulnerabilities in auth.' })).toBe('security');

    // Custom role without keyword hits still gets a deterministic non-default costume.
    const a = resolveAvatarOutfit({ name: '星象占卜師', role: '從星盤推演未知情境' });
    const b = resolveAvatarOutfit({ name: '星象占卜師', role: '從星盤推演未知情境' });
    expect(a).toBe(b);
    expect(a).not.toBe('default');
    expect(a).not.toBe('lead');
  });

  it('pairs animations, safe URLs, and feature-toggle clickability invariants', () => {
    expect(avatarAnimationFor('lead')).toBe('sparkle');
    expect(avatarAnimationFor('designer')).toBe('float');
    expect(avatarAnimationFor('builder')).toBe('work');
    expect(avatarAnimationFor('reviewer')).toBe('inspect');
    expect(avatarAnimationFor('security')).toBe('guard');
    expect(avatarAnimationFor('default')).toBe('bob');

    expect(avatarSrc('claude', 'architect')).toBe('/avatars/claude/architect.webp');
    expect(avatarSrc('acp', 'default', '/assets/avatars/')).toBe('/assets/avatars/acp/default.webp');

    expect(memberAvatarShown(true)).toBe(true);
    expect(memberAvatarShown(false)).toBe(false);
    expect(memberProfileClickable(true, true)).toBe(true);
    expect(memberProfileClickable(false, true)).toBe(false);
    expect(memberProfileClickable(true, false)).toBe(false);
    expect(memberProfileClickable(false, false)).toBe(false);

    expect(modalAnimationActive(true, false)).toBe(true);
    expect(modalAnimationActive(true, true)).toBe(false);
    expect(modalAnimationActive(false, false)).toBe(false);
    expect(modalAnimationActive(false, true)).toBe(false);
  });

  it('caches and broadcasts browser preference in src/web/avatars.ts (default on)', () => {
    const store = memoryStorage();
    expect(memberAvatarsPref(store)).toBe(true);
    expect(memberAvatarsPref(undefined)).toBe(true);

    const seen: boolean[] = [];
    const unsub = subscribeMemberAvatars((on) => seen.push(on));
    saveMemberAvatarsPref(store, false);
    expect(store.map.get(AVATARS_KEY)).toBe('off');
    expect(memberAvatarsPref(store)).toBe(false);
    expect(seen).toEqual([false]);

    saveMemberAvatarsPref(store, true);
    expect(store.map.get(AVATARS_KEY)).toBe('on');
    expect(memberAvatarsPref(store)).toBe(true);
    expect(seen).toEqual([false, true]);
    unsub();

    const denied = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(memberAvatarsPref(denied)).toBe(true);
    expect(() => saveMemberAvatarsPref(denied, false)).not.toThrow();
  });

  it('parses RELAY_MEMBER_AVATARS in config (default on) and persists through SettingsStore & HTTP API', async () => {
    expect(readConfig({}).config.memberAvatars).toBe(true);
    expect(readConfig({ RELAY_MEMBER_AVATARS: 'off' }).config.memberAvatars).toBe(false);
    expect(readConfig({ RELAY_MEMBER_AVATARS: 'on' }).config.memberAvatars).toBe(true);
    expect(readConfig({ RELAY_MEMBER_AVATARS: 'maybe' }).problems.length).toBeGreaterThan(0);

    const dir = mkdtempSync(join(tmpdir(), 'relay-avatars-'));
    try {
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const settings = new SettingsStore(db);
        expect(settings.memberAvatars).toBe(true);
        expect(settings.view().memberAvatars).toBe(true);

        const store = new Store(db);
        const app = createApp({
          store,
          hub: new Hub(),
          settings,
          providers: { status: async () => [], catalog: async () => [], invalidate: () => {}, cancelLogins: () => {} } as never,
          orchestrator: { anyRunning: () => false, useMeetings: () => {}, setTaskBoard: () => {}, setTeamMemberCap: () => {} } as never,
          auth: null,
        });

        const get1 = await app.request('http://127.0.0.1/api/settings', { headers: { host: '127.0.0.1' } });
        expect(get1.status).toBe(200);
        expect((await get1.json()).memberAvatars).toBe(true);

        const bad = await app.request('http://127.0.0.1/api/settings', {
          method: 'PUT',
          headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/json' },
          body: JSON.stringify({ memberAvatars: 'off' }),
        });
        expect(bad.status).toBe(400);

        const off = await app.request('http://127.0.0.1/api/settings', {
          method: 'PUT',
          headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/json' },
          body: JSON.stringify({ memberAvatars: false }),
        });
        expect(off.status).toBe(200);
        expect((await off.json()).memberAvatars).toBe(false);
        expect(settings.memberAvatars).toBe(false);

        const on = await app.request('http://127.0.0.1/api/settings', {
          method: 'PUT',
          headers: { host: '127.0.0.1', origin: 'http://127.0.0.1', 'content-type': 'application/json' },
          body: JSON.stringify({ memberAvatars: true }),
        });
        expect(on.status).toBe(200);
        expect((await on.json()).memberAvatars).toBe(true);
      } finally {
        db.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('localizes built-in preset role names and intra-team @mentions consistently in zh-TW and en', () => {
    const zh = builtinPresets('zh-TW');
    const en = builtinPresets('en');

    const zhAbr = zh.find((p) => p.id === 'builtin-architect-builder-reviewer')!;
    expect(zhAbr.agents.map((a) => a.name)).toEqual(['架構師', '實作者', '審查者']);
    const enAbr = en.find((p) => p.id === 'builtin-architect-builder-reviewer')!;
    expect(enAbr.agents.map((a) => a.name)).toEqual(['Architect', 'Builder', 'Reviewer']);

    const zhGen = zh.find((p) => p.id === 'builtin-general')!;
    expect(zhGen.agents.map((a) => a.name)).toEqual(['分析師', '查核者', '整合者']);

    // Parallel comparison keeps brand names and default outfits; roled presets dress every member.
    const zhPar = zh.find((p) => p.id === 'builtin-parallel')!;
    expect(zhPar.agents.map((a) => a.name)).toEqual(['Claude', 'Codex', 'Grok']);
    for (const a of zhPar.agents) expect(resolveAvatarOutfit(a)).toBe('default');
    expect(zhAbr.agents.map((a) => resolveAvatarOutfit(a))).toEqual(['architect', 'builder', 'reviewer']);
    expect(enAbr.agents.map((a) => resolveAvatarOutfit(a))).toEqual(['architect', 'builder', 'reviewer']);
    expect(zhGen.agents.map((a) => resolveAvatarOutfit(a))).toEqual(['researcher', 'reviewer', 'writer']);

    // Every @mention in every built-in preset role resolves to a real member of that preset.
    for (const preset of [...zh, ...en]) {
      const names = preset.agents.map((a) => a.name);
      for (const a of preset.agents) {
        const rawMentions = [...a.role.matchAll(/@([^\s，。、；：！？,.:;!?'"]+)/g)].map((m) => m[1]!);
        for (const m of rawMentions) {
          expect(findMentions(`@${m}`, names).length, `${preset.id}/${a.name}: @${m}`).toBe(1);
        }
      }
    }
  });

  it('instructs the lead planner & draft prompts to name roles in the active UI appearance language', () => {
    const ctx: PlannerContext = {
      available: ['claude', 'codex'],
      catalog: [],
      presets: builtinPresets('zh-TW'),
    };
    const convSettings = {
      cwd: '/tmp',
      mode: 'roundtable' as const,
      rounds: 1,
      maxHops: 6,
      permission: 'read-only' as const,
      autoConfirm: false,
    };

    const zhPlan = withLang('zh-TW', () => buildPlannerPrompt('幫我設計系統', convSettings, ctx));
    expect(zhPlan).toContain('write role names in Traditional Chinese');
    const enPlan = withLang('en', () => buildPlannerPrompt('Design a system', convSettings, ctx));
    expect(enPlan).toContain('write role names in English');

    const teamDraft = { settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 6 }, agents: [] };
    const zhRev = withLang('zh-TW', () => buildRevisePrompt('加一位審查者', teamDraft, convSettings, ctx));
    expect(zhRev).toContain('write role names in Traditional Chinese');
    const enRev = withLang('en', () => buildRevisePrompt('Add a reviewer', teamDraft, convSettings, ctx));
    expect(enRev).toContain('write role names in English');

    const draft = { name: '', description: '', settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 6 }, agents: [] };
    const zhTpl = withLang('zh-TW', () => buildTemplatePrompt('寫一個三人開發範本', draft, ctx, true));
    expect(zhTpl).toContain('write role names in Traditional Chinese');
    const enTpl = withLang('en', () => buildTemplatePrompt('Create a dev team template', draft, ctx, true));
    expect(enTpl).toContain('write role names in English');
  });

  it('resolves member profile views identically for live and shared modals, deduplicating by canonical snapshot', () => {
    const base = {
      provider: 'claude' as const,
      name: '架構師',
      role: '負責系統架構規劃與模組拆解。',
      modelSummary: 'Opus 4.6',
      permissionLabel: '唯讀',
    };
    const viewZh = resolveMemberProfileView(base, zhTW);
    expect(viewZh.id).toMatch(/^member-profile-[0-9a-f]{8}$/);
    expect(viewZh.displayName).toBe('@架構師');
    expect(viewZh.species).toBe('claude');
    expect(viewZh.outfit).toBe('architect');
    expect(viewZh.avatarSrc).toBe('/avatars/claude/architect.webp');
    expect(viewZh.cliName).toBe('Anthropic Claude Code');
    expect(viewZh.outfitLabel).toBe(zhTW.avatars.outfits.architect);
    expect(viewZh.speciesLabel).toBe(zhTW.avatars.species.claude);
    expect(viewZh.modelSummary).toBe('Opus 4.6');
    expect(viewZh.permissionLabel).toBe('唯讀');
    expect(viewZh.roleHeading).toBe(zhTW.avatars.roleHeading);
    expect(viewZh.roleText).toBe('負責系統架構規劃與模組拆解。');
    expect(viewZh.roleMuted).toBe(false);

    // Identical snapshots share the exact same deterministic modal id (even with surrounding whitespace in role).
    expect(memberProfileIdFor({ ...base, role: '  負責系統架構規劃與模組拆解。  ' })).toBe(viewZh.id);
    expect(memberProfileKey({ ...base, role: '  負責系統架構規劃與模組拆解。  ' })).toBe(memberProfileKey(base));
    // Distinct role or provider produces a distinct modal id.
    expect(memberProfileIdFor({ ...base, role: '改為負責效能調校。' })).not.toBe(viewZh.id);
    expect(memberProfileIdFor({ ...base, provider: 'codex' })).not.toBe(viewZh.id);

    // Lead agent omits '@' and falls back to leadDescription when role is empty.
    const leadView = resolveMemberProfileView({ provider: 'claude', name: 'Lead', isLead: true }, en);
    expect(leadView.displayName).toBe('Lead');
    expect(leadView.outfit).toBe('lead');
    expect(leadView.roleText).toBe(en.avatars.leadDescription);
    expect(leadView.roleMuted).toBe(false);

    // Regular member without role shows muted noRole text.
    const emptyRole = resolveMemberProfileView({ provider: 'codex', name: 'Codex', role: '   ' }, en);
    expect(emptyRole.roleText).toBe(en.chat.noRole);
    expect(emptyRole.roleMuted).toBe(true);

    // Custom ACP harness resolves its configured display label from `providers`.
    const acpView = resolveMemberProfileView(
      {
        provider: 'acp:my-agent',
        name: 'Researcher',
        role: 'Investigate papers.',
        providers: [{ provider: 'acp:my-agent', customAcp: { name: 'My ACP Bot' } } as never],
      },
      en,
    );
    expect(acpView.species).toBe('acp');
    expect(acpView.cliName).toBe('My ACP Bot');

    // Shared profile linking and modal scroll-region predicates.
    expect(SHARE_PROFILE_CLOSE_ID).toBe('share-profile-close');
    expect(memberProfileElementId('sample')).toMatch(/^member-profile-[0-9a-f]{8}$/);
    expect(sharedMemberProfileLinked(true, true, false)).toBe(true);
    expect(sharedMemberProfileLinked(false, true, false)).toBe(false);
    expect(sharedMemberProfileLinked(true, false, false)).toBe(false);
    expect(sharedMemberProfileLinked(true, true, true)).toBe(false);

    const regions: ProfileRegion[] = ['header', 'stage', 'meta', 'role-heading', 'role-body'];
    expect(regions.filter((r) => profileRegionScrollsY(r))).toEqual(['role-body']);
  });
});

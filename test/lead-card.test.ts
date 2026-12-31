import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openAgents } from '../src/server/agents/index';
import { belowFullAccessRefusal, sandboxRefusal } from '../src/server/agents/open';
import { openDatabase } from '../src/server/db';
import { ProviderService } from '../src/server/providers';
import type { SandboxAvailability } from '../src/server/relaySandbox';
import { SettingsStore } from '../src/server/settings';
import {
  LEAD_SKILL_AGENT_ID,
  NATIVE_OFF_SUPPORT,
  OPEN_PROVIDERS,
  leadNativeFor,
  resolveLeadNative,
  sameLeadNative,
  type LeadNativeConfig,
  type Provider,
  type ProviderStatus,
  type BuiltinProvider,
} from '../src/shared/types';
import { validateAgents, validateLead } from '../src/server/validate';
import {
  autoSaveCanActOnSaved,
  autoSaveDisablesInputs,
  autoSaveInFlight,
  autoSaveSettled,
  autoSaveShowsRetry,
  autoSaveStep,
  cardShowsManualSaveButton,
} from '../src/web/autoSave';
import {
  changes,
  draftWith,
  initialLeadNative,
  isValidMemoryEmbedding,
  leadCardShown,
  leadConfigurable,
  leadNativeCounts,
  leadSettingsPatch,
  leadUpdate,
  memorySettingsPatch,
  routingDraftWith,
  routingWithModel,
  routingWithProvider,
  suggestionSettingsPatch,
  switchLeadNative,
  toggleLeadNative,
  type LeadCardSettingsSnapshot,
} from '../src/web/leadCard';

const dirs: string[] = [];
function tempSettings() {
  const dir = mkdtempSync(join(tmpdir(), 'relay-lead-'));
  dirs.push(dir);
  const db = openDatabase(join(dir, 'relay.db'));
  return { db, settings: new SettingsStore(db) };
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function status(
  provider: Provider,
  opts: { installed?: boolean; tooOld?: string; loggedIn?: boolean; apiKey?: boolean; accountId?: string } = {},
): ProviderStatus {
  const installed = opts.installed ?? true;
  const loggedIn = opts.loggedIn ?? false;
  const usingStoredApiKey = opts.apiKey ?? false;
  const accountId = opts.accountId ?? '';
  return {
    provider,
    installed,
    version: installed ? '1.0.0' : undefined,
    ...(opts.tooOld ? { tooOld: opts.tooOld } : {}),
    bin: provider,
    auth: { loggedIn, detail: '' },
    usingStoredApiKey,
    accounts: installed ? [{ id: accountId, label: accountId ? 'Work' : '', auth: { loggedIn, detail: '' }, usingStoredApiKey }] : [],
  };
}

describe("the lead member card's drafts", () => {
  const saved = { enabled: true, review: false, autoTidy: true };

  it('keeps what differs from what is saved, and forgets a change back', () => {
    const off = draftWith(saved, {}, { enabled: false });
    expect(off).toEqual({ enabled: false });
    expect(changes(off)).toBe(true);
    const both = draftWith(saved, off, { review: true });
    expect(both).toEqual({ enabled: false, review: true });
    // Switched back: as saved, so nothing to save for it.
    const back = draftWith(saved, both, { enabled: true });
    expect(back).toEqual({ review: true });
    expect(draftWith(saved, back, { review: false })).toEqual({});
    expect(changes({})).toBe(false);
  });

  it('leaves a part of the draft the change does not touch as it is', () => {
    // Saved meanwhile as the draft says (another browser): a later change elsewhere keeps it, which saves the same.
    expect(draftWith({ ...saved, enabled: false }, { enabled: false }, { autoTidy: false })).toEqual({ enabled: false, autoTidy: false });
  });

  it('hides the lead member card until at least one member is ready or linked directly, then keeps it shown', () => {
    expect(leadCardShown(0, undefined, false)).toBe(false);
    expect(leadCardShown(0, 'overview', false)).toBe(false);
    expect(leadCardShown(0, 'codex', false)).toBe(false);
    // Direct link / search result to Lead member still reveals it.
    expect(leadCardShown(0, 'lead', false)).toBe(true);
    // Once at least one member is ready, it shows.
    expect(leadCardShown(1, undefined, false)).toBe(true);
    // Once shown during this Settings visit, signing out all members does not hide it out from under the user.
    expect(leadCardShown(0, undefined, true)).toBe(true);
  });
});

describe('SettingsStore.adoptFirstLead()', () => {
  it('adopts the first ready non-Claude member on a fresh install, persists it, and never churns it afterwards', () => {
    const { db, settings } = tempSettings();
    try {
      // Nothing ready yet: stays at fallback 'claude', not persisted.
      expect(settings.adoptFirstLead([status('claude', { installed: false }), status('codex', { installed: false })])).toBe(false);
      expect(settings.lead.provider).toBe('claude');

      // Too-old CLI is not adopted.
      expect(settings.adoptFirstLead([status('claude', { installed: false }), status('codex', { tooOld: '0.1.0', loggedIn: true })])).toBe(
        false,
      );
      expect(settings.lead.provider).toBe('claude');

      // User connects Codex first: adopted as lead and persisted.
      expect(settings.adoptFirstLead([status('claude', { installed: false }), status('codex', { loggedIn: true })])).toBe(true);
      expect(settings.lead).toEqual({ provider: 'codex', model: undefined, effort: undefined, account: undefined });

      // Persisted across reopen, and later installing Claude Code does not override the adopted lead.
      const reopened = new SettingsStore(db);
      expect(reopened.lead.provider).toBe('codex');
      expect(reopened.adoptFirstLead([status('claude', { loggedIn: true }), status('codex', { loggedIn: true })])).toBe(false);
      expect(reopened.lead.provider).toBe('codex');
    } finally {
      db.close();
    }
  });

  it('adopts an open-source member or an API-key account when ready first, and respects an explicit user choice', () => {
    const { db, settings } = tempSettings();
    try {
      // Open-source member ready via model backend.
      expect(settings.adoptFirstLead([status('claude', { installed: false }), status('opencode', { loggedIn: true })])).toBe(true);
      expect(settings.lead.provider).toBe('opencode');
    } finally {
      db.close();
    }

    const second = tempSettings();
    try {
      // Explicit user choice is never overridden, even when that provider is signed out and another is ready.
      second.settings.setLead({ provider: 'grok' });
      expect(second.settings.adoptFirstLead([status('grok', { loggedIn: false }), status('codex', { loggedIn: true })])).toBe(false);
      expect(second.settings.lead.provider).toBe('grok');
    } finally {
      second.db.close();
    }

    const third = tempSettings();
    try {
      // Non-default account ready via stored API key is adopted along with its account id.
      const acc = third.settings.addAccount('antigravity', 'Work');
      expect(
        third.settings.adoptFirstLead([status('claude', { installed: false }), status('antigravity', { apiKey: true, accountId: acc })]),
      ).toBe(true);
      expect(third.settings.lead).toEqual({ provider: 'antigravity', model: undefined, effort: undefined, account: acc });
    } finally {
      third.db.close();
    }
  });

  it('passes over a member `canLead` refuses for the next one ready', () => {
    const { db, settings } = tempSettings();
    try {
      const ready = [status('opencode', { loggedIn: true }), status('goose', { loggedIn: true })];
      expect(settings.leadChosen).toBe(false);
      expect(settings.adoptFirstLead(ready, (p) => p !== 'opencode')).toBe(true);
      expect(settings.lead.provider).toBe('goose');
      expect(settings.leadChosen).toBe(true);
    } finally {
      db.close();
    }
  });
});

describe('the lead member adopted by ProviderService.statusAll()', () => {
  type Here = { platform: NodeJS.Platform; sandbox?: () => Promise<SandboxAvailability>; terminal?: Provider[] };
  /** A ProviderService whose CLIs answer `list`, on `here`; how often the sandbox was asked about. */
  function service(settings: SettingsStore, list: ProviderStatus[], here: Here) {
    let asked = 0;
    const sandbox = here.sandbox ?? (async () => ({ ok: true as const }));
    const providers = new ProviderService(settings, undefined, {
      platform: here.platform,
      sandboxAvailable: async () => {
        asked++;
        return sandbox();
      },
    });
    for (const p of here.terminal ?? []) settings.update(p as BuiltinProvider, { sandboxTerminal: true });
    const byProvider = new Map(list.map((s) => [s.provider, s]));
    vi.spyOn(providers, 'status').mockImplementation(async (p) => byProvider.get(p) ?? status(p, { installed: false }));
    return { providers, asked: () => asked };
  }

  it('never adopts OpenCode on Linux, which runs there with full access only, but the next one ready', async () => {
    const { db, settings } = tempSettings();
    try {
      // The image for a machine without internet: Claude Code on an endpoint is not signed in, the open agents are.
      const list = [status('claude', { loggedIn: false }), status('opencode', { loggedIn: true }), status('goose', { loggedIn: true })];
      await service(settings, list, { platform: 'linux' }).providers.statusAll();
      expect(settings.lead.provider).toBe('goose');
    } finally {
      db.close();
    }
  });

  it('never adopts an open agent on native Windows, but a CLI with a sign-in', async () => {
    const { db, settings } = tempSettings();
    try {
      const svc = service(settings, [status('opencode', { loggedIn: true }), status('pi', { loggedIn: true })], { platform: 'win32' });
      await svc.providers.statusAll();
      expect(settings.leadChosen).toBe(false);
      expect(settings.lead.provider).toBe('claude');
      // Refused before the sandbox is asked about.
      expect(svc.asked()).toBe(0);
      await service(settings, [status('pi', { loggedIn: true }), status('codex', { loggedIn: true })], {
        platform: 'win32',
      }).providers.statusAll();
      expect(settings.lead.provider).toBe('codex');
    } finally {
      db.close();
    }
  });

  it("never adopts an open agent where Harness Relay's own sandbox does not start, nor when asking fails", async () => {
    const { db, settings } = tempSettings();
    try {
      const list = [status('goose', { loggedIn: true }), status('cline', { loggedIn: true })];
      await service(settings, list, {
        platform: 'linux',
        sandbox: async () => ({ ok: false, reason: 'no bubblewrap' }),
      }).providers.statusAll();
      expect(settings.leadChosen).toBe(false);
      await service(settings, list, {
        platform: 'linux',
        sandbox: async () => {
          throw new Error('probe failed');
        },
      }).providers.statusAll();
      expect(settings.leadChosen).toBe(false);
      // Once it starts, the first one ready is adopted.
      await service(settings, list, { platform: 'linux' }).providers.statusAll();
      expect(settings.lead.provider).toBe('goose');
    } finally {
      db.close();
    }
  });

  it('adopts OpenHands on macOS only once its terminal switch is on', async () => {
    const { db, settings } = tempSettings();
    try {
      const list = [status('openhands', { loggedIn: true })];
      await service(settings, list, { platform: 'darwin' }).providers.statusAll();
      expect(settings.leadChosen).toBe(false);
      await service(settings, list, { platform: 'darwin', terminal: ['openhands'] }).providers.statusAll();
      expect(settings.lead.provider).toBe('openhands');
    } finally {
      db.close();
    }
  });

  it('asks nothing more once a lead member is chosen, and never changes it', async () => {
    const { db, settings } = tempSettings();
    try {
      settings.setLead({ provider: 'opencode' });
      const svc = service(settings, [status('goose', { loggedIn: true })], { platform: 'linux' });
      await svc.providers.statusAll();
      expect(settings.lead.provider).toBe('opencode');
      expect(svc.asked()).toBe(0);
    } finally {
      db.close();
    }
  });
});

describe('sandboxRefusal() and belowFullAccessRefusal()', () => {
  it('refuses every open agent below full access on native Windows, OpenCode alone on Linux, OpenHands on macOS without its switch', () => {
    for (const p of OPEN_PROVIDERS) {
      const agent = openAgents[p].process;
      expect(sandboxRefusal(agent, 'win32', { sandboxTerminal: true })).toBeTruthy();
      expect(Boolean(sandboxRefusal(agent, 'linux', {}))).toBe(p === 'opencode');
      expect(Boolean(sandboxRefusal(agent, 'darwin', {}))).toBe(p === 'openhands');
      expect(sandboxRefusal(agent, 'darwin', { sandboxTerminal: true })).toBeUndefined();
    }
  });

  it("adds Harness Relay's own sandbox, in its own words, asked only when nothing refused before", async () => {
    let asked = 0;
    const unavailable = async () => {
      asked++;
      return { ok: false as const, reason: 'bubblewrap is missing' };
    };
    const goose = openAgents.goose.process;
    expect(await belowFullAccessRefusal(goose, { platform: 'linux', sandboxAvailable: unavailable })).toBe('bubblewrap is missing');
    expect(await belowFullAccessRefusal(goose, { platform: 'linux', sandboxAvailable: async () => ({ ok: true }) })).toBeUndefined();
    asked = 0;
    expect(await belowFullAccessRefusal(openAgents.opencode.process, { platform: 'linux', sandboxAvailable: unavailable })).toBeTruthy();
    expect(asked).toBe(0);
  });
});

describe('lead-only agent config (native overrides)', () => {
  it('sends the config to keep or clear, and keeps each CLI’s draft while the card tries another', () => {
    const own: LeadNativeConfig = { nativeOff: ['mcp'], nativeItems: {}, nativeOn: [] };
    // Saved: the config, or `null` to clear it (left out, the server keeps the saved one).
    expect(leadUpdate({ provider: 'claude', native: own })).toEqual({ provider: 'claude', native: own });
    expect(leadUpdate({ provider: 'claude', model: 'opus' })).toEqual({ provider: 'claude', model: 'opus', native: null });
    // Claude Code's draft kept on the way to Codex, which had none; back to Claude Code, it is there again.
    const toCodex = switchLeadNative({}, 'claude', own, 'codex');
    expect(toCodex.native).toBeUndefined();
    const back = switchLeadNative(toCodex.kept, 'codex', undefined, 'claude');
    expect(back.native).toEqual(own);
    // Unticked on Claude Code before switching: nothing comes back.
    expect(switchLeadNative(switchLeadNative({}, 'claude', undefined, 'codex').kept, 'codex', undefined, 'claude').native).toBeUndefined();
  });

  it("never lets a member take the id built-in skills run the lead member as, whose runs take the lead's config", () => {
    const [member, other] = validateAgents([
      { id: LEAD_SKILL_AGENT_ID, name: 'Mallory', provider: 'claude', role: '' },
      { id: 'kept-id', name: 'Ann', provider: 'claude', role: '' },
    ]);
    expect(member!.id).not.toBe(LEAD_SKILL_AGENT_ID);
    expect(member!.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(other!.id).toBe('kept-id');
  });

  it('sanitizes, compares and resolves lead native config with isolation and safety rules', () => {
    // Drops unsupported parts/items/features for the chosen CLI.
    expect(
      leadNativeFor('codex', {
        nativeOff: ['mcp', 'tools', 'skills', 'subagents'],
        nativeItems: { mcp: ['srv-a'], tools: ['Bash'], skills: ['/a/SKILL.md'] },
        nativeOn: ['workflows', 'ultracode'],
      }),
    ).toEqual({
      nativeOff: ['skills', 'mcp', 'subagents'],
      nativeItems: { skills: ['/a/SKILL.md'], mcp: ['srv-a'] },
      nativeOn: [],
    });
    expect(leadNativeFor('claude', null)).toBeUndefined();
    expect(leadNativeFor('claude', [])).toBeUndefined();

    // Order-independent equality.
    const a: LeadNativeConfig = { nativeOff: ['mcp', 'hooks'], nativeItems: { skills: ['a', 'b'] }, nativeOn: ['workflows'] };
    const b: LeadNativeConfig = { nativeOff: ['hooks', 'mcp'], nativeItems: { skills: ['b', 'a'] }, nativeOn: ['workflows'] };
    expect(sameLeadNative(undefined, undefined)).toBe(true);
    expect(sameLeadNative(a, undefined)).toBe(false);
    expect(sameLeadNative(a, b)).toBe(true);
    expect(sameLeadNative(a, { ...b, nativeOn: [] })).toBe(false);

    // Resolution: inherits account when undefined, overrides when set, enforces read-only subagent rules, and forcedOffAll always wins.
    const acct: LeadNativeConfig = { nativeOff: ['hooks'], nativeItems: { mcp: ['acct'] }, nativeOn: ['workflows'] };
    expect(resolveLeadNative('claude', 'read-only', acct, undefined)).toEqual(acct);
    expect(resolveLeadNative('claude', 'read-only', acct, { nativeOff: ['mcp'], nativeItems: {}, nativeOn: [] })).toEqual({
      nativeOff: ['mcp'],
      nativeItems: {},
      nativeOn: [],
    });
    // Codex subagents are full-access-only: forced off in read-only even when lead custom config left them on.
    expect(
      resolveLeadNative(
        'codex',
        'read-only',
        { nativeOff: [], nativeItems: {}, nativeOn: [] },
        { nativeOff: [], nativeItems: {}, nativeOn: [] },
      ),
    ).toEqual({
      nativeOff: ['subagents'],
      nativeItems: {},
      nativeOn: [],
    });
    // Security lockdown (suggestions, untrusted project drafts) ALWAYS forces all supported parts off.
    expect(resolveLeadNative('claude', 'read-only', acct, { nativeOff: [], nativeItems: {}, nativeOn: ['workflows'] }, true)).toEqual({
      nativeOff: [...NATIVE_OFF_SUPPORT.claude],
      nativeItems: {},
      nativeOn: [],
    });
  });

  it('validates lead.native in validateLead and rejects invalid shapes', () => {
    const valid = validateLead({
      provider: 'claude',
      native: {
        nativeOff: ['mcp', 'hooks', 'memory', 'instructions'],
        nativeItems: { skills: ['my-skill'], tools: ['WebSearch'] },
        nativeOn: ['workflows'],
      },
    });
    expect(valid.native).toEqual({
      nativeOff: ['mcp', 'instructions', 'memory', 'hooks'],
      nativeItems: { skills: ['my-skill'], tools: ['WebSearch'] },
      nativeOn: ['workflows'],
    });
    // Explicit null clears native override.
    expect(validateLead({ provider: 'claude', native: null }).native).toBeUndefined();
    expect(() => validateLead({ provider: 'claude', native: 'bad' })).toThrow();
    expect(() => validateLead({ provider: 'claude', native: { nativeOff: ['bogus'] } })).toThrow();
    expect(() => validateLead({ provider: 'claude', native: { nativeItems: { nope: ['x'] } } })).toThrow();
    expect(() => validateLead({ provider: 'claude', native: { nativeOn: ['bogus'] } })).toThrow();
  });

  it('persists lead.native in SettingsStore without affecting runNative for regular team members', () => {
    const { db, settings } = tempSettings();
    try {
      settings.updateAccount('claude', '', {
        nativeOff: ['hooks'],
        nativeItems: { skills: ['acct-skill'] },
        nativeOn: ['workflows'],
      });
      settings.setLead({
        provider: 'claude',
        native: {
          nativeOff: ['mcp', 'memory', 'instructions'],
          nativeItems: { tools: ['Bash'] },
          nativeOn: [],
        },
      });
      // Regular team member runs NEVER see lead.native.
      expect(settings.runNative('claude', undefined, 'edit')).toEqual({
        nativeOff: ['hooks'],
        nativeItems: { skills: ['acct-skill'] },
        nativeOn: ['workflows'],
      });
      // Lead runs use lead.native.
      expect(settings.leadRunNative(settings.lead, 'review')).toEqual({
        nativeOff: ['mcp', 'instructions', 'memory'],
        nativeItems: { tools: ['Bash'] },
        nativeOn: [],
      });
      // Workflows the lead's own config ticks: its doctor's turn turns them on, its background runs never.
      const ticked = { ...settings.lead, native: { ...settings.lead.native!, nativeOn: ['workflows' as const] } };
      expect(settings.leadRunNative(ticked, 'doctor').nativeOn).toEqual(['workflows']);
      for (const kind of ['design', 'review', 'approve', 'name', 'tidy', 'draft'] as const)
        expect(settings.leadRunNative(ticked, kind)).toEqual({
          nativeOff: ['mcp', 'instructions', 'memory'],
          nativeItems: { tools: ['Bash'] },
          nativeOn: [],
        });
      // Persists across DB reload.
      const reopened = new SettingsStore(db);
      expect(reopened.lead.native).toEqual({
        nativeOff: ['mcp', 'instructions', 'memory'],
        nativeItems: { tools: ['Bash'] },
        nativeOn: [],
      });
      // Clearing lead.native returns to inheriting the account's settings.
      reopened.setLead({ provider: 'claude' });
      expect(reopened.lead.native).toBeUndefined();
      expect(reopened.leadRunNative(reopened.lead, 'doctor')).toEqual({
        nativeOff: ['hooks'],
        nativeItems: { skills: ['acct-skill'] },
        nativeOn: ['workflows'],
      });
      // Its background runs turn nothing on; a run that reads beyond its chat leaves everything out.
      for (const kind of ['design', 'review', 'approve', 'name', 'tidy', 'draft'] as const)
        expect(reopened.leadRunNative(reopened.lead, kind)).toEqual({
          nativeOff: ['hooks'],
          nativeItems: { skills: ['acct-skill'] },
          nativeOn: [],
        });
      for (const kind of ['suggest', 'data-draft', 'project-draft'] as const)
        expect(reopened.leadRunNative(reopened.lead, kind)).toEqual({
          nativeOff: [...NATIVE_OFF_SUPPORT.claude],
          nativeItems: {},
          nativeOn: [],
        });
    } finally {
      db.close();
    }
  });

  it('client draft helpers seed from account, restore saved, toggle cleanly and count items', () => {
    const acct = {
      nativeOff: ['mcp', 'hooks'] as const,
      nativeItems: { skills: ['s1'] },
      nativeOn: ['workflows'] as const,
    };
    const seeded = initialLeadNative('claude', {
      nativeOff: [...acct.nativeOff],
      nativeItems: acct.nativeItems,
      nativeOn: [...acct.nativeOn],
    });
    expect(seeded).toEqual({ nativeOff: ['mcp', 'hooks'], nativeItems: { skills: ['s1'] }, nativeOn: ['workflows'] });
    expect(leadNativeCounts(seeded)).toEqual({ offCount: 3, onCount: 1 });
    expect(leadNativeCounts({ nativeOff: ['subagents'], nativeItems: {}, nativeOn: [] })).toEqual({ offCount: 1, onCount: 0 });
    expect(leadNativeCounts(undefined)).toEqual({ offCount: 0, onCount: 0 });

    const saved: LeadNativeConfig = { nativeOff: ['skills'], nativeItems: {}, nativeOn: [] };
    // Turning on with a saved config restores saved rather than overwriting with account defaults.
    expect(toggleLeadNative('claude', undefined, true, undefined, saved)).toEqual(saved);
    // Turning off clears back to inherit mode.
    expect(toggleLeadNative('claude', saved, false, undefined, saved)).toBeUndefined();
    // Turning on without saved seeds from the account.
    expect(
      toggleLeadNative('claude', undefined, true, {
        nativeOff: [...acct.nativeOff],
        nativeItems: acct.nativeItems,
        nativeOn: [...acct.nativeOn],
      }),
    ).toEqual(seeded);
  });

  it('offers a choice only for the CLIs whose runs can leave something out or turn something on', () => {
    expect(leadConfigurable('claude')).toBe(true);
    expect(leadConfigurable('codex')).toBe(true);
    expect(leadConfigurable('pi')).toBe(true);
    // Antigravity has no switch for anything it loads by itself.
    expect(leadConfigurable('antigravity')).toBe(false);
  });

  it('resets model/account/effort when per-task routing switches to another member, and clears draft when reverted', () => {
    const claudeHaiku = { provider: 'claude' as const, model: 'claude-haiku-4-5', account: 'work', effort: 'low' };
    // Switching to another member drops the previous member's model/account/effort.
    expect(routingWithProvider(claudeHaiku, 'grok')).toEqual({ provider: 'grok' });
    // Keeping the same member preserves its fields.
    expect(routingWithProvider(claudeHaiku, 'claude')).toEqual(claudeHaiku);
    // Clearing member returns null (inherit default lead).
    expect(routingWithProvider(claudeHaiku, '')).toBeNull();
    // Picking a model updates model while keeping member/account/effort, and clearing model omits it.
    expect(routingWithModel({ provider: 'grok' }, 'grok-4')).toEqual({ provider: 'grok', model: 'grok-4' });
    expect(routingWithModel({ provider: 'grok', model: 'grok-4' }, '   ')).toEqual({ provider: 'grok' });
    expect(routingWithModel(null, 'grok-4')).toBeNull();
    // Draft stays empty when a row is edited back to its saved value.
    const saved = { tidy: { provider: 'claude' as const, model: 'claude-haiku-4-5' } };
    const d1 = routingDraftWith(saved, {}, 'tidy', { provider: 'grok' });
    expect(d1).toEqual({ tidy: { provider: 'grok' } });
    const d2 = routingDraftWith(saved, d1, 'tidy', { provider: 'claude', model: 'claude-haiku-4-5' });
    expect(d2).toEqual({});
    // Clearing an unsaved row leaves the draft empty.
    expect(routingDraftWith(saved, {}, 'review', null)).toEqual({});
  });
});

describe('immediate auto-save state machine and Lead/Memory/Suggestions patch builders', () => {
  it('computes minimal leadSettingsPatch for lead, routing, and toggle changes', () => {
    const base: LeadCardSettingsSnapshot = {
      lead: { provider: 'claude', model: 'claude-sonnet-4-6' },
      leadByKind: { tidy: { provider: 'claude', model: 'claude-haiku-4-5' } },
      chatTitles: true,
      focusReading: true,
      techDepth: 'plain',
      coachingMode: true,
    };
    expect(leadSettingsPatch(base, { ...base })).toBeUndefined();

    // Changing only chatTitles sends only chatTitles.
    expect(leadSettingsPatch(base, { ...base, chatTitles: false })).toEqual({ chatTitles: false });

    // Changing lead sends full leadUpdate with explicit native: null when cleared.
    expect(leadSettingsPatch(base, { ...base, lead: { provider: 'codex' } })).toEqual({
      lead: { provider: 'codex', native: null },
    });

    // Clearing a per-task routing entry sends null for that kind; adding another sends the new entry.
    expect(
      leadSettingsPatch(base, {
        ...base,
        leadByKind: { design: { provider: 'grok', model: 'grok-4' } },
      }),
    ).toEqual({
      leadByKind: {
        tidy: null,
        design: { provider: 'grok', model: 'grok-4' },
      },
    });

    // Changing techDepth, focusReading, and coachingMode together sends only those changed keys.
    expect(
      leadSettingsPatch(base, {
        ...base,
        focusReading: false,
        techDepth: 'technical',
        coachingMode: false,
      }),
    ).toEqual({
      focusReading: false,
      techDepth: 'technical',
      coachingMode: false,
    });
  });

  it('validates memory embeddings client-side and allows turning embeddings off even when URL/model is half-edited', () => {
    expect(
      isValidMemoryEmbedding({
        enabled: true,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'nomic-embed-text',
      }),
    ).toBe(true);
    expect(
      isValidMemoryEmbedding({
        enabled: true,
        provider: 'openai-local',
        baseUrl: 'https://localhost:8080/v1',
        model: 'text-embedding-3-small',
      }),
    ).toBe(true);
    expect(
      isValidMemoryEmbedding({
        enabled: true,
        provider: 'ollama',
        baseUrl: 'https://example.com',
        model: 'nomic-embed-text',
      }),
    ).toBe(false);
    expect(
      isValidMemoryEmbedding({
        enabled: true,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:abc',
        model: 'nomic-embed-text',
      }),
    ).toBe(false);
    expect(
      isValidMemoryEmbedding({
        enabled: true,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: '   ',
      }),
    ).toBe(false);

    const saved = {
      enabled: true,
      review: false,
      autoTidy: true,
      archiveRetentionDays: 30,
      legacyRanking: false,
      embedding: {
        enabled: true,
        provider: 'ollama' as const,
        baseUrl: 'http://127.0.0.1:11434',
        model: 'nomic-embed-text',
      },
    };
    expect(memorySettingsPatch(saved, { ...saved })).toEqual({
      patch: {},
      valid: true,
      changed: false,
      embeddingInvalid: false,
      retentionInvalid: false,
    });
    expect(memorySettingsPatch(saved, { ...saved, archiveRetentionDays: 45 })).toEqual({
      patch: { archiveRetentionDays: 45 },
      valid: true,
      changed: true,
      embeddingInvalid: false,
      retentionInvalid: false,
    });
    // Empty or out-of-range raw archiveRetentionDays never coerces to 0 and never dispatches.
    expect(memorySettingsPatch(saved, { ...saved }, { archiveRetentionRaw: '' })).toEqual({
      patch: {},
      valid: false,
      changed: true,
      embeddingInvalid: false,
      retentionInvalid: true,
    });
    expect(memorySettingsPatch(saved, { ...saved }, { archiveRetentionRaw: '400' })).toEqual({
      patch: {},
      valid: false,
      changed: true,
      embeddingInvalid: false,
      retentionInvalid: true,
    });
    expect(memorySettingsPatch(saved, { ...saved }, { archiveRetentionRaw: '45' })).toEqual({
      patch: { archiveRetentionDays: 45 },
      valid: true,
      changed: true,
      embeddingInvalid: false,
      retentionInvalid: false,
    });
    // Half-edited invalid URL while enabled blocks saving embedding without spamming HTTP 400.
    expect(
      memorySettingsPatch(saved, {
        ...saved,
        embedding: { ...saved.embedding, baseUrl: 'http://127.0.0.1:abc' },
      }),
    ).toEqual({ patch: {}, valid: false, changed: true, embeddingInvalid: true, retentionInvalid: false });
    // An invalid embedding draft never silently blocks unrelated valid memory switches from saving.
    const withInvalidAndToggle = {
      ...saved,
      review: true,
      embedding: { ...saved.embedding, baseUrl: 'http://192.168.1.50:11434' },
    };
    expect(memorySettingsPatch(saved, withInvalidAndToggle)).toEqual({
      patch: { review: true },
      valid: true,
      changed: true,
      embeddingInvalid: true,
      retentionInvalid: false,
    });
    // Once the server confirms `{ review: true }`, re-evaluating leaves only the invalid embedding (stops cleanly, preserves draft).
    expect(memorySettingsPatch({ ...saved, review: true }, withInvalidAndToggle)).toEqual({
      patch: {},
      valid: false,
      changed: true,
      embeddingInvalid: true,
      retentionInvalid: false,
    });
    // Turning embedding off falls back to the saved valid loopback URL/model so disabling always succeeds...
    const disabledWithBadUrl = {
      ...saved,
      embedding: { ...saved.embedding, enabled: false, baseUrl: 'not-a-url', model: '' },
    };
    const disableEval = memorySettingsPatch(saved, disabledWithBadUrl);
    expect(disableEval).toEqual({
      patch: {
        embedding: {
          enabled: false,
          provider: 'ollama',
          baseUrl: 'http://127.0.0.1:11434',
          model: 'nomic-embed-text',
        },
      },
      valid: true,
      changed: true,
      embeddingInvalid: false,
      retentionInvalid: false,
    });
    // ...and once the server returns that disabled fallback, re-evaluating against the still-unreplaced local draft
    // reaches a fixed point (`changed: false`) so auto-save settles to idle instead of looping infinitely.
    const serverAfterDisable = { ...saved, embedding: disableEval.patch.embedding! };
    expect(memorySettingsPatch(serverAfterDisable, disabledWithBadUrl)).toEqual({
      patch: {},
      valid: true,
      changed: false,
      embeddingInvalid: false,
      retentionInvalid: false,
    });
    expect(
      suggestionSettingsPatch({ enabled: true, autoExplore: false, outside: true }, { enabled: true, autoExplore: true, outside: true }),
    ).toEqual({
      patch: { autoExplore: true },
      changed: true,
    });
  });

  it('serializes rapid edits, never clobbers invalid/newer drafts, and bounds failures with explicit retry', () => {
    expect(cardShowsManualSaveButton('lead')).toBe(false);
    expect(cardShowsManualSaveButton('limits')).toBe(false);
    expect(autoSaveDisablesInputs('saving')).toBe(false);

    // 1. Valid edit from idle dispatches immediately.
    const s1 = autoSaveStep('idle', { kind: 'edit', valid: true, changed: true });
    expect(s1).toEqual({
      phase: 'saving',
      dispatch: true,
      showSaved: false,
      clearError: true,
      showError: false,
      syncDraftFromServer: false,
    });
    expect(autoSaveInFlight(s1.phase)).toBe(true);
    expect(autoSaveCanActOnSaved(s1.phase, false)).toBe(false);

    // 2. Rapid second edit while in-flight coalesces into saving-dirty without concurrent dispatch.
    const s2 = autoSaveStep(s1.phase, { kind: 'edit', valid: true, changed: true });
    expect(s2.phase).toBe('saving-dirty');
    expect(s2.dispatch).toBe(false);

    // 3. First response returns while second edit still differs: immediately drains without showing Saved or clobbering.
    const s3 = autoSaveStep(s2.phase, { kind: 'response-ok', stillChanged: true, valid: true });
    expect(s3).toEqual({
      phase: 'saving',
      dispatch: true,
      showSaved: false,
      clearError: true,
      showError: false,
      syncDraftFromServer: false,
    });

    // 4. Second response settles: idle, shows Saved, allows syncDraftFromServer and saved-state actions.
    const s4 = autoSaveStep(s3.phase, { kind: 'response-ok', stillChanged: false, valid: true });
    expect(s4).toEqual({
      phase: 'idle',
      dispatch: false,
      showSaved: true,
      clearError: true,
      showError: false,
      syncDraftFromServer: true,
    });
    expect(autoSaveSettled(s4.phase)).toBe(true);
    expect(autoSaveCanActOnSaved(s4.phase, false)).toBe(true);

    // 5. Invalid edit while in-flight followed by response-ok does NOT clobber the invalid draft and does NOT say Saved.
    const s5 = autoSaveStep('saving', { kind: 'edit', valid: false, changed: true });
    expect(s5.phase).toBe('saving');
    expect(s5.dispatch).toBe(false);
    const s6 = autoSaveStep(s5.phase, { kind: 'response-ok', stillChanged: true, valid: false });
    expect(s6).toEqual({
      phase: 'idle',
      dispatch: false,
      showSaved: false,
      clearError: true,
      showError: false,
      syncDraftFromServer: false,
    });

    // 6. Failure from saving stops in failed (no loop) and shows Retry; Retry re-dispatches once.
    const sErr = autoSaveStep('saving', { kind: 'response-err', stillChanged: true, valid: true });
    expect(sErr).toEqual({
      phase: 'failed',
      dispatch: false,
      showSaved: false,
      clearError: false,
      showError: true,
      syncDraftFromServer: false,
    });
    expect(autoSaveShowsRetry(sErr.phase)).toBe(true);
    expect(autoSaveShowsRetry('idle')).toBe(false);
    const sRetry = autoSaveStep(sErr.phase, { kind: 'retry', valid: true, changed: true });
    expect(sRetry.phase).toBe('saving');
    expect(sRetry.dispatch).toBe(true);

    // 7. Failure from saving-dirty tries the newer edit once (transitions to saving, consuming dirty).
    const sDirtyErr = autoSaveStep('saving-dirty', { kind: 'response-err', stillChanged: true, valid: true });
    expect(sDirtyErr.phase).toBe('saving');
    expect(sDirtyErr.dispatch).toBe(true);
  });
});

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
import { OPEN_PROVIDERS, type Provider, type ProviderStatus } from '../src/shared/types';
import { changes, draftWith, leadCardShown } from '../src/web/leadCard';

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
      const acc = third.settings.addAccount('cursor', 'Work');
      expect(
        third.settings.adoptFirstLead([status('claude', { installed: false }), status('cursor', { apiKey: true, accountId: acc })]),
      ).toBe(true);
      expect(third.settings.lead).toEqual({ provider: 'cursor', model: undefined, effort: undefined, account: acc });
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
    for (const p of here.terminal ?? []) settings.update(p, { sandboxTerminal: true });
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

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openAgents } from '../src/server/agents/index';
import { sandboxRefusal } from '../src/server/agents/open';
import { openDatabase } from '../src/server/db';
import { SettingsStore } from '../src/server/settings';
import { OPEN_PROVIDERS, isOpenProvider, type Provider, type ProviderStatus } from '../src/shared/types';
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

  it('never adopts a member whose read-only runs are refused here, as OpenCode on Linux, but the next one ready', () => {
    const { db, settings } = tempSettings();
    try {
      // The image for a machine without internet: Claude Code on an endpoint is not signed in, the open agents are.
      const ready = [status('claude', { loggedIn: false }), status('opencode', { loggedIn: true }), status('goose', { loggedIn: true })];
      const onLinux = (p: Provider) => !isOpenProvider(p) || !sandboxRefusal(openAgents[p].process, 'linux');
      expect(settings.adoptFirstLead(ready, onLinux)).toBe(true);
      expect(settings.lead.provider).toBe('goose');
    } finally {
      db.close();
    }

    const second = tempSettings();
    try {
      // On native Windows none of the open agents runs below full access: none is adopted.
      const onWindows = (p: Provider) => !isOpenProvider(p) || !sandboxRefusal(openAgents[p].process, 'win32');
      expect(second.settings.adoptFirstLead([status('opencode', { loggedIn: true }), status('pi', { loggedIn: true })], onWindows)).toBe(
        false,
      );
      expect(second.settings.lead.provider).toBe('claude');
      expect(second.settings.adoptFirstLead([status('pi', { loggedIn: true }), status('codex', { loggedIn: true })], onWindows)).toBe(true);
      expect(second.settings.lead.provider).toBe('codex');
    } finally {
      second.db.close();
    }
  });
});

describe('sandboxRefusal()', () => {
  it('refuses every open agent below full access on native Windows, and OpenCode alone on Linux', () => {
    for (const p of OPEN_PROVIDERS) {
      expect(sandboxRefusal(openAgents[p].process, 'win32')).toBeTruthy();
      expect(Boolean(sandboxRefusal(openAgents[p].process, 'linux'))).toBe(p === 'opencode');
      expect(sandboxRefusal(openAgents[p].process, 'darwin')).toBeUndefined();
    }
  });
});

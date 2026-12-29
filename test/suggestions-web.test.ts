/*
 * Suggestions to explore in the page (src/web/suggestions.ts): Labs' lists and words, a card's buttons, the
 * bell's count, the inbox's link (src/web/alerts.ts) and the page telling the user of a new suggestion
 * (`PageAlerts.heardSuggestions`).
 */
import { describe, expect, it } from 'vitest';
import { BACKGROUND_DELAY_MS, INBOX_HASH, PageAlerts, opensInbox, type PageEnv } from '../src/web/alerts';
import { sameSummary } from '../src/web/inbox';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import {
  cardActions,
  firstSuggestionFilter,
  inboxCount,
  passStatus,
  sourceLabels,
  stateLabel,
  suggestionCounts,
  suggestionsIn,
  suggestionsManaged,
  unseenIds,
} from '../src/web/suggestions';
import type { Conversation, Suggestion } from '../src/shared/types';

const s = (over: Partial<Suggestion> & { id: string }): Suggestion => ({
  topic: 't',
  why: 'w',
  prompt: 'p',
  sources: [],
  state: 'waiting',
  createdAt: 1,
  read: false,
  ...over,
});

describe("Labs' lists", () => {
  const list = [s({ id: 'a' }), s({ id: 'b', state: 'explored' }), s({ id: 'c', state: 'declined' }), s({ id: 'd', state: 'declined' })];

  it('counts by state and opens on the waiting ones, else those explored', () => {
    const counts = suggestionCounts(list);
    expect(counts).toEqual({ waiting: 1, explored: 1, declined: 2 });
    expect(firstSuggestionFilter(counts)).toBe('waiting');
    expect(firstSuggestionFilter({ waiting: 0, explored: 1, declined: 2 })).toBe('explored');
    expect(firstSuggestionFilter({ waiting: 0, explored: 0, declined: 2 })).toBe('declined');
    expect(firstSuggestionFilter({ waiting: 0, explored: 0, declined: 0 })).toBe('explored');
    expect(suggestionsIn(list, 'declined').map((x) => x.id)).toEqual(['c', 'd']);
  });

  it('shows more than its switch while it is on, or while suggestions are kept', () => {
    const settings = { enabled: false, autoExplore: false, outside: false };
    expect(suggestionsManaged({ settings, suggestions: [] })).toBe(false);
    expect(suggestionsManaged({ settings, suggestions: list })).toBe(true);
    expect(suggestionsManaged({ settings: { ...settings, enabled: true }, suggestions: [] })).toBe(true);
  });

  it('says how the last pass went', () => {
    const when = () => 'today';
    expect(passStatus(en, { looking: true }, when)).toBe(en.suggestions.looking);
    expect(passStatus(en, { looking: false }, when)).toBe(en.suggestions.never);
    expect(passStatus(en, { looking: false, lastPass: { at: 1, chats: 0, outside: 0, made: 0, quiet: true } }, when)).toBe(
      'Last looked today: nothing new',
    );
    expect(passStatus(en, { looking: false, lastPass: { at: 1, chats: 0, outside: 0, made: 0, error: 'boom' } }, when)).toBe(
      'The last look failed (today): boom',
    );
    expect(passStatus(en, { looking: false, lastPass: { at: 1, chats: 3, outside: 1, made: 2 } }, when)).toBe(
      'Last looked today: 3 chats and 1 outside session, 2 suggestions',
    );
    expect(passStatus(zhTW, { looking: false, lastPass: { at: 1, chats: 1, outside: 0, made: 1 } }, when)).toBe(
      '上次查看：today，看了 1 個對話，提議 1 個主題',
    );
  });
});

describe('a card', () => {
  it('names where a suggestion came from: a chat by its title now, an outside session by its CLI and folder', () => {
    const sources: Suggestion['sources'] = [
      { kind: 'chat', conversationId: 'c1', title: 'Old title' },
      { kind: 'chat', conversationId: 'gone', title: 'Deleted chat' },
      { kind: 'outside', cli: 'claude', project: '/home/me/app', at: 1 },
      { kind: 'outside', cli: 'codex', at: 1 },
    ];
    expect(sourceLabels(en, sources, { c1: 'New title' })).toEqual([
      '"New title"',
      '"Deleted chat"',
      'Anthropic Claude Code (app)',
      'OpenAI Codex',
    ]);
    expect(sourceLabels(zhTW, sources.slice(2, 3))).toEqual(['Anthropic Claude Code（app）']);
  });

  it('says when it was explored without asking', () => {
    expect(stateLabel(en, { state: 'explored', auto: true })).toBe('Explored for you');
    expect(stateLabel(en, { state: 'explored' })).toBe('Explored');
    expect(stateLabel(zhTW, { state: 'declined' })).toBe('沒興趣');
  });

  it('offers Explore and Not interested while it waits, its chat once explored, and Forget once answered', () => {
    expect(cardActions({ state: 'waiting' }, {})).toEqual({ explore: true, decline: true, open: false, gone: false, forget: false });
    expect(cardActions({ state: 'explored', conversationId: 'c' }, { c: 'Chat' })).toEqual({
      explore: false,
      decline: true,
      open: true,
      gone: false,
      forget: true,
    });
    expect(cardActions({ state: 'explored', conversationId: 'c' }, {})).toMatchObject({ open: false, gone: true, explore: true });
    // Declined: the user may change their mind.
    expect(cardActions({ state: 'declined' }, {})).toEqual({ explore: true, decline: false, open: false, gone: false, forget: true });
  });
});

describe('the bell and the inbox', () => {
  it('counts Needs attention, unread notifications, and active suggestions together', () => {
    expect(inboxCount({ unread: 2 })).toBe(2);
    expect(inboxCount({ unread: 2, suggestions: { unread: 3, newest: 's', topic: 't' } })).toBe(5);
    expect(inboxCount({ unread: 0, attentionCount: 24, suggestionsCount: 5 })).toBe(29);
    expect(inboxCount({ unread: 2, attentionCount: 24, suggestionsCount: 5, suggestions: { unread: 1, newest: 's', topic: 't' } })).toBe(
      31,
    );
    expect(unseenIds([s({ id: 'a' }), s({ id: 'b', read: true })])).toEqual(['a']);
  });

  it('tells two summaries apart by their suggestions too', () => {
    const base = { unread: 0, unreadIn: [] };
    expect(sameSummary(base, { ...base })).toBe(true);
    expect(sameSummary(base, { ...base, suggestions: { unread: 1, newest: 's1', topic: 't' } })).toBe(false);
    expect(
      sameSummary(
        { ...base, suggestions: { unread: 1, newest: 's1', topic: 't' } },
        { ...base, suggestions: { unread: 1, newest: 's2', topic: 't' } },
      ),
    ).toBe(false);
  });

  it("knows the inbox's link", () => {
    expect(INBOX_HASH).toBe('#/inbox');
    expect(opensInbox('#/inbox')).toBe(true);
    expect(opensInbox('#inbox')).toBe(true);
    expect(opensInbox('#/c/inbox')).toBe(false);
  });
});

describe('the page telling the user of a new suggestion', () => {
  function page(o: { visible?: boolean; focused?: boolean; push?: boolean; done?: boolean } = {}) {
    const state = { visible: o.visible ?? true, focused: o.focused ?? false, push: o.push ?? false };
    const played: string[] = [];
    const shown: { title: string; body: string; tag: string; url: string }[] = [];
    const later: (() => void)[] = [];
    const data = new Map<string, string>();
    const env: PageEnv = {
      visible: () => state.visible,
      focused: () => state.focused,
      allowed: () => true,
      pushActive: () => state.push,
      prefs: () => ({ notify: true, sound: true, done: o.done ?? true, needs: true }),
      storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) },
      now: () => 1000,
      later: (fn, ms) => {
        expect(ms).toBe(BACKGROUND_DELAY_MS);
        later.push(fn);
      },
      play: (kind) => void played.push(kind),
      show: async (title, body, tag, url) => void shown.push({ title, body, tag, url }),
    };
    const alerts = new PageAlerts({
      viewing: () => undefined,
      conversation: async () => ({ agents: [], messages: [] }) as unknown as Conversation,
      messages: () => en.notifications,
      suggestionMessages: () => en.suggestions,
      env,
    });
    return { alerts, played, shown, later, state };
  }
  const one = (newest: string, unread = 1) => ({ unread, newest, topic: `Topic ${newest}` });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it('starts from the first it hears, then tells of a newer one with a sound and a notification that opens the inbox', async () => {
    const p = page();
    p.alerts.heardSuggestions(one('s1'));
    p.alerts.heardSuggestions(one('s1'));
    expect(p.played).toEqual([]);
    p.alerts.heardSuggestions(one('s2', 2));
    await settle();
    expect(p.played).toEqual(['done']);
    expect(p.shown).toEqual([{ title: '2 things to explore', body: 'Topic s2', tag: 'relay-suggestions', url: '#/inbox' }]);
    // None left, then one again.
    p.alerts.heardSuggestions(undefined);
    p.alerts.heardSuggestions(one('s3'));
    await settle();
    expect(p.played).toEqual(['done', 'done']);
  });

  it('waits in a tab in the background, says nothing when push tells it, nor when replies are not wanted', async () => {
    const back = page({ visible: false });
    back.alerts.heardSuggestions(undefined);
    back.alerts.heardSuggestions(one('s1'));
    expect(back.played).toEqual([]);
    back.later.forEach((fn) => fn());
    await settle();
    expect(back.played).toEqual(['done']);

    const pushed = page({ visible: false, push: true });
    pushed.alerts.heardSuggestions(undefined);
    pushed.alerts.heardSuggestions(one('s1'));
    pushed.later.forEach((fn) => fn());
    await settle();
    expect([pushed.played, pushed.shown]).toEqual([[], []]);

    const quiet = page({ done: false });
    quiet.alerts.heardSuggestions(undefined);
    quiet.alerts.heardSuggestions(one('s1'));
    await settle();
    expect(quiet.played).toEqual([]);
  });

  it('says nothing of what push told while the page was away', async () => {
    const p = page({ push: true });
    p.alerts.heard([]);
    p.alerts.heardSuggestions(undefined);
    p.alerts.returned();
    p.alerts.heardSuggestions(one('s1'));
    await settle();
    expect(p.played).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { ATTENTION_KINDS } from '../src/shared/attention';
import type { InboxItem, InboxSummary } from '../src/shared/types';
import {
  BADGE_MAX,
  EMPTY_INBOX,
  INBOX_TABS,
  attentionHref,
  badgeText,
  defaultInboxTab,
  inboxBellTone,
  inboxCounts,
  inboxHref,
  inboxLine,
  inboxShowsNotificationActions,
  inboxTone,
  markedRead,
  mobileMenuDotTone,
  nextInboxTab,
  readOnView,
  readPayloadFor,
  readViewKey,
  sameSummary,
  shouldMarkSuggestionsRead,
} from '../src/web/inbox';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';

const item = (id: string, conversationId: string, read = false, s: Partial<InboxItem> = {}): InboxItem => ({
  id,
  conversationId,
  title: `Chat ${conversationId}`,
  kind: 'done',
  createdAt: 1,
  read,
  ...s,
});

describe('the notification inbox in the page', () => {
  it("counts the bell's unread notifications, up to 99+", () => {
    expect(badgeText(0)).toBe('');
    expect(badgeText(-1)).toBe('');
    expect(badgeText(Number.NaN)).toBe('');
    expect(badgeText(1)).toBe('1');
    expect(badgeText(BADGE_MAX)).toBe('99');
    expect(badgeText(BADGE_MAX + 1)).toBe('99+');
  });

  it('tells a summary that changed from one that did not', () => {
    const a: InboxSummary = {
      unread: 2,
      unreadIn: ['c1', 'c2'],
      unreadProjects: ['g1'],
      newest: 'n2',
      projectAdjustments: [{ id: 'p1', groupId: 'g1', title: 'Launch', text: 'Verify owners' }],
    };
    expect(
      sameSummary(a, {
        ...a,
        unreadIn: ['c1', 'c2'],
        unreadProjects: ['g1'],
        projectAdjustments: [{ id: 'p1', groupId: 'g1', title: 'Launch', text: 'Verify owners' }],
      }),
    ).toBe(true);
    expect(sameSummary(a, { ...a, unread: 3 })).toBe(false);
    expect(sameSummary(a, { ...a, newest: 'n3' })).toBe(false);
    expect(sameSummary(a, { ...a, unreadIn: ['c2', 'c1'] })).toBe(false);
    expect(sameSummary(a, { ...a, unreadIn: ['c1'] })).toBe(false);
    expect(sameSummary(a, { ...a, unreadProjects: ['g2'] })).toBe(false);
    expect(sameSummary(a, { ...a, projectAdjustments: [{ id: 'p2', groupId: 'g1', title: 'Launch', text: 'Verify owners' }] })).toBe(false);
    expect(sameSummary(EMPTY_INBOX, { unread: 0, unreadIn: [] })).toBe(true);
  });

  it('reads the notifications of the chat or project on screen, only while the user can see it', () => {
    const summary: InboxSummary = { unread: 3, unreadIn: ['c1', 'c2'], unreadProjects: ['g1'], newest: 'n3' };
    const seen = { visible: true, focused: true };
    expect(readOnView({ page: 'chat', id: 'c1' }, summary, seen)).toEqual({ conversationId: 'c1' });
    expect(readOnView({ page: 'task', id: 'g1' }, summary, seen)).toEqual({ groupId: 'g1' });
    expect(readOnView({ page: 'task', id: 'g1', adjustments: true }, summary, seen)).toEqual({ groupId: 'g1' });
    // Nothing unread there, another page, or the user is not looking.
    expect(readOnView({ page: 'chat', id: 'c3' }, summary, seen)).toBeUndefined();
    expect(readOnView({ page: 'task', id: 'g2' }, summary, seen)).toBeUndefined();
    expect(readOnView({ page: 'home' }, summary, seen)).toBeUndefined();
    expect(readOnView({ page: 'chat', id: 'c1' }, summary, { visible: false, focused: true })).toBeUndefined();
    expect(readOnView({ page: 'chat', id: 'c1' }, summary, { visible: true, focused: false })).toBeUndefined();
    expect(readOnView({ page: 'task', id: 'g1' }, summary, { visible: true, focused: false })).toBeUndefined();
    // Already on its way (chat and project keys never collide).
    expect(readOnView({ page: 'chat', id: 'c1' }, summary, seen, readViewKey({ conversationId: 'c1' }))).toBeUndefined();
    expect(readOnView({ page: 'chat', id: 'c2' }, summary, seen, readViewKey({ conversationId: 'c1' }))).toEqual({ conversationId: 'c2' });
    expect(readOnView({ page: 'task', id: 'g1' }, summary, seen, readViewKey({ groupId: 'g1' }))).toBeUndefined();
    expect(readOnView({ page: 'task', id: 'g1' }, summary, seen, readViewKey({ conversationId: 'g1' }))).toEqual({ groupId: 'g1' });
  });

  it('links project notifications to the project adjustments view and builds their read payloads', () => {
    expect(inboxHref({ conversationId: 'c1' })).toBe('#/c/c1');
    expect(inboxHref({ groupId: 'g/1' })).toBe('#/task/g%2F1/adjustments');
    expect(readPayloadFor({ id: 'n1', conversationId: 'c1' })).toEqual({ conversationId: 'c1' });
    expect(readPayloadFor({ id: 'n2', groupId: 'g1' })).toEqual({ groupId: 'g1' });
    expect(readPayloadFor({ id: 'n3' })).toEqual({ ids: ['n3'] });
  });

  it('says what happened in the page’s language, with the agent when it is known', () => {
    expect(inboxLine({ kind: 'done', agent: 'Claude' }, en.notifications)).toBe('Claude finished replying');
    expect(inboxLine({ kind: 'approval' }, en.notifications)).toBe('A member needs your decision');
    expect(inboxLine({ kind: 'answer', agent: 'Codex' }, zhTW.notifications)).toBe('Codex 問了你一個問題');
    expect(inboxLine({ kind: 'confirm' }, zhTW.notifications)).toBe(zhTW.notifications.alert.confirm());
    expect(inboxLine({ kind: 'handback' }, en.notifications)).toBe('The team reached a limit and handed the chat back to you');
    expect(inboxLine({ kind: 'handback' }, zhTW.notifications)).toBe('團隊到了上限，交還給你');
    expect(inboxLine({ kind: 'adjustments' }, en.notifications)).toBe('The lead member suggested task adjustments');
    expect(inboxLine({ kind: 'adjustments' }, zhTW.notifications)).toBe('首席成員建議調整任務');
    expect(inboxLine({ kind: 'brief' }, en.notifications)).toBe('Goal & brief are ready to review and save');
    expect(inboxLine({ kind: 'brief' }, zhTW.notifications)).toBe('目標與規格已整理完成，等你檢視並儲存');
    expect(inboxLine({ kind: 'briefError' }, en.notifications)).toBe('Couldn’t summarize the goal & brief');
    expect(inboxLine({ kind: 'briefError' }, zhTW.notifications)).toBe('沒能自動整理目標與規格');
  });

  it('marks what needs the user apart from errors and replies done', () => {
    expect(
      ['approval', 'confirm', 'answer', 'blocked', 'handback', 'adjustments', 'brief'].map((k) => inboxTone(k as InboxItem['kind'])),
    ).toEqual(['needs', 'needs', 'needs', 'needs', 'needs', 'needs', 'needs']);
    expect(inboxTone('error')).toBe('error');
    expect(inboxTone('briefError')).toBe('error');
    expect(inboxTone('done')).toBe('done');
  });

  it('links brief synthesis notifications directly to the discovery chat brief dialog and tracks summary diffs', () => {
    expect(inboxHref({ conversationId: 'c-disc', kind: 'brief' })).toBe('#/c/c-disc/brief');
    expect(inboxHref({ conversationId: 'c-disc', groupId: 'g-1', kind: 'brief' })).toBe('#/c/c-disc/brief');
    expect(inboxHref({ conversationId: 'c-disc', kind: 'briefError' })).toBe('#/c/c-disc/brief');
    expect(
      sameSummary(
        { unread: 1, unreadIn: ['c1'], projectBriefs: [{ id: 'b1', conversationId: 'c1', groupId: 'g1', title: 'P', kind: 'brief' }] },
        { unread: 1, unreadIn: ['c1'], projectBriefs: [{ id: 'b1', conversationId: 'c1', groupId: 'g1', title: 'P', kind: 'brief' }] },
      ),
    ).toBe(true);
    expect(
      sameSummary(
        { unread: 1, unreadIn: ['c1'], projectBriefs: [{ id: 'b1', conversationId: 'c1', groupId: 'g1', title: 'P', kind: 'brief' }] },
        { unread: 1, unreadIn: ['c1'], projectBriefs: [{ id: 'b2', conversationId: 'c1', groupId: 'g1', title: 'P', kind: 'briefError' }] },
      ),
    ).toBe(false);
    expect(
      sameSummary(
        { unread: 0, unreadIn: [], briefSynthesizing: [{ version: 'v1', conversationId: 'c1', groupId: 'g1', title: 'P' }] },
        { unread: 0, unreadIn: [], briefSynthesizing: [{ version: 'v2', conversationId: 'c1', groupId: 'g1', title: 'P' }] },
      ),
    ).toBe(false);
  });

  it('shows notifications read before the server answers', () => {
    const projectItem: InboxItem = {
      id: 'p1',
      groupId: 'g1',
      title: 'Launch',
      kind: 'adjustments',
      createdAt: 2,
      read: false,
    };
    const items = [item('n1', 'c1'), item('n2', 'c2'), item('n3', 'c1', true), projectItem];
    expect(markedRead(items, { all: true }).map((i) => i.read)).toEqual([true, true, true, true]);
    expect(markedRead(items, { conversationId: 'c1' }).map((i) => i.read)).toEqual([true, false, true, false]);
    expect(markedRead(items, { groupId: 'g1' }).map((i) => i.read)).toEqual([false, false, true, true]);
    expect(markedRead(items, { ids: ['n2'] }).map((i) => i.read)).toEqual([false, true, true, false]);
    // What was read already is the same object.
    expect(markedRead(items, { all: true })[2]).toBe(items[2]);
    expect(markedRead(items, {}).map((i) => i.read)).toEqual([false, false, true, false]);
  });

  it('handles global Ask-the-Lead notifications across href, read payload, tone, line, markedRead, and summary diffs', () => {
    expect(inboxHref({ kind: 'workspaceAsk' })).toBe('#/ask-lead');
    expect(inboxHref({ kind: 'workspaceAskError' })).toBe('#/ask-lead');
    expect(readPayloadFor({ id: 'w1', kind: 'workspaceAsk' })).toEqual({ workspaceAsk: true });
    expect(readPayloadFor({ id: 'w2', kind: 'workspaceAskError' })).toEqual({ workspaceAsk: true });
    expect(inboxTone('workspaceAsk')).toBe('done');
    expect(inboxTone('workspaceAskError')).toBe('error');
    expect(inboxLine({ kind: 'workspaceAsk', agent: 'Claude Code' }, en.notifications)).toBe('Claude Code answered your quick question');
    expect(inboxLine({ kind: 'workspaceAskError', agent: 'Claude Code' }, zhTW.notifications)).toBe('Claude Code 沒能完成這次快速提問');

    const askDone: InboxItem = { id: 'w1', title: 'Ask the lead member', kind: 'workspaceAsk', agent: 'Claude', createdAt: 1, read: false };
    const askErr: InboxItem = {
      id: 'w2',
      title: 'Ask the lead member',
      kind: 'workspaceAskError',
      agent: 'Claude',
      createdAt: 2,
      read: false,
    };
    const chatItem = item('c1-n', 'c1');
    expect(markedRead([askDone, askErr, chatItem], { workspaceAsk: true }).map((i) => i.read)).toEqual([true, true, false]);

    expect(
      sameSummary(
        { unread: 1, unreadIn: [], workspaceAsks: [{ id: 'w1', kind: 'workspaceAsk', agent: 'Claude', text: 'Done' }] },
        { unread: 1, unreadIn: [], workspaceAsks: [{ id: 'w1', kind: 'workspaceAsk', agent: 'Claude', text: 'Done' }] },
      ),
    ).toBe(true);
    expect(
      sameSummary(
        { unread: 1, unreadIn: [], workspaceAsks: [{ id: 'w1', kind: 'workspaceAsk', agent: 'Claude', text: 'Done' }] },
        { unread: 1, unreadIn: [], workspaceAsks: [{ id: 'w2', kind: 'workspaceAskError', agent: 'Claude', text: 'Err' }] },
      ),
    ).toBe(false);
    expect(
      sameSummary({ unread: 0, unreadIn: [], workspaceAskRunning: false }, { unread: 0, unreadIn: [], workspaceAskRunning: true }),
    ).toBe(false);
  });

  it('orders single-row inbox tabs, picks default tab deterministically, shows footer actions only on notifications, and navigates with keyboard arrows', () => {
    expect(INBOX_TABS).toEqual(['attention', 'notifications', 'suggestions']);
    expect(defaultInboxTab({ notifications: 2, attention: 5, suggestions: 1 })).toBe('attention');
    expect(defaultInboxTab({ notifications: 2, attention: 0, suggestions: 1 })).toBe('notifications');
    expect(defaultInboxTab({ notifications: 0, attention: 0, suggestions: 1 })).toBe('suggestions');
    expect(defaultInboxTab({ notifications: 0, attention: 0, suggestions: 0 })).toBe('attention');

    expect(inboxShowsNotificationActions('attention')).toBe(false);
    expect(inboxShowsNotificationActions('notifications')).toBe(true);
    expect(inboxShowsNotificationActions('suggestions')).toBe(false);

    expect(nextInboxTab('attention', 'ArrowRight')).toBe('notifications');
    expect(nextInboxTab('notifications', 'ArrowRight')).toBe('suggestions');
    expect(nextInboxTab('suggestions', 'ArrowRight')).toBe('attention');
    expect(nextInboxTab('attention', 'ArrowLeft')).toBe('suggestions');
    expect(nextInboxTab('notifications', 'Home')).toBe('attention');
    expect(nextInboxTab('attention', 'End')).toBe('suggestions');
  });

  it('routes inbox to-user and ledger-review attention items to the project pending section with highlight target and localizes every AttentionKind', () => {
    // Even when `conversationId` names the source task, `to-user` and `ledger-review` open the project's For me to handle section.
    expect(attentionHref({ kind: 'to-user', ref: { groupId: 'g/1', taskSeq: 19, conversationId: 'c1' } })).toBe('#/task/g%2F1/pending/19');
    expect(attentionHref({ kind: 'to-user', ref: { groupId: 'g1', conversationId: 'c1' } })).toBe('#/task/g1/pending');
    expect(attentionHref({ kind: 'ledger-review', ref: { groupId: 'g/1', ledgerEntryId: 'pl_abc', conversationId: 'c1' } })).toBe(
      '#/task/g%2F1/pending/ledger/pl_abc',
    );
    expect(attentionHref({ kind: 'ledger-review', ref: { groupId: 'g1', conversationId: 'c1' } })).toBe('#/task/g1/pending');
    expect(attentionHref({ kind: 'adjustments', ref: { groupId: 'g1' } })).toBe('#/task/g1/adjustments');
    expect(attentionHref({ kind: 'brief', ref: { groupId: 'g1', conversationId: 'c1' } })).toBe('#/c/c1/brief');
    expect(attentionHref({ kind: 'answer', ref: { conversationId: 'c2' } })).toBe('#/c/c2');
    expect(attentionHref({ kind: 'memory-review', ref: { noteId: 'n1' } })).toBe('#/settings/lead');

    // Every AttentionKind has non-empty localized labels in both English and Traditional Chinese (never raw key fallback).
    for (const kind of ATTENTION_KINDS) {
      expect(en.longTerm.attentionKindLabels[kind]).toBeTruthy();
      expect(zhTW.longTerm.attentionKindLabels[kind]).toBeTruthy();
      expect(zhTW.longTerm.attentionKindLabels[kind]).not.toBe(kind);
    }
    expect(en.longTerm.attentionKindLabels['to-user']).toBe('Project message');
    expect(zhTW.longTerm.attentionKindLabels['to-user']).toBe('專案訊息');
    expect(en.longTerm.attentionKindLabels['ledger-review']).toBe('Ledger pending');
    expect(zhTW.longTerm.attentionKindLabels['ledger-review']).toBe('帳本待確認');
  });

  it('sums all three inbox tabs for the bell badge, ranks urgency tones, gates suggestion read marks, and formats localized breakdowns', () => {
    // Exact screenshot scenario: 24 Needs attention + 0 unread Notifications + 5 seen Suggestions = 29 (amber attention tone).
    const c1 = inboxCounts({ unread: 0, attentionCount: 24, suggestionsCount: 5 });
    expect(c1).toEqual({ attention: 24, notifications: 0, suggestions: 5, unseenSuggestions: 0, total: 29 });
    expect(inboxBellTone(c1)).toBe('attention');
    expect(badgeText(c1.total)).toBe('29');
    expect(en.inbox.openSummary(c1)).toBe('Notifications (29: 24 needs attention, 5 suggestions)');
    expect(zhTW.inbox.openSummary(c1)).toBe('通知收件匣（29：需要你處理 24、探索建議 5）');

    // All three categories present: attention dominates tone, total is exact sum.
    const c2 = inboxCounts({
      unread: 2,
      attentionCount: 24,
      suggestionsCount: 5,
      suggestions: { unread: 1, newest: 's1', topic: 'Topic' },
    });
    expect(c2).toEqual({ attention: 24, notifications: 2, suggestions: 5, unseenSuggestions: 1, total: 31 });
    expect(inboxBellTone(c2)).toBe('attention');
    expect(en.inbox.openSummary(c2)).toBe('Notifications (31: 24 needs attention, 2 unread, 5 suggestions)');
    expect(zhTW.inbox.openSummary(c2)).toBe('通知收件匣（31：需要你處理 24、未讀通知 2、探索建議 5）');

    // Unread notifications only -> red tone and classic unread label.
    const cUnread = inboxCounts({ unread: 2 });
    expect(inboxBellTone(cUnread)).toBe('unread');
    expect(en.inbox.openSummary(cUnread)).toBe('Notifications (2 unread)');
    expect(zhTW.inbox.openSummary(cUnread)).toBe('通知收件匣（2 則未讀）');

    // Attention only -> amber tone and attention label.
    const cAttn = inboxCounts({ unread: 0, attentionCount: 3 });
    expect(inboxBellTone(cAttn)).toBe('attention');
    expect(en.inbox.openSummary(cAttn)).toBe('Notifications (3 needs attention)');
    expect(zhTW.inbox.openSummary(cAttn)).toBe('通知收件匣（3 項需要你處理）');

    // Unseen suggestions only -> blue info tone; once seen (unseen=0, suggestionsCount=1) -> calm idle tone.
    const cUnseen = inboxCounts({ unread: 0, suggestionsCount: 1, suggestions: { unread: 1, newest: 's1', topic: 'T' } });
    expect(inboxBellTone(cUnseen)).toBe('suggestions');
    expect(en.inbox.openSummary(cUnseen)).toBe('Notifications (1 suggestion)');
    expect(zhTW.inbox.openSummary(cUnseen)).toBe('通知收件匣（1 項探索建議）');

    const cIdle = inboxCounts({ unread: 0, suggestionsCount: 5 });
    expect(inboxBellTone(cIdle)).toBe('idle');
    expect(en.inbox.openSummary(cIdle)).toBe('Notifications (5 suggestions)');
    expect(zhTW.inbox.openSummary(cIdle)).toBe('通知收件匣（5 項探索建議）');

    // Empty -> none tone and plain title.
    const cEmpty = inboxCounts(EMPTY_INBOX);
    expect(cEmpty.total).toBe(0);
    expect(inboxBellTone(cEmpty)).toBe('none');
    expect(en.inbox.openSummary(cEmpty)).toBe('Notifications');
    expect(zhTW.inbox.openSummary(cEmpty)).toBe('通知收件匣');

    // Negative / NaN / fallback clamping.
    expect(inboxCounts({ unread: -2, attentionCount: Number.NaN, suggestionsCount: -1 })).toEqual({
      attention: 0,
      notifications: 0,
      suggestions: 0,
      unseenSuggestions: 0,
      total: 0,
    });
    expect(inboxCounts({ unread: 1, suggestions: { unread: 3, newest: 's', topic: 't' } })).toEqual({
      attention: 0,
      notifications: 1,
      suggestions: 3,
      unseenSuggestions: 3,
      total: 4,
    });

    // sameSummary detects attentionCount and suggestionsCount changes.
    expect(sameSummary({ unread: 0, unreadIn: [] }, { unread: 0, unreadIn: [], attentionCount: 1 })).toBe(false);
    expect(sameSummary({ unread: 0, unreadIn: [] }, { unread: 0, unreadIn: [], suggestionsCount: 1 })).toBe(false);
    expect(sameSummary({ unread: 0, unreadIn: [], attentionCount: 0 }, { unread: 0, unreadIn: [] })).toBe(true);

    // Mobile menu dot tone: deciding or attention -> warn, unread -> unread, unseen suggestions -> info, seen-only -> none.
    expect(mobileMenuDotTone(1, { attention: 0, notifications: 0, unseenSuggestions: 0 })).toBe('warn');
    expect(mobileMenuDotTone(0, { attention: 2, notifications: 3, unseenSuggestions: 1 })).toBe('warn');
    expect(mobileMenuDotTone(0, { attention: 0, notifications: 2, unseenSuggestions: 1 })).toBe('unread');
    expect(mobileMenuDotTone(0, { attention: 0, notifications: 0, unseenSuggestions: 1 })).toBe('info');
    expect(mobileMenuDotTone(0, { attention: 0, notifications: 0, unseenSuggestions: 0 })).toBe('none');

    // Suggestions are marked seen ONLY once tabReady is true AND activeTab is 'suggestions' AND unseen > 0.
    expect(shouldMarkSuggestionsRead(false, 'suggestions', 2)).toBe(false);
    expect(shouldMarkSuggestionsRead(true, 'attention', 2)).toBe(false);
    expect(shouldMarkSuggestionsRead(true, 'notifications', 2)).toBe(false);
    expect(shouldMarkSuggestionsRead(true, 'suggestions', 0)).toBe(false);
    expect(shouldMarkSuggestionsRead(true, 'suggestions', 2)).toBe(true);

    // defaultInboxTab prefers active Suggestions over read-only Notifications history, and read history over empty.
    expect(defaultInboxTab({ attention: 0, notifications: 0, suggestions: 1, readNotifications: 4 })).toBe('suggestions');
    expect(defaultInboxTab({ attention: 0, notifications: 0, suggestions: 0, readNotifications: 4 })).toBe('notifications');
    expect(defaultInboxTab({ attention: 0, notifications: 0, suggestions: 0, readNotifications: 0 })).toBe('attention');

    // Combined bell total caps at 99+.
    const large = inboxCounts({ unread: 40, attentionCount: 55, suggestionsCount: 10 });
    expect(large.total).toBe(105);
    expect(badgeText(large.total)).toBe('99+');

    // Mobile menu button aria-label accurately reflects each category without mislabeling attention/suggestions as unread notifications.
    expect(en.app.openSidebarInbox(inboxCounts({ unread: 0 }))).toBe('Open menu');
    expect(en.app.openSidebarInbox(inboxCounts({ unread: 1 }))).toBe('Open menu (1 unread notification)');
    expect(en.app.openSidebarInbox(inboxCounts({ unread: 3 }))).toBe('Open menu (3 unread notifications)');
    expect(en.app.openSidebarInbox(inboxCounts({ unread: 0, attentionCount: 24 }))).toBe('Open menu (24 needs attention)');
    expect(
      en.app.openSidebarInbox(inboxCounts({ unread: 0, suggestionsCount: 1, suggestions: { unread: 1, newest: 's', topic: 't' } })),
    ).toBe('Open menu (1 suggestion)');
    expect(en.app.openSidebarInbox(inboxCounts({ unread: 0, attentionCount: 24, suggestionsCount: 5 }))).toBe(
      'Open menu (29: 24 needs attention, 5 suggestions)',
    );
    expect(zhTW.app.openSidebarInbox(inboxCounts({ unread: 0 }))).toBe('開啟選單');
    expect(zhTW.app.openSidebarInbox(inboxCounts({ unread: 2 }))).toBe('開啟選單（2 則未讀通知）');
    expect(zhTW.app.openSidebarInbox(inboxCounts({ unread: 0, attentionCount: 24 }))).toBe('開啟選單（24 項需要你處理）');
    expect(zhTW.app.openSidebarInbox(inboxCounts({ unread: 0, attentionCount: 24, suggestionsCount: 5 }))).toBe(
      '開啟選單（29：需要你處理 24、探索建議 5）',
    );
  });
});

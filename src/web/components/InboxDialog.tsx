import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AttentionDigest, AttentionItem } from '../../shared/attention';
import type { GlobalOutboxItem, InboxItem, InboxSummary, ProactiveFeedbackType, ProactiveItem, Suggestion } from '../../shared/types';
import { api } from '../api';
import { OPEN_ADJUSTMENTS, OPEN_BRIEF, OPEN_LEAD_ASK, OPEN_PENDING_LEDGER, OPEN_PENDING_MESSAGE } from '../alerts';
import { useT } from '../i18n';
import {
  INBOX_TABS,
  attentionHref,
  defaultInboxTab,
  inboxHref,
  inboxLine,
  inboxShowsNotificationActions,
  inboxTone,
  markedRead,
  nextInboxTab,
  readPayloadFor,
  shouldMarkSuggestionsRead,
  type InboxTab,
} from '../inbox';
import { hashFor, revealAnchor } from '../route';
import { scrollInContainer } from '../scroll';
import { LEAD_ROWS } from '../settingsSearch';
import { EXPERIENCE_CHANGED } from '../experience';
import { relativeTime } from '../util';
import { useDialog } from './useDialog';
import { SUGGESTIONS_CHANGED, unseenIds } from '../suggestions';
import { DialogClose } from './DialogShell';
import { Loading } from './Loading';
import { ProactiveCard } from './ProactiveCard';
import { SuggestionCard } from './SuggestionCard';

interface Props {
  /** The latest summary the page has: the list loads again when it changes. */
  summary: InboxSummary;
  onClose: () => void;
  /** Notifications were read or cleared: the page asks for the summary again. */
  onChanged: () => void;
  /** One was opened: on a phone the sidebar's drawer closes too (also for the chat already shown). */
  onOpened: () => void;
}

/**
 * The notification inbox (the bell beside the sidebar's collapse button): organizes Needs attention,
 * Notifications, and Suggestions to explore into a single-row horizontally scrollable tablist.
 * Rendered on the page's body, as the sidebar is moved on a phone (a transform), which would carry
 * a fixed dialog with it.
 */
export function InboxDialog({ summary, onClose, onChanged, onOpened }: Props) {
  const t = useT();
  const m = t.inbox;
  const tabsId = useId();
  const dialog = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const tabButtonRefs = useRef<Partial<Record<InboxTab, HTMLButtonElement | null>>>({});
  const userPickedTab = useRef(false);
  const initialTabApplied = useRef(false);
  const [tabReady, setTabReady] = useState(false);
  const [activeTab, setActiveTab] = useState<InboxTab>('attention');
  const [items, setItems] = useState<InboxItem[]>();
  const [attention, setAttention] = useState<AttentionDigest>();
  const [outbox, setOutbox] = useState<GlobalOutboxItem[]>();
  const [outboxPendingCount, setOutboxPendingCount] = useState<number>();
  const [selectedOutbox, setSelectedOutbox] = useState<Set<string>>(() => new Set());
  const [suggestions, setSuggestions] = useState<{ list: Suggestion[]; chats: Record<string, string> }>();
  const [proactiveItems, setProactiveItems] = useState<ProactiveItem[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useDialog(dialog, onClose);

  // Loaded as it opens, and again when the summary changes (a notification, attention item, suggestion,
  // or proactive item came, or some were read or cleared in another browser).
  const changes = `${summary.unread}:${summary.attentionCount ?? 0}:${summary.suggestionsCount ?? 0}:${summary.newest ?? ''}:${summary.unreadIn.join(',')}:${summary.unreadProjects?.join(',') ?? ''}:${summary.suggestions?.newest ?? ''}:${summary.proactive?.newest ?? ''}:${summary.projectAdjustments?.map((a) => a.id).join(',') ?? ''}:${summary.projectBriefs?.map((b) => b.id).join(',') ?? ''}:${summary.workspaceAsks?.map((w) => w.id).join(',') ?? ''}`;
  useEffect(() => {
    let live = true;
    api
      .notifications()
      .then((list) => {
        if (!live) return;
        setItems(list);
        setError(undefined);
      })
      .catch((e: unknown) => live && setError(m.failed((e as Error).message)));
    api
      .attention()
      .then((d) => live && setAttention(d))
      .catch(
        () => live && setAttention({ version: 1, generatedAt: Date.now(), scope: { kind: 'all' }, items: [], counts: {}, truncated: 0 }),
      );
    api
      .globalOutbox({ status: 'pending' })
      .then((res) => {
        if (!live) return;
        setOutbox(res.items);
        setOutboxPendingCount(res.pendingCount);
        setSelectedOutbox((prev) => {
          const valid = new Set(res.items.map((x) => x.id));
          return new Set([...prev].filter((id) => valid.has(id)));
        });
      })
      .catch(() => {
        if (!live) return;
        setOutbox([]);
        setOutboxPendingCount(0);
      });
    loadSuggestions(() => live);
    loadProactive(() => live);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes, m]);

  // Pick the default initial tab once after all initial datasets arrive, so Clear all or background polls never yank the active tab.
  // Prefer tabs with active badge counts (Needs attention -> unread Notifications -> Suggestions), falling back to read Notifications history before empty.
  useEffect(() => {
    if (initialTabApplied.current || userPickedTab.current) return;
    if (items === undefined || attention === undefined || outbox === undefined || suggestions === undefined || proactiveItems === undefined)
      return;
    initialTabApplied.current = true;
    const unreadNotifs = items.filter((i) => !i.read).length;
    const nonOutbox = attention.items.filter((ai) => ai.kind !== 'outbox');
    setActiveTab(
      defaultInboxTab({
        notifications: unreadNotifs,
        readNotifications: items.length - unreadNotifs,
        attention: nonOutbox.length + attention.truncated + outbox.length,
        suggestions: suggestions.list.length + proactiveItems.length,
      }),
    );
    setTabReady(true);
  }, [items, attention, outbox, suggestions, proactiveItems]);

  // Mark unseen suggestions and waiting proactive items as seen only once the user is actually viewing the Suggestions tab.
  useEffect(() => {
    if (!suggestions) return;
    const unseen = unseenIds(suggestions.list);
    if (!shouldMarkSuggestionsRead(tabReady, activeTab, unseen.length)) return;
    setSuggestions((cur) => (cur ? { ...cur, list: cur.list.map((s) => (s.read ? s : { ...s, read: true })) } : cur));
    void api.readSuggestions(unseen).then(onChanged, () => undefined);
  }, [tabReady, activeTab, suggestions, onChanged]);

  useEffect(() => {
    if (!proactiveItems) return;
    const unseenProactive = proactiveItems.filter((x) => x.state === 'waiting' && !x.readAt).length;
    if (!shouldMarkSuggestionsRead(tabReady, activeTab, unseenProactive)) return;
    const now = Date.now();
    setProactiveItems((cur) => cur?.map((x) => (x.state === 'waiting' && !x.readAt ? { ...x, readAt: now } : x)));
    void api.readProactiveItems().then(onChanged, () => undefined);
  }, [tabReady, activeTab, proactiveItems, onChanged]);

  function loadProactive(live: () => boolean = () => true) {
    api
      .proactiveItems()
      .then((list) => {
        if (!live()) return;
        setProactiveItems(list);
      })
      .catch(() => live() && setProactiveItems([]));
  }

  const delegateProactive = async (id: string) => {
    setBusy(true);
    try {
      const { conversationId } = await api.delegateProactiveItem(id);
      onClose();
      onOpened();
      location.hash = hashFor({ page: 'chat', id: conversationId });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const feedbackProactive = async (id: string, event: ProactiveFeedbackType, dwellMs?: number) => {
    setBusy(true);
    try {
      await api.feedbackProactiveItem(id, event, dwellMs);
      loadProactive();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  /** The suggestions waiting for the user (marked seen only when the Suggestions tab is viewed). */
  function loadSuggestions(live: () => boolean = () => true) {
    api
      .inboxSuggestions()
      .then((v) => {
        if (!live()) return;
        setSuggestions({ list: v.suggestions, chats: v.chats });
      })
      .catch(() => live() && setSuggestions({ list: [], chats: {} }));
  }

  const explore = async (id: string) => {
    setBusy(true);
    try {
      const { conversationId } = await api.exploreSuggestion(id);
      window.dispatchEvent(new Event(SUGGESTIONS_CHANGED));
      onClose();
      onOpened();
      location.hash = hashFor({ page: 'chat', id: conversationId });
    } catch (e) {
      setError(t.suggestions.failed((e as Error).message));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const decline = async (id: string, reason: string) => {
    setBusy(true);
    try {
      await api.declineSuggestion(id, reason || undefined);
      window.dispatchEvent(new Event(SUGGESTIONS_CHANGED));
      loadSuggestions();
    } catch (e) {
      setError(t.suggestions.failed((e as Error).message));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const unread = items?.filter((i) => !i.read).length ?? 0;

  const markAll = async () => {
    if (!items) return;
    const prev = items;
    setBusy(true);
    setItems(markedRead(items, { all: true }));
    try {
      await api.readNotifications({ all: true });
    } catch (e) {
      setItems(prev);
      setError(m.actionFailed((e as Error).message));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const clear = async () => {
    if (!confirm(m.confirmClear)) return;
    initialTabApplied.current = true;
    setBusy(true);
    try {
      await api.clearNotifications();
      setItems([]);
    } catch (e) {
      setError(m.actionFailed((e as Error).message));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  // The link opens the chat, project, or Ask Lead side panel; what arrived there is seen then.
  const open = (item: InboxItem, e: MouseEvent<HTMLAnchorElement>) => {
    void api
      .readNotifications(readPayloadFor(item))
      .catch(() => undefined)
      .finally(onChanged);
    const opensElsewhere = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
    if ((item.kind === 'workspaceAsk' || item.kind === 'workspaceAskError') && !opensElsewhere) {
      e.preventDefault();
      window.dispatchEvent(new Event(OPEN_LEAD_ASK));
    } else if (item.groupId && location.hash === inboxHref(item)) {
      window.dispatchEvent(new CustomEvent(OPEN_ADJUSTMENTS, { detail: item.groupId }));
    } else if ((item.kind === 'brief' || item.kind === 'briefError') && item.conversationId && location.hash === inboxHref(item)) {
      window.dispatchEvent(new CustomEvent(OPEN_BRIEF, { detail: item.conversationId }));
    }
    onClose();
    onOpened();
  };

  const openAttention = (ai: AttentionItem, e: MouseEvent<HTMLAnchorElement>) => {
    const href = attentionHref(ai);
    const opensElsewhere = e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;
    if (!opensElsewhere && location.hash === href) {
      if (ai.kind === 'to-user' && ai.ref.groupId && ai.ref.taskSeq !== undefined) {
        window.dispatchEvent(new CustomEvent(OPEN_PENDING_MESSAGE, { detail: { groupId: ai.ref.groupId, seq: ai.ref.taskSeq } }));
      } else if (ai.kind === 'ledger-review' && ai.ref.groupId && ai.ref.ledgerEntryId) {
        window.dispatchEvent(new CustomEvent(OPEN_PENDING_LEDGER, { detail: { groupId: ai.ref.groupId, entryId: ai.ref.ledgerEntryId } }));
      } else if (ai.kind === 'adjustments' && ai.ref.groupId) {
        window.dispatchEvent(new CustomEvent(OPEN_ADJUSTMENTS, { detail: ai.ref.groupId }));
      } else if (ai.kind === 'brief' && ai.ref.conversationId) {
        window.dispatchEvent(new CustomEvent(OPEN_BRIEF, { detail: ai.ref.conversationId }));
      }
    }
    if (!opensElsewhere && ai.kind === 'skill-review') {
      revealAnchor(LEAD_ROWS.experience);
    }
    onClose();
    onOpened();
  };

  const selectTab = (tab: InboxTab, focus = false) => {
    userPickedTab.current = true;
    initialTabApplied.current = true;
    setTabReady(true);
    setActiveTab(tab);
    const btn = tabButtonRefs.current[tab];
    if (btn) {
      if (focus) btn.focus();
      scrollInContainer(btn, { inline: 'nearest', container: tabsRef.current });
    }
  };

  const onTabKeyDown = (tab: InboxTab, e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
    e.preventDefault();
    selectTab(nextInboxTab(tab, e.key), true);
  };

  const reloadOutbox = async () => {
    try {
      const res = await api.globalOutbox({ status: 'pending' });
      setOutbox(res.items);
      setOutboxPendingCount(res.pendingCount);
      const valid = new Set(res.items.map((x) => x.id));
      setSelectedOutbox((prev) => new Set([...prev].filter((id) => valid.has(id))));
    } catch {
      /* ignore */
    }
  };

  const answerOneOutbox = async (item: GlobalOutboxItem, action: 'send' | 'discard') => {
    setBusy(true);
    setError(undefined);
    try {
      const res = await api.batchAnswerOutbox(action, [{ convId: item.convId, itemId: item.id }]);
      const failed = res.results.find((r) => !r.ok);
      if (failed?.error) setError(failed.error);
      await reloadOutbox();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const answerBatchOutbox = async (action: 'send' | 'discard') => {
    if (!outbox || !selectedOutbox.size) return;
    const chosen = outbox.filter((item) => selectedOutbox.has(item.id));
    if (!chosen.length) return;
    setBusy(true);
    setError(undefined);
    try {
      let firstError: string | undefined;
      for (let i = 0; i < chosen.length; i += 30) {
        const chunk = chosen.slice(i, i + 30);
        const res = await api.batchAnswerOutbox(
          action,
          chunk.map((item) => ({ convId: item.convId, itemId: item.id })),
        );
        const failed = res.results.find((r) => !r.ok);
        if (!firstError && failed?.error) firstError = failed.error;
      }
      if (firstError) setError(firstError);
      setSelectedOutbox(new Set());
      await reloadOutbox();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const nonOutboxAttention = attention ? attention.items.filter((ai) => ai.kind !== 'outbox') : [];
  const nonOutboxAttentionTotal = attention
    ? Object.entries(attention.counts).reduce((sum, [kind, n]) => (kind === 'outbox' ? sum : sum + (n ?? 0)), 0)
    : 0;
  const effectiveOutboxCount = outboxPendingCount ?? outbox?.length ?? 0;
  const attentionTotal =
    attention !== undefined && outbox !== undefined
      ? Math.max(nonOutboxAttention.length, nonOutboxAttentionTotal) + effectiveOutboxCount
      : (summary.attentionCount ?? 0);
  const notificationsUnread = items ? unread : summary.unread;
  const proactiveTotal = proactiveItems ? proactiveItems.length : (summary.proactive?.unread ?? 0);
  const proactiveUnseen = proactiveItems
    ? proactiveItems.filter((x) => x.state === 'waiting' && !x.readAt).length
    : (summary.proactive?.unread ?? 0);
  const suggestionsTotal = (suggestions ? suggestions.list.length : (summary.suggestionsCount ?? 0)) + proactiveTotal;
  const suggestionsUnseen = (suggestions ? unseenIds(suggestions.list).length : (summary.suggestions?.unread ?? 0)) + proactiveUnseen;
  const tabMeta: Record<InboxTab, { label: string; count: number; tone?: 'attention' | 'unread' | 'suggestions' }> = {
    attention: { label: m.tabAttention, count: attentionTotal, ...(attentionTotal > 0 ? { tone: 'attention' } : {}) },
    notifications: { label: m.tabNotifications, count: notificationsUnread, ...(notificationsUnread > 0 ? { tone: 'unread' } : {}) },
    suggestions: { label: m.tabSuggestions, count: suggestionsTotal, ...(suggestionsUnseen > 0 ? { tone: 'suggestions' } : {}) },
  };
  const initialLoading = !error && !tabReady;

  return createPortal(
    <div className="modal-scrim" onClick={onClose}>
      <div
        ref={dialog}
        className="modal inbox-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="inbox-title"
        aria-describedby="inbox-hint"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2 id="inbox-title">
            {m.title}
            {unread > 0 && <span className="inbox-count">{m.unread(unread)}</span>}
          </h2>
          <DialogClose onClick={onClose} />
        </header>
        <p id="inbox-hint" className="muted small">
          {m.hint}
        </p>
        {error && (
          <p className="error-line" role="alert">
            {error}
          </p>
        )}
        <div
          ref={tabsRef}
          className="inbox-tabs"
          role="tablist"
          aria-label={m.tabsLabel}
          onWheel={(e) => {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
          }}
        >
          {INBOX_TABS.map((tab) => {
            const selected = activeTab === tab;
            const { label, count, tone } = tabMeta[tab];
            return (
              <button
                key={tab}
                ref={(el) => {
                  tabButtonRefs.current[tab] = el;
                }}
                type="button"
                role="tab"
                id={`${tabsId}-tab-${tab}`}
                aria-selected={selected}
                aria-controls={`${tabsId}-panel-${tab}`}
                tabIndex={selected ? 0 : -1}
                className="inbox-tab"
                onClick={() => selectTab(tab)}
                onKeyDown={(e) => onTabKeyDown(tab, e)}
              >
                <span>{label}</span>
                {count > 0 && <span className={`inbox-tab-count${tone ? ` tone-${tone}` : ''}`}>{count}</span>}
              </button>
            );
          })}
        </div>
        <div className="inbox-body" role="tabpanel" id={`${tabsId}-panel-${activeTab}`} aria-labelledby={`${tabsId}-tab-${activeTab}`}>
          {initialLoading ? (
            <Loading label={m.loading} />
          ) : (
            <>
              {activeTab === 'attention' && (
                <section className="inbox-attention">
                  {attention === undefined || outbox === undefined ? (
                    <Loading label={m.loading} />
                  ) : nonOutboxAttention.length === 0 && outbox.length === 0 ? (
                    <p className="inbox-empty muted">{m.attentionEmpty}</p>
                  ) : (
                    <>
                      {outbox.length > 0 && (
                        <div className="inbox-outbox-block">
                          <div className="inbox-outbox-head">
                            <strong>{t.workspaceOps.outbox.title(outbox.length)}</strong>
                            <div className="button-row">
                              <label className="check-row small">
                                <input
                                  type="checkbox"
                                  checked={selectedOutbox.size === outbox.length && outbox.length > 0}
                                  onChange={(e) => setSelectedOutbox(e.target.checked ? new Set(outbox.map((x) => x.id)) : new Set())}
                                  disabled={busy}
                                />
                                <span>{t.workspaceOps.outbox.selectAll}</span>
                              </label>
                              {selectedOutbox.size > 0 && (
                                <>
                                  <button
                                    type="button"
                                    className="primary small-button"
                                    disabled={busy}
                                    onClick={() => void answerBatchOutbox('send')}
                                  >
                                    {t.workspaceOps.outbox.batchApprove(selectedOutbox.size)}
                                  </button>
                                  <button
                                    type="button"
                                    className="ghost small-button"
                                    disabled={busy}
                                    onClick={() => void answerBatchOutbox('discard')}
                                  >
                                    {t.workspaceOps.outbox.batchDiscard(selectedOutbox.size)}
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                          <ul className="attention-list">
                            {outbox.map((item) => {
                              const checked = selectedOutbox.has(item.id);
                              return (
                                <li key={item.id} className="attention-item inbox-outbox-item">
                                  <div className="inbox-outbox-row">
                                    <input
                                      type="checkbox"
                                      aria-label={item.title}
                                      checked={checked}
                                      disabled={busy}
                                      onChange={(e) =>
                                        setSelectedOutbox((prev) => {
                                          const next = new Set(prev);
                                          if (e.target.checked) next.add(item.id);
                                          else next.delete(item.id);
                                          return next;
                                        })
                                      }
                                    />
                                    <div className="attention-main">
                                      <span className="attention-kind-pill small">{item.tool}</span>
                                      <a
                                        className="attention-title"
                                        href={hashFor({ page: 'chat', id: item.convId })}
                                        onClick={() => {
                                          onClose();
                                          onOpened();
                                        }}
                                      >
                                        {item.title}
                                      </a>
                                      <span className="muted small attention-detail">
                                        {item.conversationTitle} · {item.agentName} · {relativeTime(item.createdAt, t)}
                                      </span>
                                      {item.preview.fields.length > 0 && (
                                        <div className="inbox-outbox-fields small muted">
                                          {item.preview.fields.slice(0, 3).map((f, idx) => (
                                            <span key={idx}>
                                              <strong>{f.label}:</strong> {f.value}
                                            </span>
                                          ))}
                                        </div>
                                      )}
                                    </div>
                                  </div>
                                  <div className="button-row">
                                    <button
                                      type="button"
                                      className="primary small-button"
                                      disabled={busy}
                                      onClick={() => void answerOneOutbox(item, 'send')}
                                    >
                                      {t.workspaceOps.outbox.approve}
                                    </button>
                                    <button
                                      type="button"
                                      className="ghost small-button"
                                      disabled={busy}
                                      onClick={() => void answerOneOutbox(item, 'discard')}
                                    >
                                      {t.workspaceOps.outbox.discard}
                                    </button>
                                  </div>
                                </li>
                              );
                            })}
                          </ul>
                        </div>
                      )}
                      {nonOutboxAttention.length > 0 && (
                        <>
                          <ul className="attention-list">
                            {nonOutboxAttention.map((ai: AttentionItem) => (
                              <li key={ai.key} className={`attention-item attention-${ai.kind}`}>
                                <div className="attention-main">
                                  <span className="attention-kind-pill small">{t.longTerm.attentionKindLabels[ai.kind] ?? ai.kind}</span>
                                  <a className="attention-title" href={attentionHref(ai)} onClick={(e) => openAttention(ai, e)}>
                                    {ai.title}
                                  </a>
                                  {ai.detail && <span className="muted small attention-detail">{ai.detail}</span>}
                                </div>
                                {ai.kind === 'expired-approval' && ai.ref.conversationId && ai.ref.approvalId && (
                                  <div className="button-row">
                                    <button
                                      type="button"
                                      className="primary small-button"
                                      disabled={busy}
                                      onClick={async () => {
                                        setBusy(true);
                                        try {
                                          await api.rerunExpiredApproval(ai.ref.conversationId!, ai.ref.approvalId!);
                                          setAttention(await api.attention());
                                          onChanged();
                                        } catch (e) {
                                          setError((e as Error).message);
                                        } finally {
                                          setBusy(false);
                                        }
                                      }}
                                    >
                                      {t.longTerm.attentionRerun}
                                    </button>
                                    <button
                                      type="button"
                                      className="ghost small-button"
                                      disabled={busy}
                                      onClick={async () => {
                                        setBusy(true);
                                        try {
                                          await api.dismissExpiredApproval(ai.ref.conversationId!, ai.ref.approvalId!);
                                          setAttention(await api.attention());
                                          onChanged();
                                        } catch (e) {
                                          setError((e as Error).message);
                                        } finally {
                                          setBusy(false);
                                        }
                                      }}
                                    >
                                      {t.longTerm.attentionDismiss}
                                    </button>
                                  </div>
                                )}
                                {ai.kind === 'skill-review' && ai.ref.distilledSkillId && (
                                  <div className="button-row">
                                    <button
                                      type="button"
                                      className="primary small-button"
                                      disabled={busy}
                                      onClick={async () => {
                                        setBusy(true);
                                        setError(undefined);
                                        try {
                                          await api.approveExperienceSkill(ai.ref.distilledSkillId!);
                                          window.dispatchEvent(new Event(EXPERIENCE_CHANGED));
                                          setAttention(await api.attention());
                                          onChanged();
                                        } catch (e) {
                                          setError((e as Error).message);
                                        } finally {
                                          setBusy(false);
                                        }
                                      }}
                                    >
                                      {ai.ref.proposalKind === 'retire'
                                        ? t.experience.inboxApproveRetire
                                        : ai.ref.proposalKind === 'refine'
                                          ? t.experience.inboxApproveRefine
                                          : t.experience.inboxApprove}
                                    </button>
                                    <button
                                      type="button"
                                      className="ghost small-button"
                                      disabled={busy}
                                      onClick={async () => {
                                        setBusy(true);
                                        setError(undefined);
                                        try {
                                          await api.declineExperienceSkill(ai.ref.distilledSkillId!);
                                          window.dispatchEvent(new Event(EXPERIENCE_CHANGED));
                                          setAttention(await api.attention());
                                          onChanged();
                                        } catch (e) {
                                          setError((e as Error).message);
                                        } finally {
                                          setBusy(false);
                                        }
                                      }}
                                    >
                                      {t.experience.inboxDecline}
                                    </button>
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                          {attention.truncated > 0 && (
                            <p className="muted small attention-truncated">
                              {m.attentionTruncated(nonOutboxAttention.length, nonOutboxAttention.length + attention.truncated)}
                            </p>
                          )}
                        </>
                      )}
                    </>
                  )}
                </section>
              )}
              {activeTab === 'suggestions' && (
                <section className="inbox-suggestions">
                  {suggestions === undefined || proactiveItems === undefined ? (
                    <Loading label={m.loading} />
                  ) : suggestions.list.length === 0 && proactiveItems.length === 0 ? (
                    <p className="inbox-empty muted">{m.suggestionsEmpty}</p>
                  ) : (
                    <>
                      {proactiveItems.length > 0 && (
                        <section className="inbox-proactive" aria-labelledby="inbox-proactive-title">
                          <h3 id="inbox-proactive-title">{t.labs.proactive.inboxTitle}</h3>
                          {proactiveItems.map((item) => (
                            <ProactiveCard
                              key={item.id}
                              item={item}
                              busy={busy}
                              onDelegate={(id) => void delegateProactive(id)}
                              onFeedback={(id, event, dwellMs) => void feedbackProactive(id, event, dwellMs)}
                              onOpened={() => {
                                onClose();
                                onOpened();
                              }}
                            />
                          ))}
                        </section>
                      )}
                      {suggestions.list.map((s) => (
                        <SuggestionCard
                          key={s.id}
                          s={s}
                          chats={suggestions.chats}
                          place="inbox"
                          busy={busy}
                          onExplore={(id) => void explore(id)}
                          onDecline={(id, reason) => void decline(id, reason)}
                          onOpened={() => {
                            onClose();
                            onOpened();
                          }}
                        />
                      ))}
                    </>
                  )}
                </section>
              )}
              {activeTab === 'notifications' &&
                (items === undefined ? (
                  !error && <Loading label={m.loading} />
                ) : items.length === 0 ? (
                  <p className="inbox-empty muted">{m.empty}</p>
                ) : (
                  <ul className="inbox-list">
                    {items.map((i) => (
                      <li key={i.id}>
                        <a className={`inbox-item ${i.read ? '' : 'unread'}`} href={inboxHref(i)} onClick={(e) => open(i, e)}>
                          <span className={`inbox-tone ${inboxTone(i.kind)}`} aria-hidden />
                          <span className="inbox-main">
                            <span className="inbox-top">
                              <span className="inbox-title">
                                {i.title || (i.kind === 'workspaceAsk' || i.kind === 'workspaceAskError' ? t.sidebar.askLeadTitle : '')}
                              </span>
                              <time
                                className="inbox-time"
                                dateTime={new Date(i.createdAt).toISOString()}
                                title={new Date(i.createdAt).toLocaleString()}
                              >
                                {relativeTime(i.createdAt, t)}
                              </time>
                            </span>
                            <span className="inbox-line">
                              {!i.read && <span className="visually-hidden">{m.unreadMark}: </span>}
                              {inboxLine(i, t.notifications)}
                            </span>
                            {i.text && <span className="inbox-text">{i.text}</span>}
                          </span>
                        </a>
                      </li>
                    ))}
                  </ul>
                ))}
            </>
          )}
        </div>
        {!initialLoading && inboxShowsNotificationActions(activeTab) && (
          <footer className="inbox-foot">
            <button type="button" className="ghost small-button" disabled={busy || !items?.length} onClick={() => void clear()}>
              {m.clear}
            </button>
            <button type="button" className="primary small-button" disabled={busy || unread === 0} onClick={() => void markAll()}>
              {m.markAllRead}
            </button>
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}

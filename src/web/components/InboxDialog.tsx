import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AttentionDigest, AttentionItem } from '../../shared/attention';
import type { InboxItem, InboxSummary, Suggestion } from '../../shared/types';
import { api } from '../api';
import { OPEN_ADJUSTMENTS, OPEN_BRIEF, OPEN_LEAD_ASK } from '../alerts';
import { useT } from '../i18n';
import { inboxHref, inboxLine, inboxTone, markedRead, readPayloadFor } from '../inbox';
import { hashFor } from '../route';
import { relativeTime } from '../util';
import { useDialog } from './useDialog';
import { SUGGESTIONS_CHANGED, unseenIds } from '../suggestions';
import { DialogClose } from './DialogShell';
import { Loading } from './Loading';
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
 * The notification inbox (the bell beside the sidebar's collapse button): what the team told the user,
 * the newest first, kept by the server for every signed-in browser (src/server/inbox.ts). Each one
 * opens its chat, which marks that chat's notifications read; the footer marks them all read, or
 * clears them. Above them, the suggestions to explore that wait for the user's answer (the lead member's), each with
 * Explore and Not interested, marked seen once shown. Rendered on the page's body, as the sidebar is moved on
 * a phone (a transform), which would carry a fixed dialog with it.
 */
export function InboxDialog({ summary, onClose, onChanged, onOpened }: Props) {
  const t = useT();
  const m = t.inbox;
  const dialog = useRef<HTMLDivElement>(null);
  const [items, setItems] = useState<InboxItem[]>();
  const [attention, setAttention] = useState<AttentionDigest>();
  const [suggestions, setSuggestions] = useState<{ list: Suggestion[]; chats: Record<string, string> }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useDialog(dialog, onClose);

  // Loaded as it opens, and again when the summary changes (a notification or a suggestion came, or some
  // were read or cleared in another browser).
  const changes = `${summary.unread}:${summary.newest ?? ''}:${summary.unreadIn.join(',')}:${summary.unreadProjects?.join(',') ?? ''}:${summary.suggestions?.newest ?? ''}:${summary.projectAdjustments?.map((a) => a.id).join(',') ?? ''}:${summary.projectBriefs?.map((b) => b.id).join(',') ?? ''}:${summary.workspaceAsks?.map((w) => w.id).join(',') ?? ''}`;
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
      .catch(() => undefined);
    loadSuggestions(() => live);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes, m]);

  /** The suggestions waiting for the user: those not seen yet are marked seen, as they are shown now. */
  function loadSuggestions(live: () => boolean = () => true) {
    api
      .inboxSuggestions()
      .then((v) => {
        if (!live()) return;
        setSuggestions({ list: v.suggestions, chats: v.chats });
        const unseen = unseenIds(v.suggestions);
        if (unseen.length) void api.readSuggestions(unseen).then(onChanged, () => undefined);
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
    setBusy(true);
    setItems(markedRead(items, { all: true }));
    try {
      await api.readNotifications({ all: true });
    } catch (e) {
      setError(m.actionFailed((e as Error).message));
    } finally {
      setBusy(false);
      onChanged();
    }
  };

  const clear = async () => {
    if (!confirm(m.confirmClear)) return;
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
        <div className="inbox-body">
          {attention && attention.items.length > 0 && (
            <section className="inbox-attention" aria-labelledby="inbox-attention-title">
              <h3 id="inbox-attention-title">
                {t.longTerm.attentionTitle} ({attention.items.length})
              </h3>
              <ul className="attention-list">
                {attention.items.slice(0, 12).map((ai: AttentionItem) => (
                  <li key={ai.key} className={`attention-item attention-${ai.kind}`}>
                    <div className="attention-main">
                      <span className="attention-kind-pill small">{t.longTerm.attentionKindLabels[ai.kind] ?? ai.kind}</span>
                      <a
                        className="attention-title"
                        href={
                          ai.ref.conversationId
                            ? hashFor({ page: 'chat', id: ai.ref.conversationId })
                            : ai.ref.groupId
                              ? hashFor({ page: 'task', id: ai.ref.groupId })
                              : '#/settings/lead'
                        }
                        onClick={() => {
                          onClose();
                          onOpened();
                        }}
                      >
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
                  </li>
                ))}
              </ul>
            </section>
          )}
          {suggestions && suggestions.list.length > 0 && (
            <section className="inbox-suggestions" aria-labelledby="inbox-suggestions-title">
              <h3 id="inbox-suggestions-title">{t.suggestions.inboxTitle}</h3>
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
            </section>
          )}
          {items === undefined ? (
            !error && <Loading label={m.loading} />
          ) : items.length === 0 ? (
            !suggestions?.list.length && <p className="inbox-empty muted">{m.empty}</p>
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
          )}
        </div>
        <footer className="inbox-foot">
          <button type="button" className="ghost small-button" disabled={busy || !items?.length} onClick={() => void clear()}>
            {m.clear}
          </button>
          <button type="button" className="primary small-button" disabled={busy || unread === 0} onClick={() => void markAll()}>
            {m.markAllRead}
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}

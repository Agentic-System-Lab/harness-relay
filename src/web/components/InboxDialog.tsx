import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { InboxItem, InboxSummary, ProactiveFeedbackType, ProactiveItem, Suggestion } from '../../shared/types';
import { api } from '../api';
import { OPEN_ADJUSTMENTS, OPEN_BRIEF } from '../alerts';
import { useT } from '../i18n';
import { inboxHref, inboxLine, inboxTone, markedRead, readPayloadFor } from '../inbox';
import { hashFor } from '../route';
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
  const [suggestions, setSuggestions] = useState<{ list: Suggestion[]; chats: Record<string, string> }>();
  const [proactiveItems, setProactiveItems] = useState<ProactiveItem[]>([]);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useDialog(dialog, onClose);

  // Loaded as it opens, and again when the summary changes (a notification, suggestion, or proactive item came, or
  // some were read or cleared in another browser).
  const changes = `${summary.unread}:${summary.newest ?? ''}:${summary.unreadIn.join(',')}:${summary.unreadProjects?.join(',') ?? ''}:${summary.suggestions?.newest ?? ''}:${summary.proactive?.newest ?? ''}:${summary.projectAdjustments?.map((a) => a.id).join(',') ?? ''}:${summary.projectBriefs?.map((b) => b.id).join(',') ?? ''}`;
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
    loadSuggestions(() => live);
    loadProactive(() => live);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changes, m]);

  function loadProactive(live: () => boolean = () => true) {
    api
      .proactiveItems()
      .then((list) => {
        if (!live()) return;
        setProactiveItems(list);
        if (list.some((x) => x.state === 'waiting' && !x.readAt)) {
          void api.readProactiveItems().then(onChanged, () => undefined);
        }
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

  // The link opens the chat or project; what arrived there is seen then.
  const open = (item: InboxItem) => {
    void api
      .readNotifications(readPayloadFor(item))
      .catch(() => undefined)
      .finally(onChanged);
    if (item.groupId && location.hash === inboxHref(item)) {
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
          {proactiveItems.length > 0 && (
            <section className="inbox-suggestions inbox-proactive" aria-labelledby="inbox-proactive-title">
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
            !suggestions?.list.length && proactiveItems.length === 0 && <p className="inbox-empty muted">{m.empty}</p>
          ) : (
            <ul className="inbox-list">
              {items.map((i) => (
                <li key={i.id}>
                  <a className={`inbox-item ${i.read ? '' : 'unread'}`} href={inboxHref(i)} onClick={() => open(i)}>
                    <span className={`inbox-tone ${inboxTone(i.kind)}`} aria-hidden />
                    <span className="inbox-main">
                      <span className="inbox-top">
                        <span className="inbox-title">{i.title}</span>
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

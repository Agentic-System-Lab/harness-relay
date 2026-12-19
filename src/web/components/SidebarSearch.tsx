import { useEffect, useId, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { searchTerms } from '../../shared/search';
import type { ConversationGroup, ConversationSummary, SearchResult } from '../../shared/types';
import { api } from '../api';
import type { Route } from '../App';
import { useT } from '../i18n';
import { searchThreadSections } from '../sidebar';
import { relativeTime, statusLabel } from '../util';
import { DialogShell } from './DialogShell';
import { Highlight } from './Highlight';
import { BranchIcon, MeetingIcon, SearchIcon } from './icons';
import { MemberDots } from './MemberDots';
import { StatusDot } from './SidebarGroups';

/** Whether a key press is part of an IME composition (Safari reports keyCode 229 instead of isComposing). */
const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** Whether a click should let the browser handle navigation (open in a new tab / window) and leave the dialog open. */
const opensElsewhere = (e: MouseEvent<HTMLAnchorElement>) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0;

/**
 * The search modal dialog (design §8.4, §10.1): before a query is typed, it lists the threads that are in
 * progress, need your reply, or have new replies not yet opened, each in its own section so you can jump
 * straight to them; typing searches all conversations' titles and messages.
 */
export function SearchDialog({
  route,
  conversations,
  groups,
  seen,
  onClose,
  onOpened,
}: {
  route: Route;
  conversations: ConversationSummary[];
  groups: ConversationGroup[];
  seen: Record<string, number>;
  onClose: () => void;
  /** A conversation was opened: on a phone the sidebar's drawer closes too (also for the chat already shown). */
  onOpened: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  /** Restores focus to Search on dismiss, but skips it when navigating to a chosen chat (avoids focusing the closed mobile drawer). */
  const restoreFocus = useRef(true);
  const sectionBaseId = useId();
  const searching = query.trim() !== '';
  const sections = searching ? [] : searchThreadSections(conversations, seen);
  const groupName = (id?: string) => groups.find((g) => g.id === id)?.name ?? t.sidebar.otherGroup;

  const links = () => Array.from(list.current?.querySelectorAll<HTMLAnchorElement>('.conv-link') ?? []);

  const handleSelect = (e: MouseEvent<HTMLAnchorElement>) => {
    if (opensElsewhere(e)) return;
    restoreFocus.current = false;
    onOpened();
    onClose();
  };

  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (composing(e)) return;
    if (e.key === 'ArrowDown') {
      const first = links()[0];
      if (!first) return;
      e.preventDefault();
      first.focus();
    } else if (e.key === 'Enter' && searching && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) {
      // Only open the first hit once the results match the current query (never stale hits while debouncing/loading).
      const first = list.current?.querySelector<HTMLAnchorElement>('.search-results:not([data-stale]) .search-hit .conv-link');
      if (!first) return;
      e.preventDefault();
      first.click();
    }
  };

  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = links();
    const at = items.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    const go = (target: HTMLElement | undefined) => {
      e.preventDefault();
      target?.focus();
    };
    if (e.key === 'ArrowDown') go(items[at + 1] ?? items[at]);
    else if (e.key === 'ArrowUp') go(at ? items[at - 1] : (input.current ?? undefined));
    else if (e.key === 'Home') go(items[0]);
    else if (e.key === 'End') go(items[items.length - 1]);
  };

  return (
    <DialogShell title={t.sidebar.searchTitle} onClose={onClose} wide portal restoreFocus={restoreFocus} className="search-dialog">
      <div className="search-dialog-field" role="search">
        <SearchIcon size={16} />
        <input
          ref={input}
          data-autofocus
          type="search"
          value={query}
          placeholder={t.sidebar.searchPlaceholder}
          aria-label={t.sidebar.searchPlaceholder}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onInputKey}
        />
        {query && (
          <button
            type="button"
            className="icon-button search-dialog-clear"
            onClick={() => {
              setQuery('');
              input.current?.focus();
            }}
            aria-label={t.sidebar.clearSearch}
            title={t.sidebar.clearSearch}
          >
            ×
          </button>
        )}
      </div>

      <div ref={list} className="search-dialog-list" onKeyDown={onListKey}>
        {searching ? (
          <SearchResults query={query} route={route} groups={groups} onSelect={handleSelect} />
        ) : sections.length > 0 ? (
          <div className="search-quick-sections">
            {sections.map((section) => {
              const headingId = `${sectionBaseId}-${section.key}`;
              return (
                <section key={section.key} className="search-thread-section" aria-labelledby={headingId} data-section={section.key}>
                  <header className="search-section-head">
                    <h3 id={headingId}>{t.sidebar.searchSections[section.key]}</h3>
                    <span className="search-section-count">{section.items.length}</span>
                  </header>
                  <div className="search-section-list">
                    {section.items.map(({ conv, status }) => {
                      const active = route.page === 'chat' && route.id === conv.id;
                      return (
                        <div key={conv.id} className={`conv-item search-thread-item ${active ? 'active' : ''}`}>
                          <a
                            href={`#/c/${conv.id}`}
                            className="conv-link"
                            aria-current={active ? 'page' : undefined}
                            onClick={handleSelect}
                          >
                            <span className="conv-title">
                              <StatusDot status={status} />
                              {conv.hasMeeting && (
                                <span className="conv-meeting-icon" title={t.meeting.panelTitle} aria-hidden="true">
                                  <MeetingIcon size={13} />
                                </span>
                              )}
                              <span className="conv-title-text">{conv.title}</span>
                            </span>
                            <span className="conv-meta">
                              <MemberDots agents={conv.agents} className="conv-dots" />
                              <span className={`conv-status ${status}`}>{statusLabel(status, conv, t.sidebar)}</span>
                              <span className="search-group">{groupName(conv.groupId)}</span>
                              <span>{relativeTime(conv.updatedAt, t)}</span>
                            </span>
                          </a>
                        </div>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          <p className="search-dialog-empty muted">{t.sidebar.searchQuickEmpty}</p>
        )}
      </div>
    </DialogShell>
  );
}

/** Conversations that match the search query. */
export function SearchResults({
  query,
  route,
  groups,
  onSelect,
}: {
  query: string;
  route: Route;
  groups: ConversationGroup[];
  onSelect?: (e: MouseEvent<HTMLAnchorElement>) => void;
}) {
  const t = useT();
  const [results, setResults] = useState<SearchResult[] | null>(null);
  const [error, setError] = useState('');
  /** The search the results are for. */
  const [shown, setShown] = useState('');
  const latest = useRef(0);

  useEffect(() => {
    const q = query.trim();
    const id = ++latest.current;
    // Wait until typing pauses; only the latest search's answer is shown.
    const timer = setTimeout(() => {
      api
        .search(q)
        .then((list) => {
          if (id !== latest.current) return;
          setResults(list);
          setShown(q);
          setError('');
        })
        .catch((e: Error) => {
          if (id === latest.current) setError(e.message);
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [query]);

  const terms = searchTerms(shown);
  const groupName = (id?: string) => groups.find((g) => g.id === id)?.name ?? t.sidebar.otherGroup;

  const stale = shown !== query.trim();

  if (error) return <p className="muted small search-dialog-status">{t.sidebar.searchFailed(error)}</p>;
  if (!results) return <p className="muted small search-dialog-status">{t.sidebar.searching}</p>;
  return (
    <div className="search-results" aria-live="polite" data-stale={stale ? '' : undefined}>
      <p className="search-summary">
        {results.length ? t.sidebar.searchCount(results.length) : t.sidebar.noResults(shown)}
        {stale && <span className="muted"> · {t.sidebar.searching}</span>}
      </p>
      {results.map((r) => {
        const active = route.page === 'chat' && route.id === r.id;
        return (
          <div key={r.id} className={`conv-item search-hit ${active ? 'active' : ''}`}>
            <a href={`#/c/${r.id}`} className="conv-link" aria-current={active ? 'page' : undefined} onClick={onSelect}>
              <span className="conv-title">
                <span className="conv-title-text">
                  <Highlight text={r.title} terms={terms} />
                </span>
              </span>
              {r.snippet && (
                <span className="search-snippet">
                  <Highlight text={r.snippet} terms={terms} />
                </span>
              )}
              <span className="conv-meta">
                <span className="search-group">{groupName(r.groupId)}</span>
                {r.branchFrom !== undefined && (
                  <span className="search-branch" title={`${t.message.continuedFrom} ${r.branchFrom}`}>
                    <BranchIcon size={11} />
                    <span className="conv-title-text">{r.branchFrom || t.sidebar.deletedChat}</span>
                  </span>
                )}
                {r.matches > 0 && <span>{t.sidebar.matches(r.matches)}</span>}
                <span>{relativeTime(r.updatedAt, t)}</span>
              </span>
            </a>
          </div>
        );
      })}
    </div>
  );
}

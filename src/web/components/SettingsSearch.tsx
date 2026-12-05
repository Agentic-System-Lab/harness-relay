import { useId, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { snippetAround } from '../../shared/search';
import { useT } from '../i18n';
import { entryHref, settingsTerms, type SettingsEntry } from '../settingsSearch';
import { Highlight } from './Highlight';
import { ChevronIcon, SearchIcon } from './icons';

/** The element id of the results, which the field controls. */
const RESULTS_ID = 'settings-search-results';

/** Whether a key press is part of an IME composition (Safari reports keyCode 229 instead of isComposing). */
const composing = (e: KeyboardEvent) => e.nativeEvent.isComposing || e.keyCode === 229;

/** The result links shown, in order. */
const resultLinks = () => Array.from(document.querySelectorAll<HTMLAnchorElement>(`#${RESULTS_ID} .settings-result`));

/**
 * Settings' search field, above the categories (design 9.2): typing shows the settings that match in place of
 * the category; Enter opens the first, ↓ moves to the results, Escape clears it.
 */
export function SettingsSearchField({
  query,
  found,
  onQuery,
  onOpenFirst,
  inputRef,
}: {
  query: string;
  /** How many settings match, while searching. */
  found: number;
  onQuery: (query: string) => void;
  /** Enter: opens the first result, if any. */
  onOpenFirst: () => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const s = useT().settings.search;
  const searching = query.trim() !== '';
  return (
    <div className="settings-search" role="search" aria-label={s.label}>
      <SearchIcon size={16} />
      <input
        ref={inputRef}
        type="search"
        value={query}
        placeholder={s.placeholder}
        aria-label={s.label}
        aria-controls={searching ? RESULTS_ID : undefined}
        enterKeyHint="search"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (composing(e)) return;
          if (e.key === 'Escape' && query) {
            e.preventDefault();
            onQuery('');
          } else if (e.key === 'Enter' && searching) {
            e.preventDefault();
            onOpenFirst();
          } else if (e.key === 'ArrowDown' && searching) {
            const links = resultLinks();
            if (!links.length) return;
            e.preventDefault();
            links[0]!.focus();
          }
        }}
      />
      {query && (
        <button
          type="button"
          className="icon-button"
          aria-label={s.clear}
          title={s.clear}
          onClick={() => {
            onQuery('');
            inputRef.current?.focus();
          }}
        >
          ×
        </button>
      )}
      {/* Always on the page, so that a screen reader reads each count as it changes, the first included. */}
      <p role="status" className="visually-hidden">
        {searching ? (found ? s.count(found) : s.none(query.trim())) : ''}
      </p>
    </div>
  );
}

/**
 * The settings that match, best first, in place of the category shown: each its name, its sentence and where it
 * is, a link to it (design 8.6's list rows). ↑ and ↓ move between them, Escape goes back to the field.
 */
export function SettingsSearchResults({
  query,
  hits,
  onChoose,
  inputRef,
}: {
  query: string;
  hits: SettingsEntry[];
  /** A result clicked or chosen: goes there (a click with a modifier key opens its link as the browser does). */
  onChoose: (entry: SettingsEntry, event?: MouseEvent) => void;
  inputRef: RefObject<HTMLInputElement | null>;
}) {
  const s = useT().settings.search;
  const headingId = useId();
  const terms = settingsTerms(query);

  const move = (e: KeyboardEvent<HTMLUListElement>) => {
    const links = resultLinks();
    const at = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (at < 0) return;
    const go = (target: HTMLElement | undefined) => {
      e.preventDefault();
      target?.focus();
    };
    if (e.key === 'ArrowDown') go(links[at + 1] ?? links[at]);
    else if (e.key === 'ArrowUp') go(at ? links[at - 1] : (inputRef.current ?? undefined));
    else if (e.key === 'Home') go(links[0]);
    else if (e.key === 'End') go(links[links.length - 1]);
    else if (e.key === 'Escape') go(inputRef.current ?? undefined);
  };

  return (
    <section className="settings-category settings-search-results" id={RESULTS_ID} aria-labelledby={headingId}>
      <header className="settings-category-head">
        <h2 id={headingId}>{s.results}</h2>
        <p className="settings-search-count">{hits.length ? s.count(hits.length) : s.none(query.trim())}</p>
      </header>
      {hits.length > 0 && (
        <ul className="settings-result-list" aria-labelledby={headingId} onKeyDown={move}>
          {hits.map((entry) => (
            <li key={entry.id}>
              <a href={entryHref(entry)} className="settings-result" onClick={(e) => onChoose(entry, e)}>
                <span className="settings-result-text">
                  <span className="settings-result-title">
                    <Highlight text={entry.title} terms={terms} />
                  </span>
                  <span className="settings-result-description">
                    <Highlight text={snippetAround(entry.description, terms, 140)} terms={terms} />
                  </span>
                  <span className="settings-result-where">{entry.where.join(' › ')}</span>
                </span>
                <ChevronIcon size={15} />
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

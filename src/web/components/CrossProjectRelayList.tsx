import { useMemo, useState } from 'react';
import { CROSS_PROJECT_INTENTS, type CrossProjectRelay } from '../../shared/types';
import { useI18n } from '../i18n';
import {
  countRelaysByIntent,
  filterAndSortRelays,
  type CrossProjectRelayIntentFilter,
  type CrossProjectRelaySort,
  type CrossProjectRelayStatusFilter,
} from '../projectsMap';
import { relativeTime } from '../util';
import { SearchIcon } from './icons';
import { LogoSpinner } from './Logo';

interface Props {
  relays: readonly CrossProjectRelay[];
  busy: boolean;
  /** Current project ID when rendered inside a Project Board; undefined on the global map. */
  currentGroupId?: string;
  /** When true, renders project names in each relay header as clickable links to their project boards. */
  linkEndpoints?: boolean;
  onApprove: (relay: CrossProjectRelay) => void;
  onRetry: (relay: CrossProjectRelay) => void;
  onDismiss: (relay: CrossProjectRelay) => void;
  onFollowUp?: (relay: CrossProjectRelay) => void;
}

/**
 * Reusable, bounded-height scrollable Cross-Project Relay timeline with keyword search,
 * intent filter pills, status filter, and sort selector. Shared by `CrossProjectPanel`
 * (project board) and `ProjectsMapView` (global cross-project map).
 */
export function CrossProjectRelayList({
  relays,
  busy,
  currentGroupId,
  linkEndpoints = false,
  onApprove,
  onRetry,
  onDismiss,
  onFollowUp,
}: Props) {
  const { t } = useI18n();
  const c = t.taskGroup.crossProject;
  const rc = c.relayControls;
  const [query, setQuery] = useState('');
  const [intent, setIntent] = useState<CrossProjectRelayIntentFilter>('all');
  const [status, setStatus] = useState<CrossProjectRelayStatusFilter>('all');
  const [sort, setSort] = useState<CrossProjectRelaySort>('newest');

  const intentCounts = useMemo(() => countRelaysByIntent(relays), [relays]);
  const filtered = useMemo(() => filterAndSortRelays(relays, { query, intent, status, sort }), [relays, query, intent, status, sort]);
  const hasActiveFilter = Boolean(query.trim()) || intent !== 'all' || status !== 'all' || sort !== 'newest';

  const resetFilters = () => {
    setQuery('');
    setIntent('all');
    setStatus('all');
    setSort('newest');
  };

  if (relays.length === 0) {
    return (
      <p className="muted small" style={{ margin: 0 }}>
        {c.relayEmpty}
      </p>
    );
  }

  return (
    <div className="xp-relays-panel">
      <div className="xp-relays-controls">
        <div className="xp-relays-controls-top">
          <div className="xp-relays-search-wrap">
            <SearchIcon size={14} />
            <input
              type="search"
              className="xp-relays-search"
              value={query}
              placeholder={rc.searchPlaceholder}
              aria-label={rc.searchPlaceholder}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && query) {
                  e.preventDefault();
                  setQuery('');
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="xp-relays-search-clear"
                aria-label={rc.searchClear}
                title={rc.searchClear}
                onClick={() => setQuery('')}
              >
                ×
              </button>
            )}
          </div>
          <div className="xp-relays-selects">
            <select
              className="xp-relays-select"
              aria-label={rc.statusLabel}
              value={status}
              onChange={(e) => setStatus(e.target.value as CrossProjectRelayStatusFilter)}
            >
              <option value="all">{rc.statuses.all}</option>
              <option value="actionable">{rc.statuses.actionable}</option>
              <option value="completed">{rc.statuses.completed}</option>
              <option value="dismissed">{rc.statuses.dismissed}</option>
            </select>
            <select
              className="xp-relays-select"
              aria-label={rc.sortLabel}
              value={sort}
              onChange={(e) => setSort(e.target.value as CrossProjectRelaySort)}
            >
              <option value="newest">{rc.sorts.newest}</option>
              <option value="oldest">{rc.sorts.oldest}</option>
              <option value="actionable-first">{rc.sorts['actionable-first']}</option>
            </select>
          </div>
        </div>

        <div className="xp-relays-controls-bottom">
          <div className="xp-relays-pills" role="group" aria-label={c.relayIntentLabel}>
            {(['all', ...CROSS_PROJECT_INTENTS] as const).map((item) => {
              const label = item === 'all' ? rc.allIntents : c.intentShort[item];
              const count = intentCounts[item];
              return (
                <button
                  key={item}
                  type="button"
                  className={`xp-relays-pill${intent === item ? ' on' : ''}`}
                  aria-pressed={intent === item}
                  onClick={() => setIntent(item)}
                >
                  <span>{label}</span>
                  <span className="xp-relays-pill-count">{count}</span>
                </button>
              );
            })}
          </div>
          <div className="xp-relays-meta">
            <span className="muted small" aria-live="polite">
              {rc.showing(filtered.length, relays.length)}
            </span>
            {hasActiveFilter && (
              <button type="button" className="ghost small-button" onClick={resetFilters}>
                {rc.reset}
              </button>
            )}
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="xp-relays-empty-filtered">
          <p className="muted small" style={{ margin: 0 }}>
            {rc.noMatches}
          </p>
          <button type="button" className="ghost small-button" onClick={resetFilters}>
            {rc.reset}
          </button>
        </div>
      ) : (
        <div className="xp-relays-scroll">
          <ul className="xp-relays-list">
            {filtered.map((r) => {
              const statusClass =
                r.status === 'answered' || r.status === 'delivered'
                  ? 'xp-badge-ok'
                  : r.status === 'failed'
                    ? 'xp-badge-danger'
                    : r.status === 'pending_send' || r.status === 'handed_back' || r.status === 'proposed'
                      ? 'xp-badge-warn'
                      : '';
              return (
                <li key={r.id} className={`xp-relay-item xp-relay-item-${r.status}`}>
                  <div className="xp-relay-head">
                    <span className="xp-relay-route">
                      {linkEndpoints ? (
                        <>
                          <a href={`#/task/${encodeURIComponent(r.fromGroupId)}`}>{r.fromGroupName}</a> →{' '}
                          <a href={`#/task/${encodeURIComponent(r.toGroupId)}`}>{r.toGroupName}</a>
                        </>
                      ) : (
                        <>
                          {r.fromGroupName} → {r.toGroupName}
                        </>
                      )}
                      {r.sourceThreadTitle ? ` · ${r.sourceThreadTitle}` : ''}
                    </span>
                    <div className="xp-badges">
                      <span className="xp-badge">{c.intentShort[r.intent]}</span>
                      <span className="xp-badge">{c.origins[r.origin]}</span>
                      <span className={`xp-badge ${statusClass}`}>
                        {r.status === 'answering' && <LogoSpinner size={12} />}
                        {c.statuses[r.status]}
                      </span>
                      <span className="muted small">{relativeTime(r.updatedAt, t)}</span>
                    </div>
                  </div>

                  <p className="xp-relay-body">{r.text}</p>

                  {r.hidden ? (
                    <p className="muted small" style={{ margin: 0 }}>
                      {c.redactedNote(r.hidden)}
                    </p>
                  ) : null}

                  {r.handBackReason && (
                    <p className="muted small" style={{ margin: 0 }}>
                      {c.handBackReasons[r.handBackReason]}
                    </p>
                  )}

                  {r.error && (
                    <p className="group-error small" role="alert" style={{ margin: 0 }}>
                      {r.error}
                    </p>
                  )}

                  {r.replyText && (
                    <div className="xp-relay-reply">
                      <span className="muted small">{c.leadReplyLabel(r.toGroupName)}</span>
                      <p className="xp-relay-reply-text">{r.replyText}</p>
                    </div>
                  )}

                  {(() => {
                    const showApprove = r.status === 'pending_send' || r.status === 'handed_back';
                    const showRetry = r.status === 'failed';
                    const showProposed = r.status === 'proposed';
                    const showFollowUp = Boolean(
                      onFollowUp && currentGroupId && r.status === 'answered' && r.fromGroupId === currentGroupId,
                    );
                    const showDismiss = r.status === 'pending_send' || r.status === 'handed_back' || r.status === 'failed';
                    if (!showApprove && !showRetry && !showProposed && !showFollowUp && !showDismiss) return null;
                    return (
                      <div className="xp-relay-actions">
                        {showApprove && (
                          <button type="button" className="primary small-button" disabled={busy} onClick={() => onApprove(r)}>
                            {c.approveAndSend}
                          </button>
                        )}
                        {showRetry && (
                          <button type="button" className="primary small-button" disabled={busy} onClick={() => onRetry(r)}>
                            {c.retry}
                          </button>
                        )}
                        {showProposed && (
                          <a className="ghost small-button" href={`#/task/${encodeURIComponent(r.toGroupId)}/adjustments`}>
                            {c.viewTargetAdjustments}
                          </a>
                        )}
                        {showFollowUp && (
                          <button type="button" className="ghost small-button" disabled={busy} onClick={() => onFollowUp!(r)}>
                            {c.relayFollowUp}
                          </button>
                        )}
                        {showDismiss && (
                          <button type="button" className="ghost small-button" disabled={busy} onClick={() => onDismiss(r)}>
                            {c.dismiss}
                          </button>
                        )}
                      </div>
                    );
                  })()}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

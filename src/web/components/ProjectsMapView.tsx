import { useCallback, useEffect, useMemo, useState } from 'react';
import { CROSS_PROJECT_LIMITS, PROJECT_LINK_RELATIONS, type ProjectLinkRelation, type ProjectsMapPayload } from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { filterProjectsMapNodes, projectsMapLayers, type ProjectsMapFilter } from '../projectsMap';
import { relativeTime } from '../util';
import { ArrowUpRightIcon, PlusIcon, TrashIcon } from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import '../crossProject.css';

interface Props {
  onChanged?: () => void | Promise<void>;
}

export function ProjectsMapView({ onChanged }: Props) {
  const { t } = useI18n();
  const c = t.taskGroup.crossProject;
  const m = c.map;
  const [data, setData] = useState<ProjectsMapPayload | undefined>();
  const [filter, setFilter] = useState<ProjectsMapFilter>('all');
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const [addingLink, setAddingLink] = useState(false);
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [relation, setRelation] = useState<ProjectLinkRelation>('depends-on');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const next = await api.projectsMap();
      setData(next);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
  }, [load]);

  const projectsById = useMemo(() => new Map((data?.projects ?? []).map((p) => [p.id, p])), [data?.projects]);
  const visibleProjects = useMemo(() => (data ? filterProjectsMapNodes(data.projects, data.links, filter) : []), [data, filter]);
  const layers = useMemo(() => projectsMapLayers(visibleProjects, data?.links ?? []), [visibleProjects, data?.links]);

  const visibleLinks = useMemo(() => {
    if (!data) return [];
    if (!selectedId) return data.links;
    return data.links.filter((l) => l.fromGroupId === selectedId || l.toGroupId === selectedId);
  }, [data, selectedId]);

  const visibleRelays = useMemo(() => {
    if (!data) return [];
    const base = selectedId ? data.relays.filter((r) => r.fromGroupId === selectedId || r.toGroupId === selectedId) : data.relays;
    return [...base].reverse();
  }, [data, selectedId]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await load();
      await onChanged?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!data) {
    return (
      <main className="xp-map-page">
        <Loading />
      </main>
    );
  }

  return (
    <main className="xp-map-page">
      <div className="xp-map-inner">
        <header className="xp-map-header">
          <div>
            <h1>{m.title}</h1>
            <p className="muted small" style={{ margin: 0 }}>
              {m.subtitle}
            </p>
          </div>
          <div className="xp-section-actions">
            <div className="segmented" role="group" aria-label={m.title}>
              <button type="button" className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
                {m.filterAll}
              </button>
              <button type="button" className={filter === 'linked' ? 'on' : ''} onClick={() => setFilter('linked')}>
                {m.filterLinked}
              </button>
            </div>
            {data.projects.length >= 2 && (
              <button type="button" className="primary small-button" aria-expanded={addingLink} onClick={() => setAddingLink((v) => !v)}>
                {!addingLink && <PlusIcon size={14} />} {addingLink ? c.hideLinkForm : m.linkProjects}
              </button>
            )}
          </div>
        </header>

        {error && (
          <p className="group-error" role="alert">
            {error}
          </p>
        )}

        {addingLink && data.projects.length >= 2 && (
          <form
            className="xp-link-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (!fromId || !toId) return;
              void run(async () => {
                await api.createProjectLink(fromId, {
                  targetGroupId: toId,
                  relation,
                  ...(note.trim() ? { note: note.trim() } : {}),
                });
                setFromId('');
                setToId('');
                setNote('');
                setAddingLink(false);
              });
            }}
          >
            <div className="xp-form-row">
              <label className="xp-field">
                <span>{m.fromProject}</span>
                <select value={fromId} onChange={(e) => setFromId(e.target.value)} disabled={busy} required>
                  <option value="">{c.targetPlaceholder}</option>
                  {data.projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="xp-field">
                <span>{c.relationLabel}</span>
                <select value={relation} onChange={(e) => setRelation(e.target.value as ProjectLinkRelation)} disabled={busy}>
                  {PROJECT_LINK_RELATIONS.map((rel) => (
                    <option key={rel} value={rel}>
                      {c.relations[rel]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="xp-field">
                <span>{m.toProject}</span>
                <select value={toId} onChange={(e) => setToId(e.target.value)} disabled={busy} required>
                  <option value="">{c.targetPlaceholder}</option>
                  {data.projects
                    .filter((p) => p.id !== fromId)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
            <label className="xp-field">
              <span>{c.noteLabel}</span>
              <input
                type="text"
                value={note}
                maxLength={CROSS_PROJECT_LIMITS.noteChars}
                placeholder={c.notePlaceholder}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <div className="xp-relay-actions">
              <button type="submit" className="primary small-button" disabled={busy || !fromId || !toId || fromId === toId}>
                {c.createLink}
              </button>
            </div>
          </form>
        )}

        {data.projects.length === 0 ? (
          <p className="muted">{m.emptyProjects}</p>
        ) : (
          <section className="xp-map-canvas-wrap" aria-label={m.title}>
            <div className="xp-map-layers">
              {layers.map((layer, idx) => (
                <div key={idx} className="xp-map-layer">
                  {layer.map((p) => {
                    const isSelected = selectedId === p.id;
                    const pendingRelays = p.pendingRelaysIn + p.pendingRelaysOut;
                    return (
                      <div
                        key={p.id}
                        role="button"
                        tabIndex={0}
                        className={`xp-map-node${isSelected ? ' selected' : ''}`}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedId((cur) => (cur === p.id ? undefined : p.id))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedId((cur) => (cur === p.id ? undefined : p.id));
                          }
                        }}
                      >
                        <div className="xp-map-node-head">
                          <span className="xp-map-node-title">{p.name}</span>
                          {p.progress && p.progress.total > 0 && (
                            <span className="xp-badge">
                              {p.progress.done}/{p.progress.total}
                            </span>
                          )}
                        </div>
                        {p.goal && <p className="xp-map-node-goal">{p.goal}</p>}
                        <div className="xp-badges">
                          <span className="xp-badge">{m.tasksCount(p.taskCount)}</span>
                          {p.sharedLedgerCount > 0 && (
                            <span className="xp-badge xp-badge-shared">{m.sharedCount(p.sharedLedgerCount)}</span>
                          )}
                          {p.pendingAdjustments > 0 && (
                            <span className="xp-badge xp-badge-warn">{m.pendingAdjustments(p.pendingAdjustments)}</span>
                          )}
                          {pendingRelays > 0 && <span className="xp-badge xp-badge-warn">{m.pendingRelays(pendingRelays)}</span>}
                        </div>
                        <div className="xp-link-footer">
                          <a
                            className="xp-link-title small"
                            href={`#/task/${encodeURIComponent(p.id)}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <span>{m.openBoard}</span>
                            <ArrowUpRightIcon size={13} />
                          </a>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
        )}

        <section className="xp-section" aria-label={m.linksList}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>{m.linksList}</h2>
          {visibleLinks.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>
              {m.noLinks}
            </p>
          ) : (
            <ul className="xp-map-links-list">
              {visibleLinks.map((l) => {
                const from = projectsById.get(l.fromGroupId);
                const to = projectsById.get(l.toGroupId);
                return (
                  <li key={l.id} className="xp-map-link-row">
                    <div className="xp-map-link-endpoints">
                      <a href={`#/task/${encodeURIComponent(l.fromGroupId)}`}>{from?.name ?? l.fromGroupId}</a>
                      <span
                        className={`xp-badge ${l.relation === 'depends-on' ? 'xp-badge-depends' : l.relation === 'peer' ? 'xp-badge-peer' : ''}`}
                      >
                        {c.relations[l.relation]}
                      </span>
                      <a href={`#/task/${encodeURIComponent(l.toGroupId)}`}>{to?.name ?? l.toGroupId}</a>
                      {l.note && <span className="muted small">· {l.note}</span>}
                    </div>
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={busy}
                      onClick={() => {
                        if (!confirm(c.unlinkConfirm(to?.name ?? l.toGroupId))) return;
                        void run(() => api.deleteProjectLink(l.fromGroupId, l.id));
                      }}
                    >
                      <TrashIcon size={13} /> {c.unlink}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="xp-section" aria-label={m.recentRelays}>
          <h2 style={{ margin: 0, fontSize: '1.05rem' }}>{m.recentRelays}</h2>
          {visibleRelays.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>
              {c.relayEmpty}
            </p>
          ) : (
            <ul className="xp-relays-list">
              {visibleRelays.map((r) => {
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
                        <a href={`#/task/${encodeURIComponent(r.fromGroupId)}`}>{r.fromGroupName}</a> →{' '}
                        <a href={`#/task/${encodeURIComponent(r.toGroupId)}`}>{r.toGroupName}</a>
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
                    {r.handBackReason && (
                      <p className="muted small" style={{ margin: 0 }}>
                        {c.handBackReasons[r.handBackReason]}
                      </p>
                    )}
                    {r.replyText && (
                      <div className="xp-relay-reply">
                        <span className="muted small">{c.leadReplyLabel(r.toGroupName)}</span>
                        <p className="xp-relay-reply-text">{r.replyText}</p>
                      </div>
                    )}
                    <div className="xp-relay-actions">
                      {(r.status === 'pending_send' || r.status === 'handed_back') && (
                        <button
                          type="button"
                          className="primary small-button"
                          disabled={busy}
                          onClick={() => void run(() => api.approveProjectRelay(r.fromGroupId, r.id))}
                        >
                          {c.approveAndSend}
                        </button>
                      )}
                      {r.status === 'failed' && (
                        <button
                          type="button"
                          className="primary small-button"
                          disabled={busy}
                          onClick={() => void run(() => api.retryProjectRelay(r.fromGroupId, r.id))}
                        >
                          {c.retry}
                        </button>
                      )}
                      {r.status === 'proposed' && (
                        <a className="ghost small-button" href={`#/task/${encodeURIComponent(r.toGroupId)}/adjustments`}>
                          {c.viewTargetAdjustments}
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}

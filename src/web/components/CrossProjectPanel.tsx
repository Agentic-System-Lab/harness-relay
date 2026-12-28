import { useEffect, useMemo, useState } from 'react';
import {
  CROSS_PROJECT_INTENTS,
  CROSS_PROJECT_LIMITS,
  PROJECT_LINK_RELATIONS,
  type ConversationGroup,
  type CrossProjectIntent,
  type CrossProjectRelay,
  type LinkedProjectSummary,
  type ProjectLinkRelation,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { relativeTime } from '../util';
import { ArrowUpRightIcon, PlusIcon, TrashIcon } from './icons';
import { LogoSpinner } from './Logo';
import '../crossProject.css';

interface Props {
  groupId: string;
  groups: readonly ConversationGroup[];
  linkedProjects: readonly LinkedProjectSummary[];
  relays: readonly CrossProjectRelay[];
  onReload: () => Promise<void>;
}

function directionText(
  item: LinkedProjectSummary,
  labels: { dependsOut: string; dependsIn: string; peer: string; refOut: string; refIn: string },
): string {
  if (item.link.relation === 'peer') return labels.peer;
  if (item.link.relation === 'depends-on') return item.direction === 'outgoing' ? labels.dependsOut : labels.dependsIn;
  return item.direction === 'outgoing' ? labels.refOut : labels.refIn;
}

export function CrossProjectPanel({ groupId, groups, linkedProjects, relays, onReload }: Props) {
  const { t } = useI18n();
  const c = t.taskGroup.crossProject;
  const [addingLink, setAddingLink] = useState(false);
  const [targetProjectId, setTargetProjectId] = useState('');
  const [relation, setRelation] = useState<ProjectLinkRelation>('depends-on');
  const [note, setNote] = useState('');
  const [relayTargetId, setRelayTargetId] = useState('');
  const [relayIntent, setRelayIntent] = useState<CrossProjectIntent>('question');
  const [relayText, setRelayText] = useState('');
  const [relayThreadId, setRelayThreadId] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const linkedIds = useMemo(() => new Set(linkedProjects.map((lp) => lp.projectId)), [linkedProjects]);
  const linkableProjects = useMemo(
    () => groups.filter((g) => Boolean(g.task) && g.id !== groupId && !linkedIds.has(g.id)),
    [groups, groupId, linkedIds],
  );

  useEffect(() => {
    if (!relayTargetId && linkedProjects[0]) {
      setRelayTargetId(linkedProjects[0].projectId);
    } else if (relayTargetId && !linkedIds.has(relayTargetId)) {
      setRelayTargetId(linkedProjects[0]?.projectId ?? '');
    }
  }, [linkedProjects, linkedIds, relayTargetId]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      await onReload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateLink = async () => {
    if (!targetProjectId) return;
    await run(async () => {
      await api.createProjectLink(groupId, {
        targetGroupId: targetProjectId,
        relation,
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      setTargetProjectId('');
      setNote('');
      setAddingLink(false);
    });
  };

  const handleSendRelay = async () => {
    if (!relayTargetId || !relayText.trim()) return;
    await run(async () => {
      await api.sendProjectRelay(groupId, {
        targetGroupId: relayTargetId,
        intent: relayIntent,
        text: relayText.trim(),
        ...(relayThreadId ? { threadId: relayThreadId } : {}),
      });
      setRelayText('');
      setRelayThreadId(undefined);
    });
  };

  return (
    <section className="task-section xp-section" aria-labelledby={`${groupId}-links`}>
      <div className="xp-section-head">
        <div>
          <h2 id={`${groupId}-links`} tabIndex={-1}>
            {c.title}
          </h2>
          <p className="muted small" style={{ margin: '4px 0 0' }}>
            {c.subtitle}
          </p>
        </div>
        <div className="xp-section-actions">
          <a className="ghost small-button" href="#/projects/map">
            {c.openMap}
          </a>
          <button
            type="button"
            className="ghost small-button"
            disabled={busy}
            aria-expanded={addingLink}
            onClick={() => setAddingLink((v) => !v)}
          >
            {!addingLink && <PlusIcon size={14} />} {addingLink ? c.hideLinkForm : c.linkButton}
          </button>
        </div>
      </div>

      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}

      {addingLink && (
        <form
          className="xp-link-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleCreateLink();
          }}
        >
          {linkableProjects.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>
              {c.noOtherProjects}
            </p>
          ) : (
            <>
              <div className="xp-form-row">
                <label className="xp-field">
                  <span>{c.targetLabel}</span>
                  <select value={targetProjectId} onChange={(e) => setTargetProjectId(e.target.value)} disabled={busy} required>
                    <option value="">{c.targetPlaceholder}</option>
                    {linkableProjects.map((p) => (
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
                <button type="submit" className="primary small-button" disabled={busy || !targetProjectId}>
                  {c.createLink}
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {linkedProjects.length === 0 ? (
        <p className="muted small" style={{ margin: 0 }}>
          {c.noLinksYet}
        </p>
      ) : (
        <div className="xp-links-grid">
          {linkedProjects.map((lp) => (
            <article key={lp.link.id} className="xp-link-card">
              <div className="xp-link-card-head">
                <a className="xp-link-title" href={`#/task/${encodeURIComponent(lp.projectId)}`}>
                  <span>{lp.name}</span>
                  <ArrowUpRightIcon size={13} />
                </a>
                <div className="xp-badges">
                  <span
                    className={`xp-badge ${lp.link.relation === 'depends-on' ? 'xp-badge-depends' : lp.link.relation === 'peer' ? 'xp-badge-peer' : ''}`}
                  >
                    {directionText(lp, c.directionLabel)}
                  </span>
                  {lp.progress && lp.progress.total > 0 && (
                    <span className="xp-badge">
                      {lp.progress.done}/{lp.progress.total}
                    </span>
                  )}
                </div>
              </div>

              {lp.link.note && <p className="xp-link-note muted">{lp.link.note}</p>}
              {lp.goal && <p className="xp-link-goal">{lp.goal}</p>}

              <div className="xp-shared-ledger">
                <span className="muted small">{c.sharedLedgerTitle}</span>
                {lp.sharedLedger.length === 0 ? (
                  <span className="muted small">{c.noSharedLedger}</span>
                ) : (
                  <ul className="xp-shared-ledger-list">
                    {lp.sharedLedger.slice(0, 5).map((entry) => (
                      <li key={entry.id}>
                        <span className={`ledger-cat-badge ledger-cat-${entry.category}`}>
                          {t.longTerm.ledgerCategories[entry.category]}
                        </span>
                        <span>{entry.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="xp-link-footer">
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={busy}
                  onClick={() => {
                    setRelayTargetId(lp.projectId);
                    setRelayThreadId(undefined);
                  }}
                >
                  {c.relaySend}
                </button>
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={busy}
                  aria-label={`${c.unlink} ${lp.name}`}
                  onClick={() => {
                    if (!confirm(c.unlinkConfirm(lp.name))) return;
                    void run(() => api.deleteProjectLink(groupId, lp.link.id));
                  }}
                >
                  <TrashIcon size={13} /> {c.unlink}
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {linkedProjects.length > 0 && (
        <div className="xp-relays-box">
          <div>
            <h3 style={{ margin: '4px 0 2px', fontSize: '0.96rem' }}>{c.relayTitle}</h3>
            <p className="muted small" style={{ margin: 0 }}>
              {c.relayHint}
            </p>
          </div>

          <form
            className="xp-relay-composer"
            onSubmit={(e) => {
              e.preventDefault();
              void handleSendRelay();
            }}
          >
            <div className="xp-form-row">
              <label className="xp-field">
                <span>{c.relayTargetLabel}</span>
                <select
                  value={relayTargetId}
                  onChange={(e) => {
                    setRelayTargetId(e.target.value);
                    setRelayThreadId(undefined);
                  }}
                  disabled={busy}
                >
                  {linkedProjects.map((lp) => (
                    <option key={lp.projectId} value={lp.projectId}>
                      {lp.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="xp-field">
                <span>{c.relayIntentLabel}</span>
                <select value={relayIntent} onChange={(e) => setRelayIntent(e.target.value as CrossProjectIntent)} disabled={busy}>
                  {CROSS_PROJECT_INTENTS.map((intent) => (
                    <option key={intent} value={intent}>
                      {c.intents[intent]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {relayThreadId && (
              <div className="xp-followup-chip">
                <span className="muted small">{c.relayFollowUpActive}</span>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => setRelayThreadId(undefined)}>
                  {c.cancelFollowUp}
                </button>
              </div>
            )}
            <label className="xp-field">
              <span>{c.relayTextLabel}</span>
              <textarea
                value={relayText}
                maxLength={CROSS_PROJECT_LIMITS.messageChars}
                placeholder={c.relayPlaceholder}
                disabled={busy}
                onChange={(e) => setRelayText(e.target.value)}
              />
            </label>
            <div className="xp-relay-actions">
              <button type="submit" className="primary small-button" disabled={busy || !relayTargetId || !relayText.trim()}>
                {c.relaySend}
              </button>
            </div>
          </form>

          {relays.length === 0 ? (
            <p className="muted small" style={{ margin: 0 }}>
              {c.relayEmpty}
            </p>
          ) : (
            <ul className="xp-relays-list">
              {[...relays].reverse().map((r) => {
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
                        {r.fromGroupName} → {r.toGroupName}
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

                    <div className="xp-relay-actions">
                      {(r.status === 'pending_send' || r.status === 'handed_back') && (
                        <button
                          type="button"
                          className="primary small-button"
                          disabled={busy}
                          onClick={() => void run(() => api.approveProjectRelay(groupId, r.id))}
                        >
                          {c.approveAndSend}
                        </button>
                      )}
                      {r.status === 'failed' && (
                        <button
                          type="button"
                          className="primary small-button"
                          disabled={busy}
                          onClick={() => void run(() => api.retryProjectRelay(groupId, r.id))}
                        >
                          {c.retry}
                        </button>
                      )}
                      {r.status === 'proposed' && (
                        <a className="ghost small-button" href={`#/task/${encodeURIComponent(r.toGroupId)}/adjustments`}>
                          {c.viewTargetAdjustments}
                        </a>
                      )}
                      {r.status === 'answered' && r.fromGroupId === groupId && (
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={busy}
                          onClick={() => {
                            setRelayTargetId(r.toGroupId);
                            setRelayIntent('question');
                            setRelayThreadId(r.threadId);
                          }}
                        >
                          {c.relayFollowUp}
                        </button>
                      )}
                      {(r.status === 'pending_send' || r.status === 'handed_back' || r.status === 'failed') && (
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={busy}
                          onClick={() => void run(() => api.dismissProjectRelay(groupId, r.id))}
                        >
                          {c.dismiss}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

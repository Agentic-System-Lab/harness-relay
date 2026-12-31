import { useEffect, useRef, useState } from 'react';
import {
  EXPERIENCE_LIMITS,
  type DistilledSkill,
  type DistilledSkillVersion,
  type ExperienceDryRunPreview,
  type ExperienceScope,
  type ExperienceSettings,
  type ExperienceView,
} from '../../shared/types';
import { api } from '../api';
import { autoSaveCanActOnSaved, autoSaveCanSyncExternalRefresh, autoSaveShowsRetry, autoSaveStep, type AutoSavePhase } from '../autoSave';
import {
  EXPERIENCE_CHANGED,
  dreamStatusLine,
  experienceCounts,
  experienceManaged,
  firstExperienceTab,
  folderTail,
  isSkillPending,
  skillsForTab,
  type ExperienceScopeFilter,
  type ExperienceTab,
} from '../experience';
import { useI18n } from '../i18n';
import { experienceSettingsPatch } from '../leadCard';
import { hashFor } from '../route';
import { outsidePlaces } from '../suggestions';
import { Loading } from './Loading';

const DREAM_POLL_MS = 3000;

/**
 * Settings → Members → Lead member → Experience distillation:
 * switches (enabled, autoDream, autoApplyRefines, outsideHistory) saving immediately on change,
 * Preview scan & Distill now, pending proposals, active Global/Project distilled skills with
 * version history & rollback, observing proto-patterns, archived/declined skills, and dream run audit log.
 */
export function ExperienceSection({ onSaved }: { onSaved?: () => void }) {
  const { t, lang } = useI18n();
  const m = t.experience;
  const [view, setView] = useState<ExperienceView>();
  const [desired, setDesired] = useState<ExperienceSettings>();
  const [savePhase, setSavePhase] = useState<AutoSavePhase>('idle');
  const [saveError, setSaveError] = useState('');
  const [preview, setPreview] = useState<ExperienceDryRunPreview>();
  const [error, setError] = useState('');
  const [tab, setTab] = useState<ExperienceTab>();
  const [scopeFilter, setScopeFilter] = useState<ExperienceScopeFilter>('all');
  const [busy, setBusy] = useState(false);

  const mountedRef = useRef(true);
  const viewRef = useRef<ExperienceView | undefined>(undefined);
  const desiredRef = useRef<ExperienceSettings | undefined>(undefined);
  const phaseRef = useRef<AutoSavePhase>('idle');
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applyServerView = (next: ExperienceView) => {
    const prevConfirmed = viewRef.current?.settings;
    const hasPending = Boolean(prevConfirmed && desiredRef.current && experienceSettingsPatch(prevConfirmed, desiredRef.current).changed);
    viewRef.current = next;
    setView(next);
    if (!desiredRef.current || autoSaveCanSyncExternalRefresh(phaseRef.current, hasPending)) {
      desiredRef.current = next.settings;
      setDesired(next.settings);
    }
  };

  const run = async (call: () => Promise<ExperienceView>): Promise<boolean> => {
    setBusy(true);
    setError('');
    try {
      const next = await call();
      if (mountedRef.current) applyServerView(next);
      return true;
    } catch (e) {
      if (mountedRef.current) setError(m.failed((e as Error).message));
      return false;
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const dispatchSettingsSave = (patchToSend: Partial<ExperienceSettings>) => {
    void api.experienceSettings(patchToSend).then(
      (updated) => {
        if (!mountedRef.current) return;
        viewRef.current = updated;
        setView(updated);
        const cur = desiredRef.current ?? updated.settings;
        const evalNext = experienceSettingsPatch(updated.settings, cur);
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-ok',
          stillChanged: evalNext.changed,
          valid: true,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setSaveError('');
        if (step.syncDraftFromServer) {
          desiredRef.current = updated.settings;
          setDesired(updated.settings);
        }
        if (step.showSaved) onSavedRef.current?.();
        if (step.dispatch) dispatchSettingsSave(evalNext.patch);
      },
      (err: Error) => {
        if (!mountedRef.current) return;
        const confirmed = viewRef.current?.settings;
        const cur = desiredRef.current;
        const evalNext = confirmed && cur ? experienceSettingsPatch(confirmed, cur) : { patch: {}, changed: false };
        const step = autoSaveStep(phaseRef.current, {
          kind: 'response-err',
          stillChanged: evalNext.changed,
          valid: true,
        });
        phaseRef.current = step.phase;
        setSavePhase(step.phase);
        if (step.clearError) setSaveError('');
        if (step.showError) setSaveError(m.failed(err.message));
        if (step.dispatch) dispatchSettingsSave(evalNext.patch);
      },
    );
  };

  const setting = (patch: Partial<ExperienceSettings>) => {
    const confirmed = viewRef.current?.settings;
    if (!confirmed) return;
    const base = desiredRef.current ?? confirmed;
    const next: ExperienceSettings = { ...base, ...patch };
    desiredRef.current = next;
    setDesired(next);
    const evalNext = experienceSettingsPatch(confirmed, next);
    const step = autoSaveStep(phaseRef.current, { kind: 'edit', valid: true, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  const retrySave = () => {
    const confirmed = viewRef.current?.settings;
    const cur = desiredRef.current;
    if (!confirmed || !cur) return;
    const evalNext = experienceSettingsPatch(confirmed, cur);
    const step = autoSaveStep(phaseRef.current, { kind: 'retry', valid: true, changed: evalNext.changed });
    phaseRef.current = step.phase;
    setSavePhase(step.phase);
    if (step.clearError) setSaveError('');
    if (step.dispatch) dispatchSettingsSave(evalNext.patch);
  };

  useEffect(() => {
    void api
      .experience()
      .then((next) => {
        if (mountedRef.current) applyServerView(next);
      })
      .catch((e: unknown) => {
        if (mountedRef.current) setError(m.failed((e as Error).message));
      });
    const reload = () =>
      void api.experience().then(
        (next) => {
          if (mountedRef.current) applyServerView(next);
        },
        () => undefined,
      );
    window.addEventListener(EXPERIENCE_CHANGED, reload);
    return () => window.removeEventListener(EXPERIENCE_CHANGED, reload);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!view?.dreaming) return;
    const timer = setInterval(() => {
      api
        .experience()
        .then((next) => {
          if (mountedRef.current) applyServerView(next);
        })
        .catch(() => undefined);
    }, DREAM_POLL_MS);
    return () => clearInterval(timer);
  }, [view?.dreaming]);

  if (!view) return error ? <p className="error-line">{error}</p> : <Loading />;

  const counts = experienceCounts(view);
  const activeTab = tab ?? firstExperienceTab(counts);
  const shownSkills = skillsForTab(view.skills, activeTab, scopeFilter);
  const shownPatterns = view.patterns.filter((p) => scopeFilter === 'all' || p.scope === scopeFilter);
  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const settings = desired ?? view.settings;
  const managed = experienceManaged({ ...view, settings });
  const pendingEval = experienceSettingsPatch(view.settings, settings);
  const canActOnSaved = autoSaveCanActOnSaved(savePhase, pendingEval.changed);
  const places = outsidePlaces(view.outsideFolders);

  return (
    <div className="experience-section">
      <p className="muted small">{m.hint}</p>
      <label className="check-row">
        <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(e) => setting({ enabled: e.target.checked })} />
        <span>{m.enabled}</span>
      </label>
      {saveError && (
        <div className="autosave-error-row" role="alert">
          <p className="error-line small">{saveError}</p>
          {autoSaveShowsRetry(savePhase) && (
            <button type="button" className="ghost small-button" onClick={retrySave}>
              {t.common.retry}
            </button>
          )}
        </div>
      )}
      {managed && (
        <>
          <fieldset className="memory-options" disabled={!settings.enabled || busy}>
            <label className="check-row">
              <input type="checkbox" checked={settings.autoDream} onChange={(e) => setting({ autoDream: e.target.checked })} />
              <span>{m.autoDream}</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={settings.autoApplyRefines}
                onChange={(e) => setting({ autoApplyRefines: e.target.checked })}
              />
              <span>{m.autoApplyRefines}</span>
            </label>
            <p className="muted small">{m.autoApplyRefinesHint}</p>
            <label className="check-row">
              <input type="checkbox" checked={settings.outside} onChange={(e) => setting({ outside: e.target.checked })} />
              <span>{m.outside}</span>
            </label>
            <div className="muted small suggestions-outside">
              <p>{m.outsideHint}</p>
              {places.found.length > 0 && (
                <ul>
                  {places.found.map((f) => (
                    <li key={f.path}>
                      {t.suggestions.outsideFolder(f.cli)}
                      <code>{f.path}</code>
                    </li>
                  ))}
                </ul>
              )}
              {places.missing.length > 0 && <p>{t.suggestions.notFound(places.missing.join(t.common.listSeparator))}</p>}
            </div>
            <p className="muted small">
              {m.schedule(EXPERIENCE_LIMITS.dreamHours, EXPERIENCE_LIMITS.minNewEpisodes, EXPERIENCE_LIMITS.minEvidence)}
            </p>
            <div className="button-row memory-tidy">
              <span className="muted small" role="status">
                {dreamStatusLine(t, view, when)}
              </span>
              <div className="button-row experience-actions">
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={view.dreaming || !view.settings.enabled || !canActOnSaved || busy}
                  onClick={async () => {
                    setBusy(true);
                    setError('');
                    try {
                      const res = await api.dryRunExperience();
                      if (mountedRef.current) {
                        setPreview(res.preview);
                        applyServerView(res.view);
                      }
                    } catch (e) {
                      if (mountedRef.current) setError(m.failed((e as Error).message));
                    } finally {
                      if (mountedRef.current) setBusy(false);
                    }
                  }}
                >
                  {m.dryRun}
                </button>
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={view.dreaming || !view.settings.enabled || !canActOnSaved || busy}
                  onClick={() => void run(() => api.dreamExperience())}
                >
                  {m.dreamNow}
                </button>
              </div>
            </div>
            {preview && <p className="muted small experience-preview-banner">{preview.summary}</p>}
          </fieldset>

          <div className="memory-list-head experience-list-head">
            <div className="segmented experience-tabs" role="tablist" aria-label={m.title}>
              {(['pending', 'active', 'patterns', 'archived', 'runs'] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === k}
                  className={activeTab === k ? 'on' : ''}
                  onClick={() => setTab(k)}
                >
                  {m.filters[k](counts[k])}
                </button>
              ))}
            </div>
            {activeTab !== 'runs' && (
              <div className="segmented experience-scope-filter" role="group" aria-label={m.scopeLabel}>
                {(['all', 'global', 'project'] as const).map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    aria-pressed={scopeFilter === sc}
                    className={scopeFilter === sc ? 'on' : ''}
                    onClick={() => setScopeFilter(sc)}
                  >
                    {m.scopes[sc]}
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
      {error && <p className="error-line">{error}</p>}
      {managed && (
        <>
          {(activeTab === 'pending' || activeTab === 'active' || activeTab === 'archived') &&
            (shownSkills.length > 0 ? (
              <div className="experience-list">
                {shownSkills.map((sk) => (
                  <DistilledSkillCard
                    key={sk.id}
                    skill={sk}
                    versions={view.versions[sk.id] ?? []}
                    chats={view.chats}
                    busy={busy}
                    when={when}
                    onApprove={() => void run(() => api.approveExperienceSkill(sk.id))}
                    onDecline={(reason) => void run(() => api.declineExperienceSkill(sk.id, reason))}
                    onEdit={(patch) => run(() => api.editExperienceSkill(sk.id, patch))}
                    onRollback={(v) => void run(() => api.rollbackExperienceSkill(sk.id, v))}
                    onFlagFalseTrigger={() => void run(() => api.feedbackExperienceSkill(sk.id))}
                    onArchive={() => void run(() => api.archiveExperienceSkill(sk.id))}
                    onRestore={() => void run(() => api.restoreExperienceSkill(sk.id))}
                    onRemove={() => {
                      if (confirm(m.removeConfirm)) void run(() => api.removeExperienceSkill(sk.id));
                    }}
                  />
                ))}
              </div>
            ) : (
              <p className="muted small">{m.empty[activeTab]}</p>
            ))}

          {activeTab === 'patterns' &&
            (shownPatterns.length > 0 ? (
              <div className="experience-list">
                {shownPatterns.map((p) => (
                  <article key={p.id} className="experience-card">
                    <div className="experience-card-head">
                      <strong className="experience-card-title">{p.title}</strong>
                      <div className="experience-badges">
                        <span className="pill small">
                          {p.scope === 'project' && p.cwd ? m.scopeProjectBadge(folderTail(p.cwd)) : m.scopeGlobalBadge}
                        </span>
                        <span className="pill small">{m.evidenceCount(p.evidenceCount)}</span>
                      </div>
                    </div>
                    <p className="small experience-card-desc">{p.summary}</p>
                    <div className="button-row">
                      <button
                        type="button"
                        className="primary small-button"
                        disabled={busy}
                        onClick={() => void run(() => api.promoteExperiencePattern(p.id))}
                      >
                        {m.promotePattern}
                      </button>
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={busy}
                        onClick={() => void run(() => api.dismissExperiencePattern(p.id))}
                      >
                        {m.dismissPattern}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted small">{m.empty.patterns}</p>
            ))}

          {activeTab === 'runs' &&
            (view.dreamRuns.length > 0 ? (
              <div className="experience-list">
                {view.dreamRuns.map((r) => (
                  <article key={r.id} className="experience-card experience-run-card">
                    <div className="experience-card-head">
                      <span className="small">
                        <strong>{when(r.endedAt)}</strong>
                      </span>
                      <span className="pill small">{r.dryRun ? m.runKind.dryRun : r.auto ? m.runKind.auto : m.runKind.manual}</span>
                    </div>
                    {r.error ? (
                      <p className="error-line small">{r.error}</p>
                    ) : (
                      <>
                        {r.summary && <p className="small">{r.summary}</p>}
                        <p className="muted small">
                          {m.runStats(r.scannedChats, r.scannedOutside, r.created, r.autoRefined, r.proposedRefines, r.shadowBlocked)}
                        </p>
                      </>
                    )}
                  </article>
                ))}
              </div>
            ) : (
              <p className="muted small">{m.empty.runs}</p>
            ))}
        </>
      )}
    </div>
  );
}

function DistilledSkillCard({
  skill,
  versions,
  chats,
  busy,
  when,
  onApprove,
  onDecline,
  onEdit,
  onRollback,
  onFlagFalseTrigger,
  onArchive,
  onRestore,
  onRemove,
}: {
  skill: DistilledSkill;
  versions: readonly DistilledSkillVersion[];
  chats: Record<string, string>;
  busy: boolean;
  when: (ms: number) => string;
  onApprove: () => void;
  onDecline: (reason?: string) => void;
  onEdit: (patch: {
    name?: string;
    description?: string;
    whenToUse?: string;
    doNotUseWhen?: string;
    body?: string;
    scope?: ExperienceScope;
    cwd?: string | null;
  }) => Promise<boolean>;
  onRollback: (version: number) => void;
  onFlagFalseTrigger: () => void;
  onArchive: () => void;
  onRestore: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const m = t.experience;
  const [editing, setEditing] = useState(false);
  const [showVersions, setShowVersions] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [draftName, setDraftName] = useState(skill.name);
  const [draftDesc, setDraftDesc] = useState(skill.description);
  const [draftWhen, setDraftWhen] = useState(skill.whenToUse);
  const [draftNot, setDraftNot] = useState(skill.doNotUseWhen);
  const [draftBody, setDraftBody] = useState(skill.body);
  const [draftScope, setDraftScope] = useState<ExperienceScope>(skill.scope);
  const [draftCwd, setDraftCwd] = useState(skill.cwd ?? '');

  useEffect(() => {
    if (editing) return;
    setDraftName(skill.name);
    setDraftDesc(skill.description);
    setDraftWhen(skill.whenToUse);
    setDraftNot(skill.doNotUseWhen);
    setDraftBody(skill.body);
    setDraftScope(skill.scope);
    setDraftCwd(skill.cwd ?? '');
  }, [skill, editing]);

  const pending = isSkillPending(skill);
  const prop = skill.proposal;
  const approveLabel = skill.state === 'pending' ? m.approve : prop?.op === 'retire' ? m.approveRetire : m.approveRefine;
  const proposalBadge =
    skill.state === 'pending'
      ? m.proposalNewBadge
      : prop?.op === 'retire'
        ? m.proposalRetireBadge
        : prop?.op === 'refine'
          ? m.proposalRefineBadge
          : undefined;

  return (
    <article className={`experience-card${pending ? ' is-pending' : ''}`}>
      <div className="experience-card-head">
        <div className="experience-card-title-row">
          <strong className="experience-card-title">{skill.name}</strong>
          <code className="muted small">/{skill.slug}</code>
        </div>
        <div className="experience-badges">
          {proposalBadge && <span className="pill small experience-badge-warn">{proposalBadge}</span>}
          <span className="pill small">
            {skill.scope === 'project' && skill.cwd ? m.scopeProjectBadge(folderTail(skill.cwd)) : m.scopeGlobalBadge}
          </span>
          {skill.state === 'active' && <span className="pill small">{m.onDemandBadge}</span>}
          {skill.state === 'active' && <span className="pill small">{m.versionBadge(skill.currentVersion)}</span>}
          {skill.userEdited && <span className="pill small experience-badge-protected">{m.userEditedBadge}</span>}
        </div>
      </div>

      {editing ? (
        <div className="experience-edit-form">
          <label className="small">
            <span>{m.nameLabel}</span>
            <input type="text" value={draftName} onChange={(e) => setDraftName(e.target.value)} disabled={busy} />
          </label>
          <div className="experience-scope-row">
            <label className="small">
              <span>{m.scopeLabel}</span>
              <select value={draftScope} onChange={(e) => setDraftScope(e.target.value as ExperienceScope)} disabled={busy}>
                <option value="global">{m.scopes.global}</option>
                <option value="project">{m.scopes.project}</option>
              </select>
            </label>
            {draftScope === 'project' && (
              <label className="small experience-cwd-input">
                <span>cwd</span>
                <input
                  type="text"
                  value={draftCwd}
                  placeholder={m.cwdPlaceholder}
                  onChange={(e) => setDraftCwd(e.target.value)}
                  disabled={busy}
                />
              </label>
            )}
          </div>
          <label className="small">
            <span>{m.descriptionLabel}</span>
            <input type="text" value={draftDesc} onChange={(e) => setDraftDesc(e.target.value)} disabled={busy} />
          </label>
          <label className="small">
            <span>{m.whenToUse}</span>
            <textarea rows={2} value={draftWhen} onChange={(e) => setDraftWhen(e.target.value)} disabled={busy} />
          </label>
          <label className="small">
            <span>{m.doNotUseWhen}</span>
            <textarea rows={2} value={draftNot} onChange={(e) => setDraftNot(e.target.value)} disabled={busy} />
          </label>
          <label className="small">
            <span>{m.workflow}</span>
            <textarea rows={5} value={draftBody} onChange={(e) => setDraftBody(e.target.value)} disabled={busy} />
          </label>
          <div className="button-row">
            <button
              type="button"
              className="primary small-button"
              disabled={busy}
              onClick={async () => {
                const ok = await onEdit({
                  name: draftName,
                  description: draftDesc,
                  whenToUse: draftWhen,
                  doNotUseWhen: draftNot,
                  body: draftBody,
                  scope: draftScope,
                  cwd: draftScope === 'project' ? draftCwd : null,
                });
                if (ok) setEditing(false);
              }}
            >
              {m.saveEdit}
            </button>
            <button type="button" className="ghost small-button" disabled={busy} onClick={() => setEditing(false)}>
              {m.cancelEdit}
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="small experience-card-desc">{skill.description}</p>
          <div className="experience-triggers small">
            <div>
              <strong>{m.whenToUse}:</strong> {skill.whenToUse}
            </div>
            <div>
              <strong>{m.doNotUseWhen}:</strong> {skill.doNotUseWhen}
            </div>
          </div>

          <details className="experience-workflow-details">
            <summary className="small muted">{m.workflow}</summary>
            <pre className="experience-workflow-pre">{skill.body}</pre>
          </details>

          {prop && (
            <div className="experience-proposal-box small">
              <strong>{m.proposedChanges}</strong>
              {prop.reason && (
                <p>
                  <span className="muted">{m.reason}:</span> {prop.reason}
                </p>
              )}
              {prop.name && prop.name !== skill.name && (
                <p>
                  <strong>{m.nameLabel}:</strong> {prop.name}
                </p>
              )}
              {prop.description && <p>{prop.description}</p>}
              {prop.whenToUse && (
                <p>
                  <strong>{m.whenToUse}:</strong> {prop.whenToUse}
                </p>
              )}
              {prop.doNotUseWhen && (
                <p>
                  <strong>{m.doNotUseWhen}:</strong> {prop.doNotUseWhen}
                </p>
              )}
              {prop.body && <pre className="experience-workflow-pre">{prop.body}</pre>}
            </div>
          )}

          <div className="experience-meta muted small">
            <span>{m.evidenceCount(skill.evidenceCount)}</span>
            {skill.shadowEval && (
              <span>
                {skill.shadowEval.passed
                  ? m.shadowPass(skill.shadowEval.positiveMatched, skill.shadowEval.positiveTotal, skill.shadowEval.negativeTotal)
                  : m.shadowWarn(skill.shadowEval.negativeFalseTriggers)}
              </span>
            )}
            {skill.state === 'active' && (
              <span>{m.telemetry(skill.telemetry.attachedCount, skill.telemetry.usedCount, skill.telemetry.dismissedCount)}</span>
            )}
          </div>

          {skill.evidenceSources.length > 0 && (
            <div className="experience-sources muted small">
              <span>{m.sources}: </span>
              {skill.evidenceSources.slice(0, 5).map((src, idx) =>
                src.kind === 'chat' ? (
                  <a key={`c-${src.conversationId}-${idx}`} href={hashFor({ page: 'chat', id: src.conversationId })}>
                    {chats[src.conversationId] || src.title || src.conversationId}
                  </a>
                ) : src.kind === 'outside' ? (
                  <span key={`o-${idx}`} className="experience-source-tag">
                    {src.cli}
                    {src.project ? ` (${folderTail(src.project)})` : ''}
                  </span>
                ) : (
                  <span key={`m-${src.noteId}-${idx}`} className="experience-source-tag">
                    memory:{src.noteId}
                  </span>
                ),
              )}
            </div>
          )}

          {declining && (
            <div className="experience-decline-row">
              <input
                type="text"
                value={declineReason}
                placeholder={m.declinePlaceholder}
                onChange={(e) => setDeclineReason(e.target.value)}
                disabled={busy}
              />
              <div className="button-row">
                <button
                  type="button"
                  className="primary small-button"
                  disabled={busy}
                  onClick={() => {
                    onDecline(declineReason.trim() || undefined);
                    setDeclining(false);
                    setDeclineReason('');
                  }}
                >
                  {m.decline}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => setDeclining(false)}>
                  {m.cancelEdit}
                </button>
              </div>
            </div>
          )}

          <div className="button-row experience-card-actions">
            {pending && (
              <>
                <button type="button" className="primary small-button" disabled={busy} onClick={onApprove}>
                  {approveLabel}
                </button>
                {!declining && (
                  <button type="button" className="ghost small-button" disabled={busy} onClick={() => setDeclining(true)}>
                    {m.decline}
                  </button>
                )}
              </>
            )}
            {(skill.state === 'active' || skill.state === 'pending') && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => setEditing(true)}>
                {m.edit}
              </button>
            )}
            {skill.state === 'active' && versions.length > 0 && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => setShowVersions((v) => !v)}>
                {m.versions(versions.length)}
              </button>
            )}
            {skill.state === 'active' && (
              <>
                <button type="button" className="ghost small-button" disabled={busy} onClick={onFlagFalseTrigger}>
                  {m.flagFalseTrigger}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={onArchive}>
                  {m.archive}
                </button>
              </>
            )}
            {(skill.state === 'archived' || skill.state === 'declined') && (
              <>
                <button type="button" className="primary small-button" disabled={busy} onClick={onRestore}>
                  {m.restore}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={onRemove}>
                  {m.remove}
                </button>
              </>
            )}
          </div>

          {showVersions && versions.length > 0 && (
            <ul className="experience-versions-list">
              {versions.map((v) => (
                <li key={v.id} className="experience-version-row small">
                  <div>
                    <strong>v{v.version}</strong> · {m.versionAuthor[v.author]} · <span className="muted">{when(v.createdAt)}</span>
                    {v.reason && <span className="muted"> · {v.reason}</span>}
                  </div>
                  {v.version !== skill.currentVersion && (
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={busy}
                      onClick={() => {
                        if (confirm(m.rollbackConfirm(v.version))) onRollback(v.version);
                      }}
                    >
                      {m.rollback(v.version)}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </article>
  );
}

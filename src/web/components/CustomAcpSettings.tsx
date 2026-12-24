import { useEffect, useId, useMemo, useState } from 'react';
import {
  CUSTOM_ACP_LIMITS,
  type AboutInfo,
  type CustomAcpAuthMode,
  type CustomAcpHarnessView,
  type CustomAcpProbeReport,
} from '../../shared/types';
import { api, ApiError } from '../api';
import { copyText } from '../copy';
import {
  EMPTY_CUSTOM_ACP_DRAFT,
  buildCustomAcpEmailReport,
  customAcpDraftFingerprint,
  customAcpDraftProblem,
  formatArgsInput,
  groupCustomAcpChecks,
  parseArgsInput,
  type CustomAcpDraft,
} from '../customAcp';
import { useI18n } from '../i18n';
import type { MailLink, Sent } from '../report';
import { sectionId } from '../route';
import { isAppWindow } from '../update';
import { DialogShell } from './DialogShell';
import { CopyButton } from './CopyButton';
import { CopyIcon, MailIcon, PauseIcon, PlayIcon, TrashIcon } from './icons';
import { Loading } from './Loading';
import { SectionTitle } from './SectionTitle';

interface Props {
  harnesses: CustomAcpHarnessView[];
  onChanged: () => void;
}

/**
 * Settings → Members → Custom ACP harnesses:
 * Lets users connect their own ACP-compatible coding-agent CLI with automated protocol & safety checks.
 * - Incompatible harnesses (failing required ACP checks) cannot be added; reasons, fix suggestions, and
 *   a one-click email report button are shown instead.
 * - ACP-compatible harnesses with design/safety deviations show clear warnings and explanations, and can
 *   still be added once acknowledged.
 */
export function CustomAcpSettings({ harnesses, onChanged }: Props) {
  const { t, lang } = useI18n();
  const m = t.settings.customAcp;
  const [list, setList] = useState<CustomAcpHarnessView[]>(harnesses);
  useEffect(() => setList(harnesses), [harnesses]);

  const [about, setAbout] = useState<AboutInfo | null>();
  useEffect(() => {
    let live = true;
    api.about().then(
      (a) => live && setAbout(a),
      () => live && setAbout(null),
    );
    return () => {
      live = false;
    };
  }, []);

  /** Undefined when form is closed; null when adding a new harness; harness id when editing one. */
  const [editingId, setEditingId] = useState<string | null | undefined>(undefined);
  const [draft, setDraft] = useState<CustomAcpDraft>(EMPTY_CUSTOM_ACP_DRAFT);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeState, setProbeState] = useState<{
    probeId: string;
    fingerprint: string;
    report: CustomAcpProbeReport;
  } | null>(null);
  const [ackWarnings, setAckWarnings] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [removing, setRemoving] = useState<CustomAcpHarnessView | null>(null);
  const [recheckingId, setRecheckingId] = useState<string | null>(null);
  const [togglingPauseId, setTogglingPauseId] = useState<string | null>(null);
  const [emailSent, setEmailSent] = useState<Sent>();

  const formId = useId();
  const currentFingerprint = customAcpDraftFingerprint(draft);
  const freshProbe = probeState && probeState.fingerprint === currentFingerprint ? probeState : null;
  const editingHarness = editingId ? list.find((h) => h.id === editingId) : undefined;
  const commandUnchangedOnEdit = Boolean(
    editingHarness &&
    currentFingerprint ===
      customAcpDraftFingerprint({
        bin: editingHarness.bin,
        argsText: formatArgsInput(editingHarness.args),
        authMode: editingHarness.authMode,
      }),
  );

  const openAdd = () => {
    setEditingId(null);
    setDraft(EMPTY_CUSTOM_ACP_DRAFT);
    setProbeState(null);
    setAckWarnings(false);
    setError('');
    setNotice('');
    setEmailSent(undefined);
  };

  const openEdit = (h: CustomAcpHarnessView) => {
    setEditingId(h.id);
    setDraft({
      name: h.name,
      bin: h.bin,
      argsText: formatArgsInput(h.args),
      authMode: h.authMode,
    });
    setProbeState(null);
    setAckWarnings(false);
    setError('');
    setNotice('');
    setEmailSent(undefined);
  };

  const closeForm = () => {
    setEditingId(undefined);
    setProbeState(null);
    setAckWarnings(false);
    setError('');
    setEmailSent(undefined);
  };

  const problemText = (code: ReturnType<typeof customAcpDraftProblem>): string => {
    if (!code) return '';
    if (code === 'nameTooLong') return m.validation.nameTooLong(CUSTOM_ACP_LIMITS.maxNameLength);
    if (code === 'binTooLong') return m.validation.binTooLong(CUSTOM_ACP_LIMITS.maxBinLength);
    if (code === 'tooManyArgs') return m.validation.tooManyArgs(CUSTOM_ACP_LIMITS.maxArgs);
    return m.validation[code];
  };

  const runProbe = async () => {
    const problem = customAcpDraftProblem(draft, false);
    if (problem) {
      setError(problemText(problem));
      return;
    }
    setProbing(true);
    setError('');
    setNotice('');
    setAckWarnings(false);
    setEmailSent(undefined);
    try {
      const args = parseArgsInput(draft.argsText);
      const res = await api.customAcpProbe({
        name: draft.name.trim() || undefined,
        bin: draft.bin.trim(),
        args,
        authMode: draft.authMode,
      });
      setProbeState({
        probeId: res.probeId,
        fingerprint: customAcpDraftFingerprint(draft),
        report: res.report,
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setProbing(false);
    }
  };

  const saveHarness = async () => {
    const problem = customAcpDraftProblem(draft, true);
    if (problem) {
      setError(problemText(problem));
      return;
    }
    if (!editingHarness && !freshProbe) {
      setError(m.checkFirst);
      return;
    }
    if (freshProbe?.report.verdict === 'blocked') {
      setError(m.blockedSummary);
      return;
    }
    if (freshProbe?.report.verdict === 'warnings' && !ackWarnings) {
      setError(m.ackRequired);
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const args = parseArgsInput(draft.argsText);
      if (editingHarness) {
        const res = await api.customAcpUpdate(editingHarness.id, {
          name: draft.name.trim(),
          bin: draft.bin.trim(),
          args,
          authMode: draft.authMode,
          ...(freshProbe ? { probeId: freshProbe.probeId } : {}),
          ...(ackWarnings ? { acknowledgeWarnings: true } : {}),
        });
        setList(res.harnesses);
        setNotice(m.updated(res.harness.name));
      } else {
        const res = await api.customAcpCreate({
          name: draft.name.trim(),
          bin: draft.bin.trim(),
          args,
          authMode: draft.authMode,
          probeId: freshProbe!.probeId,
          acknowledgeWarnings: ackWarnings,
        });
        setList(res.harnesses);
        setNotice(m.added(res.harness.name));
      }
      closeForm();
      onChanged();
    } catch (e) {
      const err = e as ApiError;
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const recheckExisting = async (h: CustomAcpHarnessView) => {
    setRecheckingId(h.id);
    setError('');
    setNotice('');
    try {
      const probed = await api.customAcpProbe({ name: h.name, bin: h.bin, args: h.args, authMode: h.authMode });
      if (probed.report.verdict === 'blocked') {
        openEdit(h);
        setProbeState({
          probeId: probed.probeId,
          fingerprint: customAcpDraftFingerprint({ bin: h.bin, argsText: formatArgsInput(h.args), authMode: h.authMode }),
          report: probed.report,
        });
        setError(m.recheckBlocked(h.name));
        return;
      }
      if (probed.report.verdict === 'warnings') {
        const oldWarnIds = new Set(h.probe.checks.filter((c) => c.status === 'warn').map((c) => c.id));
        const newWarnIds = probed.report.checks.filter((c) => c.status === 'warn').map((c) => c.id);
        const hasUnseenWarnings = !h.warningsAcknowledged || newWarnIds.some((id) => !oldWarnIds.has(id));
        if (hasUnseenWarnings) {
          openEdit(h);
          setProbeState({
            probeId: probed.probeId,
            fingerprint: customAcpDraftFingerprint({ bin: h.bin, argsText: formatArgsInput(h.args), authMode: h.authMode }),
            report: probed.report,
          });
          setError(m.ackRequired);
          return;
        }
      }
      const res = await api.customAcpUpdate(h.id, {
        probeId: probed.probeId,
        acknowledgeWarnings: probed.report.verdict === 'warnings' ? h.warningsAcknowledged : false,
      });
      setList(res.harnesses);
      setNotice(m.rechecked(h.name));
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setRecheckingId(null);
    }
  };

  const togglePause = async (h: CustomAcpHarnessView) => {
    setTogglingPauseId(h.id);
    setError('');
    setNotice('');
    try {
      const res = await api.customAcpUpdate(h.id, { paused: !h.paused });
      setList(res.harnesses);
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setTogglingPauseId(null);
    }
  };

  const confirmRemove = async () => {
    if (!removing) return;
    const target = removing;
    setRemoving(null);
    setError('');
    setNotice('');
    try {
      const res = await api.customAcpDelete(target.id);
      setList(res.harnesses);
      if (editingId === target.id) closeForm();
      setNotice(m.removed(target.name));
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const emailPayload = useMemo(() => {
    if (!freshProbe) return null;
    return buildCustomAcpEmailReport(
      {
        name: draft.name.trim(),
        bin: draft.bin.trim(),
        args: parseArgsInput(draft.argsText),
        authMode: draft.authMode,
        report: freshProbe.report,
        about,
        lang,
      },
      t,
    );
  }, [freshProbe, draft.name, draft.bin, draft.argsText, draft.authMode, about, lang, t]);

  const openMail = async (link: MailLink, how: 'mail' | 'gmail') => {
    if (!emailPayload) return;
    const copied = link.cut ? copyText(emailPayload.fullText) : undefined;
    if (how === 'gmail' || isAppWindow(navigator.userAgent)) window.open(link.url, '_blank', 'noopener,noreferrer');
    else window.location.href = link.url;
    const went: Sent = copied ? ((await copied) ? 'cut' : 'cutCopyFailed') : how;
    setEmailSent(went);
  };

  const grouped = freshProbe ? groupCustomAcpChecks(freshProbe.report.checks) : null;
  const canSave =
    !saving &&
    !probing &&
    Boolean(draft.name.trim()) &&
    ((editingHarness && commandUnchangedOnEdit && !freshProbe) ||
      (freshProbe !== null && (freshProbe.report.verdict === 'pass' || (freshProbe.report.verdict === 'warnings' && ackWarnings))));

  return (
    <section className="card custom-acp-card" id={sectionId('custom-acp')}>
      <div className="custom-acp-head">
        <div>
          <SectionTitle section="custom-acp">{m.title}</SectionTitle>
          <p className="muted small">{m.hint}</p>
        </div>
        {list.length > 0 && editingId === undefined && list.length < CUSTOM_ACP_LIMITS.maxHarnesses && (
          <button type="button" className="ghost" onClick={openAdd}>
            {m.addButton}
          </button>
        )}
      </div>

      {list.length > 0 && (
        <ul className="custom-acp-list" aria-label={m.connectedList}>
          {list.map((h) => {
            const { warnings } = groupCustomAcpChecks(h.probe.checks);
            const caps = h.probe.capabilities;
            const cmd = [h.bin, ...h.args].join(' ');
            const isPaused = Boolean(h.paused);
            return (
              <li key={h.id} className={`custom-acp-item${isPaused ? ' paused' : ''}`}>
                <div className="custom-acp-item-top">
                  <div className="custom-acp-item-main">
                    <div className="custom-acp-item-title">
                      <span className="dot custom-acp-dot" aria-hidden="true" />
                      <strong>{h.name}</strong>
                      {isPaused ? (
                        <span className="pill paused">{t.settings.pill.paused}</span>
                      ) : (
                        <span className={`pill ${warnings.length ? 'warn' : 'ok'}`}>
                          {warnings.length ? m.statusWarnings(warnings.length) : m.statusReady}
                        </span>
                      )}
                    </div>
                    <code className="custom-acp-cmd">{cmd}</code>
                    <div className="custom-acp-caps">
                      <span className="tag">{h.authMode === 'backend' ? m.authBadge.backend : m.authBadge.own}</span>
                      {caps.sandboxOk && <span className="tag">{m.capBadge.sandbox}</span>}
                      {(caps.sessionResume || caps.loadSession) && <span className="tag">{m.capBadge.resume}</span>}
                      {caps.modelVia !== 'none' && <span className="tag">{m.capBadge.models}</span>}
                      {caps.mcpHttp && <span className="tag">{m.capBadge.mcpHttp}</span>}
                      {caps.imagePrompt && <span className="tag">{m.capBadge.images}</span>}
                    </div>
                  </div>
                  <div className="custom-acp-item-actions">
                    <button
                      type="button"
                      className="ghost small-button member-pause-btn"
                      disabled={togglingPauseId === h.id || recheckingId === h.id}
                      aria-label={isPaused ? t.settings.assistants.resumeMember(h.name) : t.settings.assistants.pauseMember(h.name)}
                      title={isPaused ? t.settings.assistants.resumeMember(h.name) : t.settings.assistants.pauseMember(h.name)}
                      onClick={() => void togglePause(h)}
                    >
                      {isPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
                      <span>{isPaused ? t.settings.assistants.resume : t.settings.assistants.pause}</span>
                    </button>
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={recheckingId === h.id || togglingPauseId === h.id}
                      onClick={() => void recheckExisting(h)}
                    >
                      {recheckingId === h.id ? <Loading /> : m.recheck}
                    </button>
                    <button type="button" className="ghost small-button" onClick={() => openEdit(h)}>
                      {m.editButton}
                    </button>
                    <button
                      type="button"
                      className="icon-button danger-hover"
                      aria-label={m.removeLabel(h.name)}
                      title={m.removeLabel(h.name)}
                      onClick={() => setRemoving(h)}
                    >
                      <TrashIcon size={16} />
                    </button>
                  </div>
                </div>
                {isPaused && <p className="muted small paused-member-note">{t.settings.assistants.pausedHint}</p>}
                {warnings.length > 0 && (
                  <details className="custom-acp-saved-warnings">
                    <summary className="small warn-text">{m.viewWarnings(warnings.length)}</summary>
                    <ul className="custom-acp-check-list">
                      {warnings.map((w) => (
                        <li key={w.id} className="custom-acp-check warn">
                          <strong>{w.title}</strong>
                          {w.reason && <p className="small">{w.reason}</p>}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {list.length === 0 && editingId === undefined && (
        <div className="custom-acp-empty">
          <p className="muted small">{m.empty}</p>
          <button type="button" className="primary" onClick={openAdd}>
            {m.addFirstButton}
          </button>
        </div>
      )}

      {editingId !== undefined && (
        <div className="custom-acp-form" aria-labelledby={`${formId}-heading`}>
          <h4 id={`${formId}-heading`}>{editingHarness ? m.editTitle(editingHarness.name) : m.addTitle}</h4>

          <label className="field">
            <span>{m.nameLabel}</span>
            <input
              type="text"
              value={draft.name}
              maxLength={CUSTOM_ACP_LIMITS.maxNameLength}
              placeholder={m.namePlaceholder}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
            />
          </label>

          <div className="custom-acp-grid">
            <label className="field">
              <span>{m.binLabel}</span>
              <input
                type="text"
                value={draft.bin}
                maxLength={CUSTOM_ACP_LIMITS.maxBinLength}
                placeholder={m.binPlaceholder}
                onChange={(e) => setDraft((d) => ({ ...d, bin: e.target.value }))}
              />
            </label>
            <label className="field">
              <span>{m.argsLabel}</span>
              <input
                type="text"
                value={draft.argsText}
                placeholder={m.argsPlaceholder}
                onChange={(e) => setDraft((d) => ({ ...d, argsText: e.target.value }))}
              />
            </label>
          </div>

          <fieldset className="field custom-acp-auth-field">
            <legend>{m.authLabel}</legend>
            <div className="segmented" role="radiogroup" aria-label={m.authLabel}>
              {(['own', 'backend'] as CustomAcpAuthMode[]).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  role="radio"
                  aria-checked={draft.authMode === mode}
                  className={draft.authMode === mode ? 'on' : ''}
                  onClick={() => setDraft((d) => ({ ...d, authMode: mode }))}
                >
                  {m.authModes[mode].label}
                </button>
              ))}
            </div>
            <p className="muted small">{m.authModes[draft.authMode].hint}</p>
          </fieldset>

          <div className="custom-acp-probe-actions">
            <button type="button" className="primary" disabled={probing || !draft.bin.trim()} onClick={() => void runProbe()}>
              {probing ? <Loading /> : freshProbe ? m.retestButton : m.testButton}
            </button>
            <button type="button" className="ghost" disabled={probing || saving} onClick={closeForm}>
              {t.common.cancel}
            </button>
          </div>

          {probeState && !freshProbe && <p className="small muted">{m.staleProbeHint}</p>}

          {freshProbe && grouped && (
            <div className={`custom-acp-result ${freshProbe.report.verdict}`} role="region" aria-live="polite">
              <div className="custom-acp-result-head">
                <strong>
                  {freshProbe.report.verdict === 'blocked'
                    ? m.verdictBlockedTitle
                    : freshProbe.report.verdict === 'warnings'
                      ? m.verdictWarningsTitle(grouped.warnings.length)
                      : m.verdictPassTitle}
                </strong>
                <p className="small">
                  {freshProbe.report.verdict === 'blocked'
                    ? m.verdictBlockedBody
                    : freshProbe.report.verdict === 'warnings'
                      ? m.verdictWarningsBody
                      : m.verdictPassBody}
                </p>
              </div>

              {grouped.blockers.length > 0 && (
                <div className="custom-acp-section">
                  <h5>{m.blockersHeading(grouped.blockers.length)}</h5>
                  <ul className="custom-acp-check-list">
                    {grouped.blockers.map((b) => (
                      <li key={b.id} className="custom-acp-check fail">
                        <div className="custom-acp-check-title">
                          <strong>{b.title}</strong>
                          <code className="custom-acp-check-id">{b.id}</code>
                        </div>
                        {b.reason && (
                          <p className="small">
                            <span className="custom-acp-field-label">{m.reasonLabel}</span> {b.reason}
                          </p>
                        )}
                        {b.suggestion && (
                          <p className="small custom-acp-suggestion">
                            <span className="custom-acp-field-label">{m.suggestionLabel}</span> {b.suggestion}
                          </p>
                        )}
                        {b.detail && <code className="custom-acp-detail">{b.detail}</code>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {grouped.warnings.length > 0 && (
                <div className="custom-acp-section">
                  <h5>{m.warningsHeading(grouped.warnings.length)}</h5>
                  <ul className="custom-acp-check-list">
                    {grouped.warnings.map((w) => (
                      <li key={w.id} className="custom-acp-check warn">
                        <div className="custom-acp-check-title">
                          <strong>{w.title}</strong>
                          <code className="custom-acp-check-id">{w.id}</code>
                        </div>
                        {w.reason && (
                          <p className="small">
                            <span className="custom-acp-field-label">{m.whyDesignDiffersLabel}</span> {w.reason}
                          </p>
                        )}
                        {w.suggestion && (
                          <p className="small custom-acp-suggestion">
                            <span className="custom-acp-field-label">{m.suggestionLabel}</span> {w.suggestion}
                          </p>
                        )}
                        {w.detail && <code className="custom-acp-detail">{w.detail}</code>}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {grouped.passed.length > 0 && (
                <details className="custom-acp-passed">
                  <summary className="small muted">{m.passedSummary(grouped.passed.length)}</summary>
                  <ul className="custom-acp-passed-list">
                    {grouped.passed.map((p) => (
                      <li key={p.id} className="small">
                        ✓ {p.title}
                      </li>
                    ))}
                  </ul>
                </details>
              )}

              {/* One-click email us report (prominent when blocked; also available when warnings exist) */}
              {emailPayload && freshProbe.report.verdict !== 'pass' && (
                <div className="custom-acp-email-box">
                  <p className="small muted">{freshProbe.report.verdict === 'blocked' ? m.emailBlockedPrompt : m.emailWarningsPrompt}</p>
                  <div className="custom-acp-email-actions">
                    <button
                      type="button"
                      className={freshProbe.report.verdict === 'blocked' ? 'primary' : 'ghost small-button'}
                      onClick={() => void openMail(emailPayload.mailto, 'mail')}
                    >
                      <MailIcon size={15} />
                      <span>{m.emailButton}</span>
                    </button>
                    <button type="button" className="ghost small-button" onClick={() => void openMail(emailPayload.gmail, 'gmail')}>
                      {t.report.gmail}
                    </button>
                    <CopyButton
                      className="ghost small-button"
                      label={t.report.copy}
                      title={t.report.copy}
                      icon={<CopyIcon size={14} />}
                      text={() => emailPayload.fullText}
                      onDone={(ok) => ok && setEmailSent('copied')}
                    />
                  </div>
                  {emailSent && (
                    <p className={emailSent === 'cutCopyFailed' ? 'small warn-text' : 'small muted'} role="status">
                      {t.report.sent[emailSent]}
                    </p>
                  )}
                </div>
              )}

              {freshProbe.report.verdict === 'warnings' && (
                <label className="check-row custom-acp-ack">
                  <input type="checkbox" checked={ackWarnings} onChange={(e) => setAckWarnings(e.target.checked)} />
                  <span>{m.acknowledgeLabel}</span>
                </label>
              )}
            </div>
          )}

          {freshProbe?.report.verdict !== 'blocked' && (freshProbe || (editingHarness && commandUnchangedOnEdit)) && (
            <div className="custom-acp-save-row">
              <button type="button" className="primary" disabled={!canSave} onClick={() => void saveHarness()}>
                {saving ? (
                  <Loading />
                ) : editingHarness ? (
                  t.common.save
                ) : freshProbe?.report.verdict === 'warnings' ? (
                  m.addWithWarningsButton
                ) : (
                  m.confirmAddButton
                )}
              </button>
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
      {notice && (
        <p className="muted small" role="status">
          {notice}
        </p>
      )}

      {removing && (
        <DialogShell
          title={m.removeTitle(removing.name)}
          portal
          onClose={() => setRemoving(null)}
          footer={(cancel) => (
            <>
              <button type="button" className="ghost" onClick={cancel}>
                {t.common.cancel}
              </button>
              <button type="button" className="primary danger" onClick={() => void confirmRemove()}>
                {m.removeConfirm}
              </button>
            </>
          )}
        >
          <p>{m.removeBody(removing.name)}</p>
        </DialogShell>
      )}
    </section>
  );
}

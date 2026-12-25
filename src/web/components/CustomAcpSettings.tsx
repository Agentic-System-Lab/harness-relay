import { useEffect, useId, useMemo, useState } from 'react';
import {
  CUSTOM_ACP_LIMITS,
  type AboutInfo,
  type CustomAcpAuthMode,
  type CustomAcpHarnessView,
  type CustomAcpProbeReport,
  type ProviderModels,
  type ProviderStatus,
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
import { scrollToSection, sectionId, settingsHref } from '../route';
import { isAppWindow } from '../update';
import { providerColor } from '../util';
import { CopyButton } from './CopyButton';
import { DialogShell } from './DialogShell';
import { CopyIcon, MailIcon, PauseIcon, PlayIcon, TrashIcon } from './icons';
import { Loading } from './Loading';
import { ModelPicker } from './ModelPicker';
import { SectionTitle } from './SectionTitle';

interface ProbeState {
  probeId: string;
  fingerprint: string;
  report: CustomAcpProbeReport;
}

let cachedAboutPromise: Promise<AboutInfo | null> | undefined;
function loadAboutOnce(): Promise<AboutInfo | null> {
  if (!cachedAboutPromise) {
    cachedAboutPromise = api.about().catch(() => null);
  }
  return cachedAboutPromise;
}

function useAboutInfo(): AboutInfo | null | undefined {
  const [about, setAbout] = useState<AboutInfo | null>();
  useEffect(() => {
    let live = true;
    void loadAboutOnce().then((a) => {
      if (live) setAbout(a);
    });
    return () => {
      live = false;
    };
  }, []);
  return about;
}

/**
 * Shared probe + diagnostics + save form used both when connecting a new custom ACP harness
 * (`CustomAcpSettings`) and when editing / re-checking a connected harness inside its member card
 * (`CustomAcpMemberCard`).
 */
function CustomAcpProbeForm({
  editingHarness,
  draft,
  setDraft,
  probeState,
  setProbeState,
  ackWarnings,
  setAckWarnings,
  probing,
  saving,
  error,
  onProbe,
  onSave,
  onCancel,
  extraActions,
  about,
}: {
  editingHarness?: CustomAcpHarnessView;
  draft: CustomAcpDraft;
  setDraft: React.Dispatch<React.SetStateAction<CustomAcpDraft>>;
  probeState: ProbeState | null;
  setProbeState: React.Dispatch<React.SetStateAction<ProbeState | null>>;
  ackWarnings: boolean;
  setAckWarnings: React.Dispatch<React.SetStateAction<boolean>>;
  probing: boolean;
  saving: boolean;
  error: string;
  onProbe: () => Promise<void>;
  onSave: () => Promise<void>;
  onCancel?: () => void;
  extraActions?: React.ReactNode;
  about: AboutInfo | null | undefined;
}) {
  const { t, lang } = useI18n();
  const m = t.settings.customAcp;
  const formId = useId();
  const [emailSent, setEmailSent] = useState<Sent>();

  const currentFingerprint = customAcpDraftFingerprint(draft);
  const freshProbe = probeState && probeState.fingerprint === currentFingerprint ? probeState : null;
  const commandUnchangedOnEdit = Boolean(
    editingHarness &&
    currentFingerprint ===
      customAcpDraftFingerprint({
        bin: editingHarness.bin,
        argsText: formatArgsInput(editingHarness.args),
        authMode: editingHarness.authMode,
      }),
  );
  const nameChangedOnEdit = Boolean(editingHarness && draft.name.trim() !== editingHarness.name);

  useEffect(() => {
    setEmailSent(undefined);
  }, [freshProbe?.probeId]);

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
    ((editingHarness && commandUnchangedOnEdit && !freshProbe && nameChangedOnEdit) ||
      (freshProbe !== null && (freshProbe.report.verdict === 'pass' || (freshProbe.report.verdict === 'warnings' && ackWarnings))));

  const showSaveRow = freshProbe?.report.verdict !== 'blocked' && Boolean(freshProbe || (editingHarness && commandUnchangedOnEdit));

  return (
    <div className="custom-acp-form" aria-labelledby={editingHarness ? undefined : `${formId}-heading`}>
      {!editingHarness && <h4 id={`${formId}-heading`}>{m.addTitle}</h4>}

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
            spellCheck={false}
            onChange={(e) => setDraft((d) => ({ ...d, bin: e.target.value }))}
          />
        </label>
        <label className="field">
          <span>{m.argsLabel}</span>
          <input
            type="text"
            value={draft.argsText}
            placeholder={m.argsPlaceholder}
            spellCheck={false}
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
        <button
          type="button"
          className={!editingHarness || !commandUnchangedOnEdit ? 'primary' : 'ghost'}
          disabled={probing || !draft.bin.trim()}
          onClick={() => void onProbe()}
        >
          {probing ? <Loading /> : freshProbe ? m.retestButton : editingHarness && commandUnchangedOnEdit ? m.recheck : m.testButton}
        </button>
        {onCancel && (
          <button type="button" className="ghost" disabled={probing || saving} onClick={onCancel}>
            {t.common.cancel}
          </button>
        )}
        {extraActions}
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

      {showSaveRow && (
        <div className="custom-acp-save-row">
          <button
            type="button"
            className={editingHarness && !freshProbe ? 'ghost' : 'primary'}
            disabled={!canSave}
            onClick={() => void onSave()}
          >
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

      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * Individual member card for a connected custom ACP harness (`acp:<slug>`), rendered inside
 * Settings → Members `.provider-list` with the exact same card layout, header, status pill,
 * pause/resume control, default model & effort picker, and collapsible executable/connection
 * section as Harness Relay's built-in member cards (`ProviderCard` / `OpenAgentCard`).
 */
export function CustomAcpMemberCard({
  hidden,
  harness,
  status,
  catalog,
  pauseBusy,
  onTogglePause,
  onHarnesses,
  onChanged,
  onDefaults,
}: {
  hidden?: boolean;
  harness: CustomAcpHarnessView;
  status?: ProviderStatus;
  catalog?: ProviderModels;
  pauseBusy: boolean;
  onTogglePause: (nextPaused: boolean) => Promise<void>;
  onHarnesses?: (harnesses: CustomAcpHarnessView[]) => void;
  onChanged: () => void;
  onDefaults: () => Promise<void>;
}) {
  const { t } = useI18n();
  const m = t.settings.customAcp;
  const o = t.settings.open;
  const about = useAboutInfo();

  const isPaused = Boolean(status?.paused ?? harness.paused);
  const { warnings } = useMemo(() => groupCustomAcpChecks(harness.probe.checks), [harness.probe.checks]);
  const caps = harness.probe.capabilities;
  const cmd = [harness.bin, ...harness.args].join(' ');
  const canPause = isPaused || Boolean(status?.installed && status.auth.loggedIn);

  // Default model & effort state (mirrors OpenAgentCard / AccountDefaults).
  const savedModel = harness.defaultModel ?? '';
  const savedEffort = harness.defaultEffort ?? '';
  const [model, setModel] = useState(savedModel);
  const [effort, setEffort] = useState(savedEffort);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [defaultsNote, setDefaultsNote] = useState<{ text: string; error?: boolean }>({ text: '' });

  useEffect(() => {
    setModel(savedModel);
    setEffort(savedEffort);
  }, [savedModel, savedEffort]);

  // Executable & ACP connection edit / re-check state.
  const savedArgsText = formatArgsInput(harness.args);
  const [connOpen, setConnOpen] = useState(false);
  const [draft, setDraft] = useState<CustomAcpDraft>(() => ({
    name: harness.name,
    bin: harness.bin,
    argsText: savedArgsText,
    authMode: harness.authMode,
  }));
  const [probeState, setProbeState] = useState<ProbeState | null>(null);
  const [ackWarnings, setAckWarnings] = useState(false);
  const [probing, setProbing] = useState(false);
  const [savingConn, setSavingConn] = useState(false);
  const [connError, setConnError] = useState('');
  const [note, setNote] = useState('');
  const [removing, setRemoving] = useState(false);

  useEffect(() => {
    setDraft({
      name: harness.name,
      bin: harness.bin,
      argsText: savedArgsText,
      authMode: harness.authMode,
    });
  }, [harness.name, harness.bin, savedArgsText, harness.authMode]);

  const problemText = (code: ReturnType<typeof customAcpDraftProblem>): string => {
    if (!code) return '';
    if (code === 'nameTooLong') return m.validation.nameTooLong(CUSTOM_ACP_LIMITS.maxNameLength);
    if (code === 'binTooLong') return m.validation.binTooLong(CUSTOM_ACP_LIMITS.maxBinLength);
    if (code === 'tooManyArgs') return m.validation.tooManyArgs(CUSTOM_ACP_LIMITS.maxArgs);
    return m.validation[code];
  };

  // Status pill matching built-in OpenAgentCard / ProviderCard semantics.
  const pill = (() => {
    const p = t.settings.pill;
    if (!status) return { text: p.checking, cls: '' };
    if (!status.installed) return { text: p.notInstalled, cls: 'off' };
    if (isPaused) return { text: p.paused, cls: 'paused' };
    if (!status.auth.loggedIn) return { text: p.openNotReady, cls: 'warn' };
    if (warnings.length > 0) return { text: m.statusWarnings(warnings.length), cls: 'warn' };
    return { text: m.statusReady, cls: 'ok' };
  })();

  const detailText =
    status?.installed && status.auth.detail && status.auth.detail.toLowerCase() !== harness.name.toLowerCase()
      ? status.auth.detail
      : undefined;

  const saveDefaults = async () => {
    setSavingDefaults(true);
    setDefaultsNote({ text: '' });
    try {
      const res = await api.customAcpUpdate(harness.id, { defaultModel: model, defaultEffort: effort });
      onHarnesses?.(res.harnesses);
      await onDefaults();
      setDefaultsNote({ text: t.settings.saved });
    } catch (e) {
      setDefaultsNote({ text: (e as Error).message, error: true });
    } finally {
      setSavingDefaults(false);
    }
  };

  const runProbe = async () => {
    const problem = customAcpDraftProblem(draft, false);
    if (problem) {
      setConnError(problemText(problem));
      return;
    }
    setProbing(true);
    setConnError('');
    setNote('');
    setAckWarnings(false);
    try {
      const args = parseArgsInput(draft.argsText);
      const fp = customAcpDraftFingerprint(draft);
      const unchanged =
        fp ===
        customAcpDraftFingerprint({
          bin: harness.bin,
          argsText: formatArgsInput(harness.args),
          authMode: harness.authMode,
        });
      const res = await api.customAcpProbe({
        name: draft.name.trim() || harness.name,
        bin: draft.bin.trim(),
        args,
        authMode: draft.authMode,
      });
      // Quick re-check on unchanged command: auto-save when compatible and no unseen warnings appeared.
      if (unchanged && res.report.verdict !== 'blocked') {
        const oldWarnIds = new Set(harness.probe.checks.filter((c) => c.status === 'warn').map((c) => c.id));
        const newWarnIds = res.report.checks.filter((c) => c.status === 'warn').map((c) => c.id);
        const hasUnseen =
          res.report.verdict === 'warnings' && (!harness.warningsAcknowledged || newWarnIds.some((id) => !oldWarnIds.has(id)));
        if (!hasUnseen) {
          await api.customAcpUpdate(harness.id, {
            probeId: res.probeId,
            acknowledgeWarnings: res.report.verdict === 'warnings' ? harness.warningsAcknowledged : false,
          });
          setProbeState(null);
          setNote(m.rechecked(harness.name));
          onChanged();
          return;
        }
      }
      setProbeState({ probeId: res.probeId, fingerprint: fp, report: res.report });
      if (res.report.verdict === 'blocked' && unchanged) {
        setConnError(m.recheckBlocked(harness.name));
      }
    } catch (e) {
      setConnError((e as Error).message);
    } finally {
      setProbing(false);
    }
  };

  const saveConn = async () => {
    const problem = customAcpDraftProblem(draft, true);
    if (problem) {
      setConnError(problemText(problem));
      return;
    }
    const fp = customAcpDraftFingerprint(draft);
    const freshProbe = probeState && probeState.fingerprint === fp ? probeState : null;
    if (freshProbe?.report.verdict === 'blocked') {
      setConnError(m.blockedSummary);
      return;
    }
    if (freshProbe?.report.verdict === 'warnings' && !ackWarnings) {
      setConnError(m.ackRequired);
      return;
    }
    setSavingConn(true);
    setConnError('');
    setNote('');
    try {
      const args = parseArgsInput(draft.argsText);
      const res = await api.customAcpUpdate(harness.id, {
        name: draft.name.trim(),
        bin: draft.bin.trim(),
        args,
        authMode: draft.authMode,
        ...(freshProbe ? { probeId: freshProbe.probeId } : {}),
        ...(ackWarnings ? { acknowledgeWarnings: true } : {}),
      });
      setProbeState(null);
      setAckWarnings(false);
      setNote(m.updated(res.harness.name));
      onChanged();
    } catch (e) {
      setConnError((e as ApiError).message);
    } finally {
      setSavingConn(false);
    }
  };

  const confirmRemove = async () => {
    setRemoving(false);
    setConnError('');
    try {
      await api.customAcpDelete(harness.id);
      onChanged();
    } catch (e) {
      setConnError((e as Error).message);
    }
  };

  return (
    <section
      className={`card provider-card custom-acp-member-card${isPaused ? ' paused' : ''}`}
      id={sectionId(harness.provider)}
      hidden={hidden}
      style={{ ['--accent' as string]: providerColor(harness.provider) }}
    >
      <header className="provider-head">
        <span className="provider-swatch" />
        <SectionTitle section={harness.provider}>{harness.name}</SectionTitle>
        <span className={`pill ${pill.cls}`}>{pill.text}</span>
        {(status?.version || detailText) && (
          <span className="muted small">
            {status?.version && `v${status.version}`}
            {status?.version && detailText && ' · '}
            {detailText}
          </span>
        )}
        {canPause && (
          <div className="provider-head-actions">
            <button
              type="button"
              className="ghost small-button member-pause-btn"
              disabled={pauseBusy || probing || savingConn}
              aria-label={isPaused ? t.settings.assistants.resumeMember(harness.name) : t.settings.assistants.pauseMember(harness.name)}
              title={isPaused ? t.settings.assistants.resumeMember(harness.name) : t.settings.assistants.pauseMember(harness.name)}
              onClick={() => void onTogglePause(!isPaused)}
            >
              {isPaused ? <PlayIcon size={13} /> : <PauseIcon size={13} />}
              <span>{isPaused ? t.settings.assistants.resume : t.settings.assistants.pause}</span>
            </button>
          </div>
        )}
      </header>
      {isPaused && <p className="muted small paused-member-note">{t.settings.assistants.pausedHint}</p>}

      {status && !status.installed && <p className="warn-line">{m.binMissing(harness.bin)}</p>}

      {harness.authMode === 'backend' ? (
        <p className="muted small">
          {m.backendIntro(harness.name)}{' '}
          <a href={settingsHref('backends')} onClick={() => scrollToSection('backends')}>
            {o.goBackends}
          </a>
        </p>
      ) : (
        <p className="muted small">{m.authModes.own.hint}</p>
      )}
      <p className="muted small">{o.sandbox}</p>

      <div className="custom-acp-caps">
        <span className="tag">{harness.authMode === 'backend' ? m.authBadge.backend : m.authBadge.own}</span>
        {caps.sandboxOk && <span className="tag">{m.capBadge.sandbox}</span>}
        {(caps.sessionResume || caps.loadSession) && <span className="tag">{m.capBadge.resume}</span>}
        {caps.modelVia !== 'none' && <span className="tag">{m.capBadge.models}</span>}
        {caps.mcpHttp && <span className="tag">{m.capBadge.mcpHttp}</span>}
        {caps.imagePrompt && <span className="tag">{m.capBadge.images}</span>}
      </div>

      {warnings.length > 0 && (
        <details className="sub custom-acp-saved-warnings">
          <summary className="warn-text">{m.viewWarnings(warnings.length)}</summary>
          <div className="sub-body">
            <ul className="custom-acp-check-list">
              {warnings.map((w) => (
                <li key={w.id} className="custom-acp-check warn">
                  <strong>{w.title}</strong>
                  {w.reason && <p className="small">{w.reason}</p>}
                  {w.suggestion && (
                    <p className="small custom-acp-suggestion">
                      <span className="custom-acp-field-label">{m.suggestionLabel}</span> {w.suggestion}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        </details>
      )}

      <details className="sub">
        <summary>
          {t.settings.defaults}
          {(savedModel || savedEffort) && ` (${[savedModel, savedEffort && t.effortLabel(savedEffort)].filter(Boolean).join(' · ')})`}
        </summary>
        <div className="sub-body">
          <p className="muted small">{t.settings.defaultsHint(harness.name)}</p>
          <ModelPicker
            key={`${savedModel}|${catalog?.models.length ?? 0}`}
            catalog={catalog}
            model={model}
            effort={effort}
            inheritedModel={catalog?.cliDefaultModel ?? ''}
            onChange={(v) => {
              setModel(v.model);
              setEffort(v.effort);
              setDefaultsNote({ text: '' });
            }}
            inheritModelLabel={
              catalog?.cliDefaultModel
                ? t.settings.cliDefault(catalog.cliDefaultModel)
                : harness.authMode === 'backend' && catalog
                  ? o.noCliDefault
                  : t.settings.cliDefault(t.settings.unknown)
            }
            inheritEffortLabel={() =>
              t.settings.cliDefault(catalog?.cliDefaultEffort ? t.effortLabel(catalog.cliDefaultEffort) : t.settings.unknown)
            }
          />
          <div className="button-row">
            <button
              type="button"
              className="ghost"
              onClick={() => void saveDefaults()}
              disabled={savingDefaults || (model === savedModel && effort === savedEffort)}
            >
              {t.common.save}
            </button>
          </div>
          {defaultsNote.text && <p className={defaultsNote.error ? 'error-line' : 'muted small'}>{defaultsNote.text}</p>}
        </div>
      </details>

      <details
        className="sub custom-acp-conn-details"
        open={connOpen}
        onToggle={(e) => setConnOpen((e.currentTarget as HTMLDetailsElement).open)}
      >
        <summary>
          {m.connectionSection} ({cmd})
        </summary>
        <div className="sub-body">
          <CustomAcpProbeForm
            editingHarness={harness}
            draft={draft}
            setDraft={setDraft}
            probeState={probeState}
            setProbeState={setProbeState}
            ackWarnings={ackWarnings}
            setAckWarnings={setAckWarnings}
            probing={probing}
            saving={savingConn}
            error={connError}
            onProbe={runProbe}
            onSave={saveConn}
            about={about}
            extraActions={
              <button
                type="button"
                className="ghost danger custom-acp-remove-btn"
                aria-label={m.removeLabel(harness.name)}
                title={m.removeLabel(harness.name)}
                disabled={probing || savingConn}
                onClick={() => setRemoving(true)}
              >
                <TrashIcon size={15} />
                <span>{m.removeConfirm}</span>
              </button>
            }
          />
        </div>
      </details>

      {note && (
        <p className="muted small" role="status">
          {note}
        </p>
      )}

      {removing && (
        <DialogShell
          title={m.removeTitle(harness.name)}
          portal
          onClose={() => setRemoving(false)}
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
          <p>{m.removeBody(harness.name)}</p>
        </DialogShell>
      )}
    </section>
  );
}

/**
 * Settings → Members → Custom ACP harnesses:
 * Lets users connect a new ACP-compatible coding-agent CLI with automated protocol & safety checks.
 * Connected harnesses appear individually in `.provider-list` as `CustomAcpMemberCard`s matching
 * built-in members.
 */
export function CustomAcpSettings({
  harnesses,
  onChanged,
}: {
  harnesses: CustomAcpHarnessView[];
  onChanged: (added?: CustomAcpHarnessView) => void;
}) {
  const { t } = useI18n();
  const m = t.settings.customAcp;
  const about = useAboutInfo();

  const [formOpen, setFormOpen] = useState(false);
  const [draft, setDraft] = useState<CustomAcpDraft>(EMPTY_CUSTOM_ACP_DRAFT);
  const [probing, setProbing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [probeState, setProbeState] = useState<ProbeState | null>(null);
  const [ackWarnings, setAckWarnings] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const openAdd = () => {
    setFormOpen(true);
    setDraft(EMPTY_CUSTOM_ACP_DRAFT);
    setProbeState(null);
    setAckWarnings(false);
    setError('');
    setNotice('');
  };

  const closeForm = () => {
    setFormOpen(false);
    setProbeState(null);
    setAckWarnings(false);
    setError('');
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
    const freshProbe = probeState && probeState.fingerprint === customAcpDraftFingerprint(draft) ? probeState : null;
    if (!freshProbe) {
      setError(m.checkFirst);
      return;
    }
    if (freshProbe.report.verdict === 'blocked') {
      setError(m.blockedSummary);
      return;
    }
    if (freshProbe.report.verdict === 'warnings' && !ackWarnings) {
      setError(m.ackRequired);
      return;
    }
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const args = parseArgsInput(draft.argsText);
      const res = await api.customAcpCreate({
        name: draft.name.trim(),
        bin: draft.bin.trim(),
        args,
        authMode: draft.authMode,
        probeId: freshProbe.probeId,
        acknowledgeWarnings: ackWarnings,
      });
      setNotice(m.added(res.harness.name));
      closeForm();
      onChanged(res.harness);
    } catch (e) {
      setError((e as ApiError).message);
    } finally {
      setSaving(false);
    }
  };

  const atLimit = harnesses.length >= CUSTOM_ACP_LIMITS.maxHarnesses;

  return (
    <section className="card custom-acp-card" id={sectionId('custom-acp')}>
      <div className="custom-acp-head">
        <div>
          <SectionTitle section="custom-acp">{m.title}</SectionTitle>
          <p className="muted small">{m.hint}</p>
        </div>
      </div>

      {!formOpen && (
        <div className="custom-acp-empty">
          <p className="muted small">{atLimit ? m.maxReached(CUSTOM_ACP_LIMITS.maxHarnesses) : m.empty}</p>
          {!atLimit && (
            <button type="button" className="primary" onClick={openAdd}>
              {harnesses.length === 0 ? m.addFirstButton : m.addButton}
            </button>
          )}
        </div>
      )}

      {formOpen && (
        <CustomAcpProbeForm
          draft={draft}
          setDraft={setDraft}
          probeState={probeState}
          setProbeState={setProbeState}
          ackWarnings={ackWarnings}
          setAckWarnings={setAckWarnings}
          probing={probing}
          saving={saving}
          error={error}
          onProbe={runProbe}
          onSave={saveHarness}
          onCancel={closeForm}
          about={about}
        />
      )}

      {notice && (
        <p className="muted small" role="status">
          {notice}
        </p>
      )}
    </section>
  );
}

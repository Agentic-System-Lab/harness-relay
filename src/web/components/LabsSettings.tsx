import { useEffect, useState } from 'react';
import {
  DECISION_BACKENDS,
  DECISION_GATES,
  DECISION_MODEL_PRESETS,
  LAB_MODES,
  PROACTIVE_DELIVERIES,
  PROACTIVE_MODES,
  PROVIDER_LABEL,
  type DecisionPresetId,
  type DecisionSetupStatus,
  type LabMode,
  type LabsView,
  type ModelBackendsView,
  type ProactiveRuntimeStatus,
  type ProviderModels,
  type ProviderStatus,
} from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import {
  decisionChanged,
  decisionDraft,
  decisionFormFrom,
  labChanged,
  labChoice,
  labCliAccounts,
  labCliModels,
  labConnections,
  labDraft,
  labEnvName,
  labMissingAccount,
  labModelSuggestions,
  labSourceKey,
  labSourceOf,
  type DecisionFormState,
  type LabSource,
} from '../labs';
import {
  isCloudModelId,
  proactiveChanged,
  proactiveDraft,
  proactiveFormFrom,
  visionModelChoices,
  type ProactiveFormState,
} from '../proactive';
import { sectionId } from '../route';
import { accountName } from '../util';
import { SectionTitle } from './SectionTitle';
import { LibraryCategory } from './ToolsSettings';

/**
 * Settings → Advanced → Labs: experimental features, each off until the user turns it on,
 * presented as collapsible rows like the Tool library (`LibraryCategory`).
 */
export function LabsCard({ providers = [], catalog = [] }: { providers?: ProviderStatus[]; catalog?: ProviderModels[] }) {
  const t = useT();
  const l = t.labs;
  const [view, setView] = useState<LabsView>();
  const [backends, setBackends] = useState<ModelBackendsView>();
  const [mode, setMode] = useState<LabMode>('off');
  const [source, setSource] = useState<LabSource>({ kind: 'connection' });
  const [model, setModel] = useState('');
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const [busy, setBusy] = useState(false);

  const [decision, setDecision] = useState<DecisionFormState>(() => decisionFormFrom(undefined));
  const [confidenceText, setConfidenceText] = useState(() => String(decisionFormFrom(undefined).minConfidence));
  const [decisionNote, setDecisionNote] = useState<{ text: string; error?: boolean }>();
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [setupStatus, setSetupStatus] = useState<DecisionSetupStatus>({ status: 'idle' });
  const [testing, setTesting] = useState(false);

  const [proactive, setProactive] = useState<ProactiveFormState>(() => proactiveFormFrom(undefined));
  const [proactiveStatus, setProactiveStatus] = useState<ProactiveRuntimeStatus>();
  const [proactiveBusy, setProactiveBusy] = useState(false);
  const [proactiveNote, setProactiveNote] = useState<{ text: string; error?: boolean }>();

  const show = (v: LabsView, recommendedId?: DecisionPresetId) => {
    setView(v);
    setMode(v.mode);
    const choice = labChoice(v.rlmModel);
    setSource(choice.source);
    setModel(choice.model);
    const nextDec = decisionFormFrom(v.decision, recommendedId ?? setupStatus.hardware?.recommendedPresetId);
    setDecision(nextDec);
    setConfidenceText(String(nextDec.minConfidence));
    setProactive(proactiveFormFrom(v.proactive));
    if (v.proactiveStatus) setProactiveStatus(v.proactiveStatus);
  };

  useEffect(() => {
    Promise.all([api.labs(), api.decisionSetupStatus().catch((): DecisionSetupStatus => ({ status: 'idle' }))]).then(
      ([labs, setup]) => {
        setSetupStatus(setup);
        setView(labs);
        setMode(labs.mode);
        const choice = labChoice(labs.rlmModel);
        setSource(choice.source);
        setModel(choice.model);
        const nextDec = decisionFormFrom(labs.decision, setup.hardware?.recommendedPresetId);
        setDecision(nextDec);
        setConfidenceText(String(nextDec.minConfidence));
        setProactive(proactiveFormFrom(labs.proactive));
        if (labs.proactiveStatus) setProactiveStatus(labs.proactiveStatus);
      },
      (e: Error) => setNote({ text: e.message, error: true }),
    );
    api.backends().then(setBackends, () => undefined);
  }, []);

  // Poll setup status while one-click local install / server startup is running.
  useEffect(() => {
    if (setupStatus.status !== 'installing' && setupStatus.status !== 'starting') return;
    const timer = window.setInterval(() => {
      api
        .decisionSetupStatus()
        .then((next) => {
          setSetupStatus(next);
          if (next.status === 'ready') {
            api.labs().then(show, () => undefined);
            setDecisionNote({ text: next.message ?? l.decision.saved });
          } else if (next.status === 'error') {
            setDecisionNote({ text: next.error ?? 'Setup failed', error: true });
          }
        })
        .catch(() => undefined);
    }, 600);
    return () => window.clearInterval(timer);
  }, [setupStatus.status, l.decision.saved]);

  const connections = labConnections(backends);
  const accounts = labCliAccounts(providers);
  const draft = labDraft(mode, model, connections, source);
  const changed = draft.settings ? labChanged(view, draft.settings) : mode !== view?.mode || model !== (view?.rlmModel ?? '');
  const cli = source.kind === 'cli' ? source : undefined;
  const cliAccount = cli && accounts.find((a) => a.provider === cli.provider && a.account === cli.account);
  const sourceKey = labSourceKey(source);

  const decDraft = decisionDraft(decision);
  const decChanged = decDraft.settings
    ? decisionChanged(view?.decision, decDraft.settings)
    : decision.backend !== (view?.decision?.backend ?? 'off');
  const recommendedPresetId: DecisionPresetId = setupStatus.hardware?.recommendedPresetId ?? 'laya-auto';
  const selectedPreset = decision.presetId !== 'custom' ? DECISION_MODEL_PRESETS.find((p) => p.id === decision.presetId) : undefined;
  const setupRunning = setupStatus.status === 'installing' || setupStatus.status === 'starting';

  const save = async () => {
    if (!draft.settings) return;
    setBusy(true);
    setNote(undefined);
    try {
      show(await api.updateLabs(draft.settings));
      setNote({ text: l.saved });
    } catch (e) {
      setNote({ text: (e as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  };

  const saveDecision = async () => {
    if (!view || !decDraft.settings) return;
    setDecisionBusy(true);
    setDecisionNote(undefined);
    try {
      show(await api.updateLabs({ decision: decDraft.settings }));
      void api.decisionSetupStatus().then(setSetupStatus, () => undefined);
      setDecisionNote({ text: l.decision.saved });
    } catch (e) {
      setDecisionNote({ text: (e as Error).message, error: true });
    } finally {
      setDecisionBusy(false);
    }
  };

  const runSetup = async () => {
    if (!selectedPreset) return;
    setDecisionNote(undefined);
    try {
      const next = await api.setupDecisionModel(selectedPreset.id);
      setSetupStatus(next);
    } catch (e) {
      setDecisionNote({ text: (e as Error).message, error: true });
    }
  };

  const stopSetup = async () => {
    try {
      setSetupStatus(await api.stopDecisionSetup());
    } catch (e) {
      setDecisionNote({ text: (e as Error).message, error: true });
    }
  };

  const removeModel = async (name: string) => {
    if (!window.confirm(l.decision.deleteModelConfirm(name))) return;
    setDecisionBusy(true);
    setDecisionNote(undefined);
    try {
      const res = await api.deleteDecisionModel(name);
      setSetupStatus(res.status);
      show(res.labs, res.status.hardware?.recommendedPresetId);
    } catch (e) {
      setDecisionNote({ text: (e as Error).message, error: true });
    } finally {
      setDecisionBusy(false);
    }
  };

  const uninstallRuntime = async () => {
    if (!window.confirm(l.decision.uninstallConfirm)) return;
    setDecisionBusy(true);
    setDecisionNote(undefined);
    try {
      const res = await api.uninstallDecisionRuntime();
      setSetupStatus(res.status);
      show(res.labs, res.status.hardware?.recommendedPresetId);
      setDecisionNote({ text: l.decision.uninstallDone });
    } catch (e) {
      setDecisionNote({ text: (e as Error).message, error: true });
    } finally {
      setDecisionBusy(false);
    }
  };

  const testConnection = async () => {
    if (!decDraft.settings || decDraft.settings.backend !== 'systemone') return;
    setTesting(true);
    setDecisionNote(undefined);
    try {
      const res = await api.testDecisionModel(decDraft.settings);
      if (res.ok) setDecisionNote({ text: l.decision.testOk(res.latencyMs) });
      else setDecisionNote({ text: l.decision.testFail(res.error), error: true });
    } catch (e) {
      setDecisionNote({ text: l.decision.testFail((e as Error).message), error: true });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section className="card labs-card" id={sectionId('labs')} aria-label={l.title}>
      <SectionTitle section="labs">{l.title}</SectionTitle>
      <p className="muted small">{l.hint}</p>

      <div className="library-categories">
        <LibraryCategory id="labs-tools" title={l.tools.title} hint={l.tools.summary}>
          <p className="muted small">
            {l.tools.hint}{' '}
            <a href={l.tools.docsUrl} target="_blank" rel="noreferrer">
              {l.tools.docsLabel}
            </a>
          </p>
          {view?.unavailable && <p className="warn-line">{l.unavailable(view.unavailable)}</p>}
          {view?.source === 'env' && <p className="muted small">{l.fromEnv(labEnvName(view))}</p>}

          <fieldset className="labs-options" disabled={!view || busy}>
            <legend className="visually-hidden">{l.tools.title}</legend>
            {LAB_MODES.map((m) => {
              const info = l.modes[m];
              return (
                <label key={m} className={`labs-option${mode === m ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="labs-mode"
                    value={m}
                    checked={mode === m}
                    onChange={() => setMode(m)}
                    aria-labelledby={`labs-${m}-title`}
                    aria-describedby={`labs-${m}-body`}
                  />
                  <span className="labs-option-title" id={`labs-${m}-title`}>
                    {info.title}
                  </span>
                  <span className="labs-option-body" id={`labs-${m}-body`}>
                    <span className="small">{info.what}</span>
                    {'good' in info && (
                      <span className="labs-tradeoffs">
                        <span>
                          <strong className="small">{l.goodFor}</strong>
                          <ul className="small">
                            {info.good.map((g) => (
                              <li key={g}>{g}</li>
                            ))}
                          </ul>
                        </span>
                        <span>
                          <strong className="small">{l.tradeoffs}</strong>
                          <ul className="small">
                            {info.costs.map((c) => (
                              <li key={c}>{c}</li>
                            ))}
                          </ul>
                        </span>
                      </span>
                    )}
                  </span>
                </label>
              );
            })}
          </fieldset>

          {mode === 'rlm' && (
            <div className="labs-model">
              <label htmlFor="labs-source" className="small">
                {l.modes.rlm.source}
              </label>
              <select
                id="labs-source"
                value={sourceKey}
                onChange={(e) => {
                  const next = labSourceOf(e.target.value);
                  if (labSourceKey(next) === sourceKey) return;
                  setSource(next);
                  setModel('');
                }}
              >
                <option value="connection">{l.modes.rlm.sourceConnection}</option>
                {accounts.map((a) => (
                  <option
                    key={`${a.provider}:${a.account}`}
                    value={labSourceKey({ kind: 'cli', provider: a.provider, account: a.account })}
                  >
                    {l.modes.rlm.sourceCli(
                      PROVIDER_LABEL[a.provider],
                      accounts.filter((x) => x.provider === a.provider).length > 1 ? accountName({ id: a.account, label: a.label }, t) : '',
                    ) + (a.usable ? '' : ` ${l.modes.rlm.notSignedIn}`)}
                  </option>
                ))}
                {cli && labMissingAccount(source, accounts) && (
                  <option value={sourceKey}>{l.modes.rlm.sourceCli(PROVIDER_LABEL[cli.provider], cli.account)}</option>
                )}
              </select>
              <label htmlFor="labs-model" className="small">
                {l.modes.rlm.model}
              </label>
              <input
                id="labs-model"
                list="labs-model-suggestions"
                value={model}
                placeholder={cli ? l.modes.rlm.cliDefault : 'anthropic/claude-haiku-5-5'}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setModel(e.target.value)}
              />
              <datalist id="labs-model-suggestions">
                {(cli ? labCliModels(catalog, source) : labModelSuggestions(backends)).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              {cli ? (
                <>
                  <p className="muted small">{l.modes.rlm.cliHint(PROVIDER_LABEL[cli.provider])}</p>
                  {cliAccount && !cliAccount.usable && <p className="warn-line">{l.modes.rlm.cliNotReady(PROVIDER_LABEL[cli.provider])}</p>}
                </>
              ) : (
                <p className="muted small">{connections.length ? l.modes.rlm.modelHint : l.modes.rlm.noConnections}</p>
              )}
              {model.trim() && draft.problem && <p className="error-line">{l.problems[draft.problem]}</p>}
            </div>
          )}

          <div className="button-row end">
            <button className="primary" onClick={() => void save()} disabled={!view || busy || !draft.settings || !changed}>
              {t.common.save}
            </button>
          </div>
          {note && <p className={note.error ? 'error-line' : 'muted small'}>{note.text}</p>}
        </LibraryCategory>

        <LibraryCategory id="labs-decision" title={l.decision.title} hint={l.decision.summary}>
          <p className="muted small">
            {l.decision.hint}{' '}
            <a href={l.decision.docsUrl} target="_blank" rel="noreferrer">
              {l.decision.docsLabel}
            </a>
          </p>

          <fieldset className="labs-options" disabled={!view || decisionBusy}>
            <legend className="visually-hidden">{l.decision.title}</legend>
            {DECISION_BACKENDS.map((b) => {
              const info = l.decision.backends[b];
              return (
                <label key={b} className={`labs-option${decision.backend === b ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="labs-decision-backend"
                    value={b}
                    checked={decision.backend === b}
                    onChange={() => setDecision((prev) => ({ ...prev, backend: b }))}
                    aria-labelledby={`labs-decision-${b}-title`}
                    aria-describedby={`labs-decision-${b}-body`}
                  />
                  <span className="labs-option-title" id={`labs-decision-${b}-title`}>
                    {info.title}
                  </span>
                  <span className="labs-option-body" id={`labs-decision-${b}-body`}>
                    <span className="small">{info.what}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {decision.backend === 'systemone' && (
            <div className="labs-model">
              <label htmlFor="labs-decision-preset" className="small">
                {l.decision.presetLabel}
              </label>
              <select
                id="labs-decision-preset"
                value={decision.presetId}
                disabled={setupRunning}
                onChange={(e) => {
                  const nextId = e.target.value as DecisionPresetId | 'custom';
                  const preset = DECISION_MODEL_PRESETS.find((p) => p.id === nextId);
                  setDecision((prev) => ({
                    ...prev,
                    presetId: nextId,
                    ...(preset
                      ? {
                          systemoneModel: preset.repo,
                          url: view?.decision?.presetId === nextId ? (view.decision.url ?? '') : '',
                        }
                      : {}),
                  }));
                }}
              >
                {DECISION_MODEL_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.id === recommendedPresetId ? ` — ${l.decision.presetRecommended}` : ''}
                  </option>
                ))}
                <option value="custom">{l.decision.presetCustom}</option>
              </select>

              {selectedPreset &&
                (() => {
                  const installed = setupStatus.installedModels ?? [];
                  const modelDownloaded = installed.some(
                    (m) => m.name === selectedPreset.repo || m.name === `${selectedPreset.repo}:latest`,
                  );
                  const presetReady = setupStatus.status === 'ready' && setupStatus.presetId === selectedPreset.id;
                  const actionLabel = setupRunning
                    ? l.decision.setupBusy
                    : modelDownloaded
                      ? setupStatus.status === 'ready'
                        ? l.decision.setupSwitchDownloaded
                        : l.decision.setupStartModel
                      : setupStatus.runtimeInstalled || setupStatus.status === 'ready'
                        ? l.decision.setupSwitchModel
                        : l.decision.setupButton;
                  return (
                    <>
                      <p className="muted small">
                        {selectedPreset.params} · {selectedPreset.languages} ·{' '}
                        <a href={selectedPreset.hfUrl} target="_blank" rel="noreferrer">
                          {l.decision.presetHfLink}
                        </a>
                      </p>
                      <div className="labs-setup-actions">
                        {!presetReady && (
                          <button type="button" className="ghost" disabled={setupRunning || decisionBusy} onClick={() => void runSetup()}>
                            {actionLabel}
                          </button>
                        )}
                        {(setupRunning || setupStatus.status === 'ready') && (
                          <button type="button" className="ghost" onClick={() => void stopSetup()}>
                            {setupRunning ? l.decision.setupCancel : l.decision.setupStop}
                          </button>
                        )}
                        {!setupRunning && setupStatus.status !== 'ready' && setupStatus.runtimeInstalled && (
                          <button type="button" className="ghost" disabled={decisionBusy} onClick={() => void uninstallRuntime()}>
                            {l.decision.uninstallOllaya}
                          </button>
                        )}
                      </div>
                      {setupStatus.status === 'error' && setupStatus.error ? (
                        <p className="error-line">{setupStatus.error}</p>
                      ) : setupRunning ? (
                        <div
                          className="voice-progress"
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.min(100, Math.max(0, setupStatus.progress ?? 0))}
                        >
                          <div className="bar">
                            <span style={{ transform: `scaleX(${Math.min(100, Math.max(0, setupStatus.progress ?? 0)) / 100})` }} />
                          </div>
                          <p className="muted small">
                            {Math.min(100, Math.max(0, setupStatus.progress ?? 0))}% · {setupStatus.message || l.decision.setupBusy}
                          </p>
                        </div>
                      ) : (
                        <p className="muted small">
                          {decision.url && view?.decision?.presetId === selectedPreset.id
                            ? `${decision.url} (${decision.systemoneModel || selectedPreset.repo})`
                            : setupStatus.runtimeInstalled || setupStatus.status === 'ready'
                              ? l.decision.setupSwitchHint
                              : l.decision.setupHint}
                        </p>
                      )}
                      {setupStatus.installedModels && setupStatus.installedModels.length > 0 && (
                        <div className="labs-installed">
                          <span className="muted small">{l.decision.installedTitle}</span>
                          <ul>
                            {setupStatus.installedModels.map((m) => (
                              <li key={m.name}>
                                <span className="small">
                                  <code>{m.name}</code>
                                  {m.size ? <span className="muted"> · {m.size}</span> : null}
                                </span>
                                <button
                                  type="button"
                                  className="ghost"
                                  disabled={setupRunning || decisionBusy}
                                  onClick={() => void removeModel(m.name)}
                                >
                                  {l.decision.deleteModel}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </>
                  );
                })()}

              {decision.presetId === 'custom' && (
                <>
                  <label htmlFor="labs-decision-url" className="small">
                    {l.decision.url}
                  </label>
                  <input
                    id="labs-decision-url"
                    value={decision.url}
                    placeholder={l.decision.urlPlaceholder}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => setDecision((prev) => ({ ...prev, url: e.target.value }))}
                  />
                  <p className="muted small">{l.decision.urlHint}</p>

                  <label htmlFor="labs-decision-s1-model" className="small">
                    {l.decision.systemoneModel}
                  </label>
                  <input
                    id="labs-decision-s1-model"
                    value={decision.systemoneModel}
                    placeholder={l.decision.systemoneModelPlaceholder}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(e) => setDecision((prev) => ({ ...prev, systemoneModel: e.target.value }))}
                  />

                  <label htmlFor="labs-decision-apikey" className="small">
                    {l.decision.apiKey}
                  </label>
                  <input
                    id="labs-decision-apikey"
                    type="password"
                    value={decision.apiKey}
                    placeholder={
                      view?.decision?.apiKeyMasked && !decision.clearApiKey ? l.decision.apiKeySaved(view.decision.apiKeyMasked) : ''
                    }
                    autoComplete="off"
                    onChange={(e) => setDecision((prev) => ({ ...prev, apiKey: e.target.value, clearApiKey: false }))}
                  />
                  {view?.decision?.apiKeyMasked && (
                    <label className="check-row small">
                      <input
                        type="checkbox"
                        checked={decision.clearApiKey}
                        onChange={(e) => setDecision((prev) => ({ ...prev, clearApiKey: e.target.checked, apiKey: '' }))}
                      />
                      <span>{l.decision.apiKeyClear}</span>
                    </label>
                  )}
                </>
              )}

              <label htmlFor="labs-decision-confidence" className="small">
                {l.decision.confidence}
              </label>
              <input
                id="labs-decision-confidence"
                type="number"
                min={0.5}
                max={0.99}
                step={0.01}
                value={confidenceText}
                onChange={(e) => {
                  const raw = e.target.value;
                  setConfidenceText(raw);
                  setDecision((prev) => ({ ...prev, minConfidence: raw.trim() === '' ? NaN : Number(raw) }));
                }}
              />
              <p className="muted small">{l.decision.confidenceHint}</p>

              <span className="small">
                <strong>{l.decision.gatesTitle}</strong>
              </span>
              <div className="labs-gates">
                {DECISION_GATES.map((g) => (
                  <label key={g} className="check-row small">
                    <input
                      type="checkbox"
                      checked={decision.gates[g]}
                      onChange={(e) =>
                        setDecision((prev) => ({
                          ...prev,
                          gates: { ...prev.gates, [g]: e.target.checked },
                        }))
                      }
                    />
                    <span>{l.decision.gates[g]}</span>
                  </label>
                ))}
              </div>
              {decDraft.problem && (decDraft.problem === 'confidence' ? confidenceText.trim() !== '' : decision.url.trim() !== '') && (
                <p className="error-line">{l.decision.problems[decDraft.problem]}</p>
              )}
            </div>
          )}

          <div className="button-row end">
            {decision.backend === 'systemone' && (
              <button
                type="button"
                className="ghost"
                onClick={() => void testConnection()}
                disabled={!decDraft.settings || testing || decisionBusy || setupRunning}
              >
                {testing ? l.decision.testBusy : l.decision.testButton}
              </button>
            )}
            <button
              className="primary"
              onClick={() => void saveDecision()}
              disabled={!view || decisionBusy || !decDraft.settings || !decChanged}
            >
              {t.common.save}
            </button>
          </div>
          {decisionNote && <p className={decisionNote.error ? 'error-line' : 'muted small'}>{decisionNote.text}</p>}
        </LibraryCategory>

        {(() => {
          const lp = l.proactive;
          const vChoices = visionModelChoices(backends);
          const pDraft = proactiveDraft(proactive, backends);
          const pChanged = pDraft.settings ? proactiveChanged(view?.proactive, pDraft.settings) : true;
          const cloudSelected =
            isCloudModelId(proactive.observerModel, backends) ||
            (proactive.judgeModel.trim() !== '' && isCloudModelId(proactive.judgeModel, backends));

          const saveProactive = async () => {
            if (!pDraft.settings) return;
            setProactiveBusy(true);
            setProactiveNote(undefined);
            try {
              const updated = await api.updateLabs({ proactive: pDraft.settings });
              show(updated);
              setProactiveNote({ text: lp.saved });
            } catch (e) {
              setProactiveNote({ text: (e as Error).message, error: true });
            } finally {
              setProactiveBusy(false);
            }
          };

          const togglePause = async () => {
            setProactiveBusy(true);
            setProactiveNote(undefined);
            try {
              const next = proactiveStatus?.state === 'paused' ? await api.proactiveResume() : await api.proactivePause();
              setProactiveStatus(next);
            } catch (e) {
              setProactiveNote({ text: (e as Error).message, error: true });
            } finally {
              setProactiveBusy(false);
            }
          };

          const resetCal = async () => {
            setProactiveBusy(true);
            setProactiveNote(undefined);
            try {
              const res = await api.resetProactiveCalibration();
              if (res.status) setProactiveStatus(res.status);
              setProactiveNote({ text: lp.resetDone });
            } catch (e) {
              setProactiveNote({ text: (e as Error).message, error: true });
            } finally {
              setProactiveBusy(false);
            }
          };

          const captureNow = async () => {
            setProactiveBusy(true);
            setProactiveNote(undefined);
            try {
              const res = await api.proactiveCapture();
              if (res.status) setProactiveStatus(res.status);
              setProactiveNote({ text: lp.captureRequested });
            } catch (e) {
              setProactiveNote({ text: (e as Error).message, error: true });
            } finally {
              setProactiveBusy(false);
            }
          };

          const nativeHost = proactiveStatus?.captureHost === 'native';

          return (
            <LibraryCategory id="labs-proactive" title={lp.title} hint={lp.summary}>
              <p className="muted small">{lp.intro}</p>
              {proactiveStatus?.unavailable && <p className="muted small proactive-notice">{proactiveStatus.unavailable}</p>}
              {nativeHost && !proactiveStatus?.unavailable && <p className="muted small proactive-notice">{lp.nativeHostNotice}</p>}

              <fieldset className="labs-options" disabled={!view || proactiveBusy}>
                {PROACTIVE_MODES.map((m) => {
                  const modeCopy = lp.modes[m];
                  const tradeoffs = 'tradeoffs' in modeCopy ? String(modeCopy.tradeoffs) : undefined;
                  return (
                    <label key={m} className={`labs-option${proactive.mode === m ? ' on' : ''}`}>
                      <input
                        type="radio"
                        name="labs-proactive-mode"
                        checked={proactive.mode === m}
                        onChange={() => {
                          setProactive((prev) => ({ ...prev, mode: m }));
                          setProactiveNote(undefined);
                        }}
                      />
                      <span className="labs-option-title">{modeCopy.title}</span>
                      <span className="labs-option-body">
                        {modeCopy.body}
                        {tradeoffs && <span className="labs-tradeoffs">{tradeoffs}</span>}
                      </span>
                    </label>
                  );
                })}
              </fieldset>

              {proactive.mode !== 'off' && (
                <div className="labs-model proactive-fields">
                  <label htmlFor="labs-proactive-observer" className="small">
                    {lp.observerModel}
                    {proactive.observerModel.trim() && (
                      <span className={`proactive-privacy-badge${cloudSelected ? ' cloud' : ' local'}`}>
                        {cloudSelected ? lp.cloudBadge : lp.localBadge}
                      </span>
                    )}
                  </label>
                  <input
                    id="labs-proactive-observer"
                    list="labs-proactive-vision-models"
                    value={proactive.observerModel}
                    placeholder={lp.observerModelPlaceholder}
                    autoComplete="off"
                    onChange={(e) => {
                      setProactive((prev) => ({ ...prev, observerModel: e.target.value }));
                      setProactiveNote(undefined);
                    }}
                  />
                  <datalist id="labs-proactive-vision-models">
                    {vChoices.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label} ({c.local ? lp.localBadge : lp.cloudBadge})
                      </option>
                    ))}
                  </datalist>
                  <p className="muted small">{lp.observerHint}</p>

                  {cloudSelected && (
                    <div className="proactive-cloud-box">
                      <p className="small">{lp.cloudWarning}</p>
                      <label className="check-row small">
                        <input
                          type="checkbox"
                          checked={proactive.allowCloudVision}
                          onChange={(e) => setProactive((prev) => ({ ...prev, allowCloudVision: e.target.checked }))}
                        />
                        <span>{lp.cloudConsent}</span>
                      </label>
                    </div>
                  )}

                  <label htmlFor="labs-proactive-judge" className="small">
                    {lp.judgeModel}
                  </label>
                  <input
                    id="labs-proactive-judge"
                    value={proactive.judgeModel}
                    placeholder={lp.judgeModelPlaceholder}
                    autoComplete="off"
                    onChange={(e) => setProactive((prev) => ({ ...prev, judgeModel: e.target.value }))}
                  />

                  <label htmlFor="labs-proactive-delivery" className="small">
                    {lp.deliveryTitle}
                  </label>
                  <select
                    id="labs-proactive-delivery"
                    value={proactive.delivery}
                    onChange={(e) => setProactive((prev) => ({ ...prev, delivery: e.target.value as ProactiveFormState['delivery'] }))}
                  >
                    {PROACTIVE_DELIVERIES.map((d) => (
                      <option key={d} value={d}>
                        {lp.deliveries[d]}
                      </option>
                    ))}
                  </select>

                  {!nativeHost && (
                    <>
                      <label htmlFor="labs-proactive-hotkey" className="small">
                        {lp.hotkeyLabel}
                      </label>
                      <input
                        id="labs-proactive-hotkey"
                        value={proactive.hotkey}
                        onChange={(e) => setProactive((prev) => ({ ...prev, hotkey: e.target.value }))}
                      />
                    </>
                  )}

                  <div className="proactive-num-grid">
                    <label className="small">
                      <span>{lp.intervalLabel}</span>
                      <input
                        id="labs-proactive-interval"
                        type="number"
                        min={15}
                        max={300}
                        value={proactive.intervalSec}
                        onChange={(e) => setProactive((prev) => ({ ...prev, intervalSec: Number(e.target.value) }))}
                      />
                    </label>
                    <label className="small">
                      <span>{lp.cooldownLabel}</span>
                      <input
                        id="labs-proactive-cooldown"
                        type="number"
                        min={60}
                        max={1800}
                        value={proactive.cooldownSec}
                        onChange={(e) => setProactive((prev) => ({ ...prev, cooldownSec: Number(e.target.value) }))}
                      />
                    </label>
                  </div>

                  <label htmlFor="labs-proactive-excluded" className="small">
                    {lp.excludedLabel}
                  </label>
                  <input
                    id="labs-proactive-excluded"
                    value={proactive.excludedAppsText}
                    placeholder={lp.excludedPlaceholder}
                    onChange={(e) => setProactive((prev) => ({ ...prev, excludedAppsText: e.target.value }))}
                  />

                  <label className="check-row small">
                    <input
                      type="checkbox"
                      checked={proactive.useDecisionModel}
                      onChange={(e) => setProactive((prev) => ({ ...prev, useDecisionModel: e.target.checked }))}
                    />
                    <span>{lp.useDecisionModel}</span>
                  </label>

                  <label className="check-row small">
                    <input
                      type="checkbox"
                      checked={proactive.batterySaver}
                      onChange={(e) => setProactive((prev) => ({ ...prev, batterySaver: e.target.checked }))}
                    />
                    <span>{lp.batterySaver}</span>
                  </label>

                  {pDraft.problem && <p className="error-line">{lp.problems[pDraft.problem]}</p>}
                </div>
              )}

              {proactiveStatus && proactiveStatus.state !== 'off' && (
                <div className="proactive-status-bar small muted">
                  <span>{lp.statusLabel(proactiveStatus.state)}</span>
                  <span>
                    {lp.statusMetrics(
                      proactiveStatus.framesObserved,
                      proactiveStatus.framesSkippedDiff,
                      proactiveStatus.vlmCallsToday,
                      proactiveStatus.calibrationBuckets,
                    )}
                  </span>
                </div>
              )}

              <div className="button-row end proactive-actions">
                {proactiveStatus &&
                  (proactiveStatus.state === 'active' ||
                    (proactiveStatus.state === 'paused' && proactiveStatus.pauseReason === 'permission_denied')) && (
                    <button type="button" className="ghost" disabled={proactiveBusy} onClick={() => void captureNow()}>
                      {lp.captureNow}
                    </button>
                  )}
                {proactiveStatus &&
                  (proactiveStatus.state === 'active' ||
                    (proactiveStatus.state === 'paused' && proactiveStatus.pauseReason === 'user')) && (
                    <button type="button" className="ghost" disabled={proactiveBusy} onClick={() => void togglePause()}>
                      {proactiveStatus.state === 'paused' ? lp.resume : lp.pause}
                    </button>
                  )}
                {proactiveStatus && proactiveStatus.calibrationBuckets > 0 && (
                  <button type="button" className="ghost" disabled={proactiveBusy} onClick={() => void resetCal()}>
                    {lp.resetCalibration}
                  </button>
                )}
                <button
                  type="button"
                  className="primary"
                  onClick={() => void saveProactive()}
                  disabled={!view || proactiveBusy || !pDraft.settings || !pChanged}
                >
                  {t.common.save}
                </button>
              </div>
              {proactiveNote && <p className={proactiveNote.error ? 'error-line' : 'muted small'}>{proactiveNote.text}</p>}
            </LibraryCategory>
          );
        })()}
      </div>
    </section>
  );
}

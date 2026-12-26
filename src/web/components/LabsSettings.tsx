import { useEffect, useState } from 'react';
import {
  DECISION_BACKENDS,
  DECISION_GATES,
  DECISION_MODEL_PRESETS,
  HOST_COPILOT_MODES,
  LAB_MODES,
  PROVIDER_LABEL,
  type DecisionPresetId,
  type DecisionSetupStatus,
  type HostCopilotStatus,
  type LabMode,
  type LabsView,
  type ModelBackendsView,
  type ProviderModels,
  type ProviderStatus,
} from '../../shared/types';
import { HOST_COPILOT_OPEN_MODELS } from '../../shared/hostCopilot';
import { api } from '../api';
import { useT } from '../i18n';
import {
  decisionChanged,
  decisionDraft,
  decisionFormFrom,
  hostCopilotChanged,
  hostCopilotDraft,
  hostCopilotFormFrom,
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
  type HostCopilotFormState,
  type LabSource,
} from '../labs';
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

  const [hc, setHc] = useState<HostCopilotFormState>(() => hostCopilotFormFrom(undefined));
  const [hcStatus, setHcStatus] = useState<HostCopilotStatus>();
  const [hcBusy, setHcBusy] = useState(false);
  const [hcProbing, setHcProbing] = useState(false);
  const [hcNote, setHcNote] = useState<{ text: string; error?: boolean }>();

  const show = (v: LabsView, recommendedId?: DecisionPresetId) => {
    setView(v);
    setMode(v.mode);
    const choice = labChoice(v.rlmModel);
    setSource(choice.source);
    setModel(choice.model);
    const nextDec = decisionFormFrom(v.decision, recommendedId ?? setupStatus.hardware?.recommendedPresetId);
    setDecision(nextDec);
    setConfidenceText(String(nextDec.minConfidence));
    setHc(hostCopilotFormFrom(v.hostCopilot));
  };

  const refreshHostCopilotStatus = () => {
    setHcProbing(true);
    api
      .hostCopilotStatus()
      .then(setHcStatus, () => setHcStatus(undefined))
      .finally(() => setHcProbing(false));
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
        setHc(hostCopilotFormFrom(labs.hostCopilot));
      },
      (e: Error) => setNote({ text: e.message, error: true }),
    );
    api.backends().then(setBackends, () => undefined);
    refreshHostCopilotStatus();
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

  const hcDraft = hostCopilotDraft(hc, connections);
  const hcChanged = hcDraft.settings
    ? hostCopilotChanged(view?.hostCopilot, hcDraft.settings)
    : hc.mode !== (view?.hostCopilot?.mode ?? 'off');

  const saveHostCopilot = async () => {
    if (!view || !hcDraft.settings) return;
    setHcBusy(true);
    setHcNote(undefined);
    try {
      show(await api.updateLabs({ hostCopilot: hcDraft.settings }));
      refreshHostCopilotStatus();
      setHcNote({ text: l.hostCopilot.saved });
    } catch (e) {
      setHcNote({ text: (e as Error).message, error: true });
    } finally {
      setHcBusy(false);
    }
  };

  const toggleEmergencyStop = async () => {
    setHcBusy(true);
    setHcNote(undefined);
    try {
      if (hcStatus?.emergencyStopped) await api.hostCopilotResume();
      else await api.hostCopilotEmergencyStop();
      refreshHostCopilotStatus();
    } catch (e) {
      setHcNote({ text: (e as Error).message, error: true });
    } finally {
      setHcBusy(false);
    }
  };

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

        <LibraryCategory id="labs-host-copilot" title={l.hostCopilot.title} hint={l.hostCopilot.summary}>
          <p className="muted small">{l.hostCopilot.hint}</p>

          {hcStatus && !hcStatus.supported && hcStatus.reason && <p className="warn-line">{hcStatus.reason}</p>}
          {hcStatus?.emergencyStopped && (
            <div className="labs-setup-actions">
              <p className="warn-line">{l.hostCopilot.emergencyActive}</p>
              <button type="button" className="ghost" disabled={hcBusy} onClick={() => void toggleEmergencyStop()}>
                {l.hostCopilot.resume}
              </button>
            </div>
          )}

          {hcStatus && hcStatus.supported && (
            <div className="labs-model">
              <div className="labs-setup-actions">
                <span className="small">
                  <strong>{l.hostCopilot.permissionsTitle}</strong>
                </span>
                <span className={`pill${hcStatus.permissions.accessibility ? ' ok' : ''}`}>
                  {l.hostCopilot.permAccessibility}:{' '}
                  {hcStatus.permissions.accessibility ? l.hostCopilot.permReady : l.hostCopilot.permMissing}
                </span>
                <span className={`pill${hcStatus.permissions.screenRecording ? ' ok' : ''}`}>
                  {l.hostCopilot.permScreen}: {hcStatus.permissions.screenRecording ? l.hostCopilot.permReady : l.hostCopilot.permMissing}
                </span>
                <span className={`pill${hcStatus.permissions.helperReady ? ' ok' : ''}`}>
                  {l.hostCopilot.permHelper}: {hcStatus.permissions.helperReady ? l.hostCopilot.permReady : l.hostCopilot.permMissing}
                </span>
                <button type="button" className="ghost small-button" disabled={hcProbing} onClick={refreshHostCopilotStatus}>
                  {l.hostCopilot.recheck}
                </button>
              </div>
              {(!hcStatus.permissions.accessibility || !hcStatus.permissions.screenRecording) && (
                <p className="muted small">{l.hostCopilot.permMacHint}</p>
              )}
            </div>
          )}

          <fieldset className="labs-options" disabled={!view || hcBusy}>
            <legend className="visually-hidden">{l.hostCopilot.title}</legend>
            {HOST_COPILOT_MODES.map((m) => {
              const info = l.hostCopilot.modes[m];
              return (
                <label key={m} className={`labs-option${hc.mode === m ? ' on' : ''}`}>
                  <input
                    type="radio"
                    name="labs-host-copilot-mode"
                    value={m}
                    checked={hc.mode === m}
                    onChange={() => setHc((prev) => ({ ...prev, mode: m }))}
                    aria-labelledby={`labs-hc-${m}-title`}
                    aria-describedby={`labs-hc-${m}-body`}
                  />
                  <span className="labs-option-title" id={`labs-hc-${m}-title`}>
                    {info.title}
                  </span>
                  <span className="labs-option-body" id={`labs-hc-${m}-body`}>
                    <span className="small">{info.what}</span>
                  </span>
                </label>
              );
            })}
          </fieldset>

          {hc.mode !== 'off' && (
            <div className="labs-model">
              <label htmlFor="labs-hc-grounding" className="small">
                {l.hostCopilot.groundingLabel}
              </label>
              <input
                id="labs-hc-grounding"
                list="labs-hc-model-suggestions"
                value={hc.groundingModel}
                placeholder={l.hostCopilot.groundingPlaceholder}
                spellCheck={false}
                autoComplete="off"
                onChange={(e) => setHc((prev) => ({ ...prev, groundingModel: e.target.value }))}
              />
              <datalist id="labs-hc-model-suggestions">
                {labModelSuggestions(backends).map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
              <p className="muted small">{l.hostCopilot.groundingHint}</p>

              <div className="labs-installed">
                <span className="muted small">{l.hostCopilot.openModelsTitle}</span>
                <ul>
                  {HOST_COPILOT_OPEN_MODELS.map((m) => (
                    <li key={m.id}>
                      <span className="small">
                        <a href={m.hfUrl} target="_blank" rel="noreferrer">
                          <code>{m.label}</code>
                        </a>
                        <span className="muted"> · {m.hint}</span>
                      </span>
                      {connections.length > 0 && (
                        <button
                          type="button"
                          className="ghost small-button"
                          onClick={() => {
                            const pref = connections.find((c) => c === 'ollama') ?? connections[0]!;
                            setHc((prev) => ({ ...prev, groundingModel: `${pref}/${m.suggestedSuffix}` }));
                          }}
                        >
                          {m.suggestedSuffix}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              <label className="check-row small">
                <input
                  type="checkbox"
                  checked={hc.showOverlay}
                  onChange={(e) => setHc((prev) => ({ ...prev, showOverlay: e.target.checked }))}
                />
                <span>{l.hostCopilot.showOverlay}</span>
              </label>

              <label htmlFor="labs-hc-apm" className="small">
                {l.hostCopilot.apmLabel}
              </label>
              <input
                id="labs-hc-apm"
                type="number"
                min={5}
                max={120}
                step={5}
                value={hc.maxActionsPerMinute}
                onChange={(e) => setHc((prev) => ({ ...prev, maxActionsPerMinute: Number(e.target.value) }))}
              />

              <p className="muted small">{l.hostCopilot.safetyNote}</p>
              {hcDraft.problem && <p className="error-line">{l.hostCopilot.problems[hcDraft.problem]}</p>}
            </div>
          )}

          <div className="button-row end">
            {hcStatus && hc.mode !== 'off' && (
              <button type="button" className="ghost" disabled={hcBusy} onClick={() => void toggleEmergencyStop()}>
                {hcStatus.emergencyStopped ? l.hostCopilot.resume : l.hostCopilot.emergencyStop}
              </button>
            )}
            <button
              className="primary"
              onClick={() => void saveHostCopilot()}
              disabled={!view || hcBusy || !hcDraft.settings || !hcChanged}
            >
              {t.common.save}
            </button>
          </div>
          {hcNote && <p className={hcNote.error ? 'error-line' : 'muted small'}>{hcNote.text}</p>}
        </LibraryCategory>
      </div>
    </section>
  );
}

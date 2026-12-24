import { useEffect, useRef, useState } from 'react';
import {
  VOICE_CLOUD_APIS,
  VOICE_CONTROL_MODES,
  VOICE_LANGUAGES,
  VOICE_MODES,
  VOICE_REALTIME_MODELS,
  VOICE_REALTIME_VOICES,
  VOICE_SHORTCUTS,
  type VoiceRealtimeVoice,
  type VoiceShortcut,
  type VoiceStatus,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { siteDocUrl } from '../siteDocs';
import { useVoiceStatus } from '../useVoice';
import { formatBytes } from '../util';
import { diarizationActions, modelActions, offersInstall, setupBytes, voicePill, type VoicePill } from '../voice';
import { revealChosen } from './CliPicker';
import { JobProgress } from './VoiceInput';
import { sectionId, settingsHref } from '../route';
import { SectionTitle } from './SectionTitle';
import { Loading } from './Loading';

const PILL_CLASS: Record<VoicePill, string> = {
  off: '',
  installing: 'warn',
  ready: 'ok',
  needsModel: 'warn',
  broken: 'off',
  needsConfig: 'warn',
};

/** Settings → Advanced → Voice input: local whisper.cpp or cloud OpenAI-compatible speech transcription. */
export function VoiceCard({ refreshKey = 0, active = true }: { refreshKey?: number; active?: boolean }) {
  const { t, lang } = useI18n();
  const { status, setStatus, refresh, error } = useVoiceStatus();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [bin, setBin] = useState('');
  const [cloudModel, setCloudModel] = useState('');
  const [parserModel, setParserModel] = useState('');
  const [realtimeModel, setRealtimeModel] = useState('');
  useEffect(() => setBin(status?.bin ?? ''), [status?.bin]);
  useEffect(() => setCloudModel(status?.cloud.model ?? ''), [status?.cloud.model]);
  useEffect(() => setParserModel(status?.control.parserModel ?? ''), [status?.control.parserModel]);
  useEffect(() => setRealtimeModel(status?.control.realtimeModel ?? VOICE_REALTIME_MODELS[0]), [status?.control.realtimeModel]);
  useEffect(() => {
    if (active) void refresh();
  }, [active, refreshKey, refresh]);
  // The languages are one row that scrolls sideways where they do not fit: the chosen one is scrolled into view.
  const languagesRow = useRef<HTMLDivElement>(null);
  useEffect(() => revealChosen(languagesRow.current), [status?.language]);

  const act = async (fn: () => Promise<VoiceStatus>, ok?: string) => {
    setBusy(true);
    setNote('');
    try {
      setStatus(await fn());
      if (ok) setNote(ok);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return (
      <section className="card" id={sectionId('voice')}>
        <SectionTitle section="voice">{t.voice.title}</SectionTitle>
        {error ? <p className="muted small">{error}</p> : <Loading />}
      </section>
    );
  }

  const { engine, job, cloud } = status;
  const isCloud = status.mode === 'cloud';
  const selectedModel = status.models.find((m) => m.id === status.model);
  const running = job?.state === 'running';
  const pill = voicePill(status);
  const canInstall = engine.installed || (engine.installer !== 'none' && !engine.problem);
  const bytes = setupBytes(status);
  const chosenCloud = cloud.backends.find((b) => b.id === cloud.backend);
  const diarizationOffers = status.diarization && diarizationActions(status.diarization);

  return (
    <section className="card voice-card" id={sectionId('voice')}>
      <header className="provider-head">
        <SectionTitle section="voice">{t.voice.title}</SectionTitle>
        <span className={`pill ${PILL_CLASS[pill]}`}>{t.voice.pill[pill]}</span>
      </header>
      <p className="muted small">
        {t.voice.hint}{' '}
        <a href={siteDocUrl(lang, 'voiceSetup')} target="_blank" rel="noreferrer">
          {t.voice.guideLink}
        </a>
      </p>

      <div className="voice-row">
        <span className="voice-label">{t.voice.modeLabel}</span>
        <div className="voice-value">
          <div className="segmented" role="radiogroup" aria-label={t.voice.modeLabel}>
            {VOICE_MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={status.mode === m}
                className={status.mode === m ? 'on' : ''}
                disabled={busy}
                onClick={() => status.mode !== m && void act(() => api.updateVoice({ mode: m }))}
              >
                {t.voice.modes[m]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {isCloud ? (
        <>
          <div className="voice-row">
            <span className="voice-label">{t.voice.cloudBackend}</span>
            <div className="voice-value">
              <div className="voice-cloud-row">
                <select
                  aria-label={t.voice.cloudBackend}
                  value={cloud.backend}
                  disabled={busy}
                  onChange={(e) => void act(() => api.updateVoice({ cloudBackend: e.target.value }))}
                >
                  {cloud.backends.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                      {b.kind === 'openai' && !b.configured ? ` (${t.voice.cloudNotConfigured})` : ''}
                      {b.baseUrl ? ` · ${b.baseUrl}` : ''}
                    </option>
                  ))}
                  {!chosenCloud && <option value={cloud.backend}>{cloud.backend}</option>}
                </select>
                <a className="ghost small-button voice-link-btn" href={settingsHref('backends')}>
                  {t.voice.cloudOpenBackends}
                </a>
              </div>
              <p className="muted small">{t.voice.cloudBackendHint}</p>
              {cloud.problem && (
                <div className="voice-cloud-problem">
                  <p className="warn-line">{cloud.problem}</p>
                  <div className="button-row">
                    <a className="primary small-button voice-link-btn" href={settingsHref('backends')}>
                      {t.voice.cloudOpenBackends}
                    </a>
                  </div>
                </div>
              )}
            </div>
          </div>

          <div className="voice-row">
            <span className="voice-label">{t.voice.cloudModel}</span>
            <div className="voice-value">
              <div className="input-row">
                <input
                  value={cloudModel}
                  placeholder={t.voice.cloudModelPlaceholder}
                  aria-label={t.voice.cloudModel}
                  spellCheck={false}
                  disabled={busy}
                  onChange={(e) => setCloudModel(e.target.value)}
                />
                <button
                  type="button"
                  className="ghost"
                  disabled={busy || !cloudModel.trim() || cloudModel.trim() === cloud.model}
                  onClick={() => void act(() => api.updateVoice({ cloudModel: cloudModel.trim() }), t.settings.saved)}
                >
                  {t.common.save}
                </button>
              </div>
              {chosenCloud && chosenCloud.models.length > 0 && (
                <div className="voice-cloud-chips">
                  {chosenCloud.models.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className={`ghost small-button ${cloud.model === id ? 'on' : ''}`}
                      disabled={busy || cloud.model === id}
                      onClick={() => void act(() => api.updateVoice({ cloudModel: id }))}
                    >
                      {id}
                    </button>
                  ))}
                </div>
              )}
              <p className="muted small">{t.voice.cloudModelHint}</p>
            </div>
          </div>

          <div className="voice-row">
            <span className="voice-label">{t.voice.cloudApi}</span>
            <div className="voice-value">
              <div className="segmented" role="radiogroup" aria-label={t.voice.cloudApi}>
                {VOICE_CLOUD_APIS.map((a) => (
                  <button
                    key={a}
                    type="button"
                    role="radio"
                    aria-checked={cloud.api === a}
                    className={cloud.api === a ? 'on' : ''}
                    disabled={busy}
                    onClick={() => cloud.api !== a && void act(() => api.updateVoice({ cloudApi: a }))}
                  >
                    {t.voice.cloudApis[a]}
                  </button>
                ))}
              </div>
              <p className="muted small">{cloud.api === 'auto' ? t.voice.cloudApiAutoHint(cloud.resolvedApi) : t.voice.cloudApiHint}</p>
              {cloud.label && <p className="muted small">{t.voice.cloudPrivacyNote(cloud.label)}</p>}
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="voice-row">
            <span className="voice-label">{t.voice.engine}</span>
            <div className="voice-value">
              {engine.installed ? (
                <>
                  <span className="small">
                    whisper.cpp{engine.version && ` ${engine.version}`} ·{' '}
                    {status.provided && engine.source === 'relay' ? t.voice.engineProvided : t.voice.engineSource[engine.source ?? 'path']}
                    {t.voice.accel[engine.accel] && ` · ${t.voice.accel[engine.accel]}`}
                  </span>
                  <code className="small voice-path">{engine.path}</code>
                  <span className="muted small">{t.voice.server[status.server]}</span>
                </>
              ) : engine.problem || engine.installerNote ? (
                <p className="warn-line">{engine.problem ?? engine.installerNote}</p>
              ) : status.provided ? (
                <span className="muted small">{t.voice.notIncluded}</span>
              ) : engine.installer === 'homebrew' ? (
                <span className="muted small">{t.voice.engineMissingHomebrew}</span>
              ) : engine.installer === 'download' ? (
                <span className="muted small">
                  {engine.accel === 'metal'
                    ? t.voice.engineMissingDownloadMetal(formatBytes(engine.downloadSize ?? 0))
                    : t.voice.engineMissingDownload(formatBytes(engine.downloadSize ?? 0))}
                </span>
              ) : null}
            </div>
          </div>

          {job && <JobProgress job={job} onCancel={() => void act(api.cancelVoiceInstall)} />}

          {offersInstall(status) && (
            <div className="button-row">
              <button className="primary" onClick={() => void act(() => api.installVoice(status.model))} disabled={busy}>
                {bytes ? t.voice.installSize(formatBytes(bytes)) : t.voice.install}
              </button>
            </div>
          )}

          <div className="voice-row">
            <span className="voice-label">{t.voice.models}</span>
            <div className="voice-value">
              <p className="muted small">{t.voice.modelsHint}</p>
              {status.provided && <p className="muted small">{t.voice.provided}</p>}
              <ul className="voice-models">
                {status.models.map((m) => {
                  const [name, desc] = t.voice.model[m.id];
                  const activeModel = m.id === status.model;
                  const downloading = running && job?.model === m.id;
                  const offers = modelActions(status, m);
                  return (
                    <li key={m.id} className={activeModel ? 'on' : ''}>
                      <div className="grow">
                        <div className="voice-model-name">
                          <strong>{name}</strong>
                          <span className="muted small">{formatBytes(m.size)}</span>
                          {m.recommended && <span className="pill">{t.voice.recommended}</span>}
                          {m.englishOnly && <span className="pill">{t.voice.englishOnly}</span>}
                          {m.legacy && <span className="pill">{t.voice.legacy}</span>}
                          {activeModel && <span className="pill ok">{t.voice.inUse}</span>}
                          {m.downloaded && !activeModel && (
                            <span className="muted small">{status.provided ? t.voice.included : t.voice.downloaded}</span>
                          )}
                          {m.url && (
                            <a className="voice-hf-link small" href={m.url} target="_blank" rel="noopener noreferrer">
                              Hugging Face ↗
                            </a>
                          )}
                        </div>
                        <div className="muted small">{desc}</div>
                      </div>
                      <div className="button-row">
                        {offers.use && (
                          <button
                            className="ghost small-button"
                            disabled={busy}
                            onClick={() => void act(() => api.updateVoice({ model: m.id }))}
                          >
                            {t.voice.use}
                          </button>
                        )}
                        {offers.download && (
                          <button
                            className="ghost small-button"
                            disabled={busy || running || !canInstall}
                            onClick={() => void act(() => api.installVoice(m.id))}
                          >
                            {t.voice.downloadAndUse}
                          </button>
                        )}
                        {offers.notIncluded && <span className="muted small">{t.voice.notIncluded}</span>}
                        {offers.remove && (
                          <button
                            className="ghost small-button"
                            disabled={busy || downloading}
                            onClick={() =>
                              confirm(m.legacy ? t.voice.confirmDeleteLegacy(name) : t.voice.confirmDelete(name)) &&
                              void act(() => api.deleteVoiceModel(m.id))
                            }
                          >
                            {t.common.remove}
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        </>
      )}

      <div className="voice-row">
        <span className="voice-label">{t.voice.language}</span>
        <div className="voice-value voice-language">
          <div ref={languagesRow} className="segmented voice-languages" role="radiogroup" aria-label={t.voice.language}>
            {VOICE_LANGUAGES.map((l) => (
              <button
                key={l}
                role="radio"
                aria-checked={status.language === l}
                className={status.language === l ? 'on' : ''}
                disabled={busy}
                onClick={() => status.language !== l && void act(() => api.updateVoice({ language: l }))}
              >
                {t.voice.languages[l]}
              </button>
            ))}
          </div>
          <p className="muted small">{!isCloud && selectedModel?.englishOnly ? t.voice.languageEnglishOnly : t.voice.languageHint}</p>
        </div>
      </div>

      {status.diarization && diarizationOffers && (
        <div className="voice-row" id="settings-voice-diarization">
          <span className="voice-label">{t.voice.diarization.label}</span>
          <div className="voice-value">
            <p className="muted small">{t.voice.diarization.hint}</p>
            {status.diarization.job && (
              <div className="voice-job">
                <div className="voice-job-head">
                  <strong>{t.voice.jobState[status.diarization.job.state]}</strong>
                  {status.diarization.job.state === 'running' && (
                    <button
                      type="button"
                      className="ghost small-button"
                      onClick={() => void act(api.cancelVoiceDiarizationInstall)}
                      disabled={busy}
                    >
                      {t.voice.cancelInstall}
                    </button>
                  )}
                </div>
                <p className="muted small">
                  {t.voice.diarization.steps[status.diarization.job.step]}
                  {status.diarization.job.total
                    ? ` · ${t.voice.progress(formatBytes(status.diarization.job.received ?? 0), formatBytes(status.diarization.job.total))}`
                    : ''}
                  {status.diarization.job.bytesPerSecond ? ` (${t.voice.speed(formatBytes(status.diarization.job.bytesPerSecond))})` : ''}
                </p>
                {status.diarization.job.error && <p className="warn-line">{status.diarization.job.error}</p>}
              </div>
            )}
            {status.diarization.installed ? (
              <div className="button-row">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={status.diarization.enabled}
                    disabled={busy}
                    onChange={(e) => void act(() => api.updateVoice({ diarization: e.target.checked }))}
                  />
                  <span>{t.voice.diarization.enable}</span>
                </label>
                {diarizationOffers.remove && (
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={busy || status.diarization.job?.state === 'running'}
                    onClick={() =>
                      confirm(t.voice.diarization.confirmRemove) && void act(api.uninstallVoiceDiarization, t.voice.diarization.removed)
                    }
                  >
                    {t.voice.diarization.remove}
                  </button>
                )}
              </div>
            ) : diarizationOffers.notIncluded ? (
              <p className="muted small">{t.voice.notIncluded}</p>
            ) : status.diarization.supported ? (
              diarizationOffers.install && (
                <div className="button-row">
                  <button type="button" className="ghost" disabled={busy} onClick={() => void act(api.installVoiceDiarization)}>
                    {status.diarization.downloadSize
                      ? t.voice.diarization.installSize(formatBytes(status.diarization.downloadSize))
                      : t.voice.diarization.install}
                  </button>
                </div>
              )
            ) : (
              <p className="muted small">{t.voice.diarization.unsupported}</p>
            )}
          </div>
        </div>
      )}

      {status.control && (
        <details className="sub" open>
          <summary>{t.voiceControl.settingsTitle}</summary>
          <div className="sub-body">
            <p className="muted small">{t.voiceControl.settingsHint}</p>
            <div className="voice-row">
              <span className="voice-label">{t.voiceControl.modeLabel}</span>
              <div className="voice-value">
                <div className="segmented" role="radiogroup" aria-label={t.voiceControl.modeLabel}>
                  {VOICE_CONTROL_MODES.map((m) => (
                    <button
                      key={m}
                      type="button"
                      role="radio"
                      aria-checked={status.control.mode === m}
                      className={status.control.mode === m ? 'on' : ''}
                      disabled={busy}
                      onClick={() => status.control.mode !== m && void act(() => api.updateVoice({ controlMode: m }))}
                    >
                      {t.voiceControl.modes[m]}
                    </button>
                  ))}
                </div>
                <p className="muted small">{t.voiceControl.modeHints[status.control.mode]}</p>
              </div>
            </div>

            <div className="voice-row">
              <span className="voice-label">{t.voiceControl.shortcutLabel}</span>
              <div className="voice-value">
                <select
                  aria-label={t.voiceControl.shortcutLabel}
                  value={status.control.shortcut}
                  disabled={busy}
                  onChange={(e) => void act(() => api.updateVoice({ shortcut: e.target.value as VoiceShortcut }))}
                >
                  {VOICE_SHORTCUTS.map((sc) => (
                    <option key={sc} value={sc}>
                      {sc === 'off' ? t.voiceControl.shortcutOff : sc}
                    </option>
                  ))}
                </select>
                <p className="muted small">{t.voiceControl.shortcutHint}</p>
              </div>
            </div>

            <div className="voice-row">
              <span className="voice-label">{t.voiceControl.ttsLabel}</span>
              <div className="voice-value">
                <label className="checkbox-row">
                  <input
                    type="checkbox"
                    checked={status.control.tts}
                    disabled={busy}
                    onChange={(e) => void act(() => api.updateVoice({ tts: e.target.checked }))}
                  />
                  <span>{t.voiceControl.ttsHint}</span>
                </label>
              </div>
            </div>

            <div className="voice-row">
              <span className="voice-label">{t.voiceControl.parserModelLabel}</span>
              <div className="voice-value">
                <div className="input-row">
                  <input
                    value={parserModel}
                    placeholder="openai/gpt-5.4-mini"
                    aria-label={t.voiceControl.parserModelLabel}
                    spellCheck={false}
                    disabled={busy}
                    onChange={(e) => setParserModel(e.target.value)}
                  />
                  <button
                    type="button"
                    className="ghost"
                    disabled={busy || parserModel.trim() === status.control.parserModel}
                    onClick={() => void act(() => api.updateVoice({ parserModel: parserModel.trim() }), t.settings.saved)}
                  >
                    {t.common.save}
                  </button>
                </div>
                <p className="muted small">{t.voiceControl.parserModelHint}</p>
              </div>
            </div>

            <div className="voice-row">
              <span className="voice-label">{t.voiceControl.realtimeModelLabel}</span>
              <div className="voice-value">
                <div className="voice-control-realtime-row">
                  <select
                    aria-label={t.voiceControl.realtimeModelLabel}
                    value={realtimeModel}
                    disabled={busy}
                    onChange={(e) => {
                      setRealtimeModel(e.target.value);
                      void act(() => api.updateVoice({ realtimeModel: e.target.value }));
                    }}
                  >
                    {VOICE_REALTIME_MODELS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                    {!(VOICE_REALTIME_MODELS as readonly string[]).includes(realtimeModel) && (
                      <option value={realtimeModel}>{realtimeModel}</option>
                    )}
                  </select>
                  <select
                    aria-label={t.voiceControl.realtimeVoiceLabel}
                    value={status.control.realtimeVoice}
                    disabled={busy}
                    onChange={(e) => void act(() => api.updateVoice({ realtimeVoice: e.target.value as VoiceRealtimeVoice }))}
                  >
                    {VOICE_REALTIME_VOICES.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>
                {status.control.realtimeProblem ? (
                  <p className="warn-line">
                    {status.control.realtimeProblem} <a href={settingsHref('backends')}>{t.voice.cloudOpenBackends}</a>
                  </p>
                ) : (
                  <p className="muted small">{t.voiceControl.realtimeReadyHint}</p>
                )}
              </div>
            </div>
          </div>
        </details>
      )}

      {!isCloud && (
        <details className="sub">
          <summary>{t.voice.advanced}</summary>
          <div className="sub-body">
            <label className="field">
              <span>{t.voice.bin}</span>
              <input value={bin} placeholder="whisper-server" onChange={(e) => setBin(e.target.value)} spellCheck={false} />
            </label>
            <p className="muted small">{t.voice.binHint}</p>
            <div className="button-row">
              <button
                className="ghost"
                disabled={busy || bin.trim() === status.bin}
                onClick={() => void act(() => api.updateVoice({ bin }), t.settings.saved)}
              >
                {t.common.save}
              </button>
            </div>
            <p className="muted small">{status.provided ? t.voice.dirProvided(status.dir) : t.voice.dir(status.dir)}</p>
            {!status.provided && (
              <>
                <p className="muted small">
                  {t.voice.uninstallHint}
                  {engine.source === 'homebrew' && ` ${t.voice.uninstallBrew}`}
                </p>
                <div className="button-row">
                  <button
                    className="ghost"
                    disabled={busy || running}
                    onClick={() => confirm(t.voice.confirmUninstall) && void act(api.uninstallVoice, t.voice.removed)}
                  >
                    {t.voice.uninstall}
                  </button>
                </div>
              </>
            )}
          </div>
        </details>
      )}

      {note && <p className="muted small">{note}</p>}
    </section>
  );
}

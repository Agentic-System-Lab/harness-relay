import { useEffect, useRef, useState } from 'react';
import {
  TTS_MODES,
  TTS_OPENAI_VOICES,
  TTS_RATES,
  TTS_SPEECH_DEPTHS,
  type TtsLocalBackendPref,
  type TtsLocalModelId,
  type TtsStatus,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { sectionId, settingsHref } from '../route';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot, useTtsStatus } from '../useTts';
import { formatBytes } from '../util';
import { SpeakerIcon, StopSquareIcon } from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { SectionTitle } from './SectionTitle';
import '../tts.css';

type TtsPill = 'ready' | 'warming' | 'installing' | 'needsModel' | 'needsConfig' | 'off';

const PILL_CLASS: Record<TtsPill, string> = {
  ready: 'ok',
  warming: 'warn',
  installing: 'warn',
  needsModel: 'warn',
  needsConfig: 'warn',
  off: '',
};

function isGpuLocalBackend(backend: TtsStatus['local']['activeBackend']): boolean {
  return backend === 'mlx-metal' || backend === 'qwen-cuda';
}

function ttsPill(status: TtsStatus): TtsPill {
  if (status.mode === 'browser') return 'ready';
  if (status.mode === 'cloud') return status.cloud.ready ? 'ready' : 'needsConfig';
  if (status.local.job?.state === 'running') return 'installing';
  if (status.local.ready) return status.local.warmup?.state === 'warming' ? 'warming' : 'ready';
  if (!isGpuLocalBackend(status.local.activeBackend) && status.local.engine.installed) return 'needsModel';
  return 'off';
}

const TEST_SOURCE_ID = 'tts-settings-test';

/** Settings → Advanced → Voice output: system voice, cloud /audio/speech, local Kokoro neural TTS, and spoken briefings. */
export function TtsCard({ refreshKey = 0, active = true }: { refreshKey?: number; active?: boolean }) {
  const { t, lang } = useI18n();
  const tt = t.tts;
  const { status, setStatus, refresh, error } = useTtsStatus();
  const snap = useTtsSnapshot();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [cloudModel, setCloudModel] = useState('');
  const warmedAttemptRef = useRef<string>('');

  useEffect(() => setCloudModel(status?.cloud.model ?? ''), [status?.cloud.model]);
  useEffect(() => {
    if (active) void refresh();
  }, [active, refreshKey, refresh]);

  // Proactively warm up the local neural TTS model when opening Settings with local mode already selected.
  useEffect(() => {
    if (!active || !status) return;
    if (status.mode !== 'local' || !status.local.ready || status.local.job?.state === 'running') return;
    if (status.local.warmup?.state !== 'idle') return;
    const key = `${status.local.activeBackend}:${status.local.model}:${status.local.engine.path ?? ''}`;
    if (warmedAttemptRef.current === key) return;
    warmedAttemptRef.current = key;
    void api
      .prepareTts()
      .then((next) => setStatus(next))
      .catch(() => undefined);
  }, [active, status, setStatus]);

  const act = async (fn: () => Promise<TtsStatus>, ok?: string) => {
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
      <section className="card tts-card" id={sectionId('tts')}>
        <SectionTitle section="tts">{tt.title}</SectionTitle>
        {error ? <p className="muted small">{error}</p> : <Loading />}
      </section>
    );
  }

  const pill = ttsPill(status);
  const job = status.local.job;
  const installing = job?.state === 'running';
  const chosenCloud = status.cloud.backends.find((b) => b.id === status.cloud.backend);
  const testing = snap.current?.sourceId === TEST_SOURCE_ID && snap.state !== 'idle';
  const anyLocalDownloaded =
    status.local.engine.installed || status.local.models.some((m) => m.downloaded) || status.local.backends.some((b) => b.installed);

  const runTest = () => {
    ttsPlayer.playText({
      sourceId: TEST_SOURCE_ID,
      text: tt.testSample,
      speakerKey: '__test__',
      speakerName: tt.title,
      lang,
      alreadySpokenProse: true,
    });
  };

  return (
    <section className="card tts-card" id={sectionId('tts')}>
      <header className="provider-head">
        <SectionTitle section="tts">{tt.title}</SectionTitle>
        <span className={`pill ${PILL_CLASS[pill]}`}>{tt.pill[pill]}</span>
      </header>
      <p className="muted small">{tt.hint}</p>

      {/* Engine Mode */}
      <div className="voice-row">
        <span className="voice-label">{tt.modeLabel}</span>
        <div className="voice-value">
          <div className="segmented" role="radiogroup" aria-label={tt.modeLabel}>
            {TTS_MODES.map((m) => (
              <button
                key={m}
                type="button"
                role="radio"
                aria-checked={status.mode === m}
                className={status.mode === m ? 'on' : ''}
                disabled={busy}
                onClick={() => status.mode !== m && void act(() => api.updateTts({ mode: m }), tt.saved)}
              >
                {tt.modes[m]}
              </button>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: 6 }}>
            {tt.modeHints[status.mode]}
          </p>
        </div>
      </div>

      {/* Cloud config */}
      {status.mode === 'cloud' && (
        <>
          <div className="voice-row">
            <span className="voice-label">{tt.cloudBackend}</span>
            <div className="voice-value">
              <div className="voice-cloud-row">
                <select
                  aria-label={tt.cloudBackend}
                  value={status.cloud.backend}
                  disabled={busy}
                  onChange={(e) => void act(() => api.updateTts({ cloudBackend: e.target.value }), tt.saved)}
                >
                  {status.cloud.backends.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                      {b.kind === 'openai' && !b.configured ? ` (${t.voice.cloudNotConfigured})` : ''}
                    </option>
                  ))}
                </select>
                <a className="ghost small-button" href={settingsHref('backends')}>
                  {t.voice.cloudOpenBackends}
                </a>
              </div>
              {status.cloud.problem && (
                <p className="small" style={{ color: 'var(--warn)', marginTop: 6 }}>
                  {status.cloud.problem}
                </p>
              )}
            </div>
          </div>

          <div className="voice-row">
            <span className="voice-label">{tt.cloudModel}</span>
            <div className="voice-value">
              <div className="voice-cloud-row">
                <input
                  type="text"
                  aria-label={tt.cloudModel}
                  value={cloudModel}
                  placeholder={tt.cloudModelPlaceholder}
                  disabled={busy}
                  onChange={(e) => setCloudModel(e.target.value)}
                  onBlur={() => {
                    const clean = cloudModel.trim();
                    if (clean !== status.cloud.model) void act(() => api.updateTts({ cloudModel: clean }), tt.saved);
                  }}
                />
              </div>
              {chosenCloud && chosenCloud.models.length > 0 && (
                <div className="tts-rate-row" style={{ marginTop: 6 }}>
                  {chosenCloud.models.slice(0, 6).map((m) => (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={status.cloud.model === m}
                      className={`ghost small-button${status.cloud.model === m ? ' on' : ''}`}
                      disabled={busy}
                      onClick={() => {
                        setCloudModel(m);
                        void act(() => api.updateTts({ cloudModel: m }), tt.saved);
                      }}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="voice-row">
            <span className="voice-label">{tt.cloudVoice}</span>
            <div className="voice-value">
              <select
                aria-label={tt.cloudVoice}
                value={status.cloud.voice}
                disabled={busy}
                onChange={(e) => void act(() => api.updateTts({ cloudVoice: e.target.value }), tt.saved)}
              >
                {TTS_OPENAI_VOICES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </select>
              {status.cloud.label && (
                <p className="muted small" style={{ marginTop: 6 }}>
                  {tt.cloudPrivacyNote(status.cloud.label)}
                </p>
              )}
            </div>
          </div>
        </>
      )}

      {/* Local neural TTS config (Phase 3: hardware-aware MLX Metal / CUDA GPU / CPU sherpa-onnx) */}
      {status.mode === 'local' && (
        <>
          {status.local.provided && <p className="muted small">{tt.localProvided}</p>}

          <div className="voice-row">
            <span className="voice-label">{tt.localBackendLabel}</span>
            <div className="voice-value">
              <div className="segmented" role="radiogroup" aria-label={tt.localBackendLabel}>
                {(['auto', ...status.local.backends.map((b) => b.id)] as TtsLocalBackendPref[]).map((bId) => {
                  const info = bId === 'auto' ? undefined : status.local.backends.find((b) => b.id === bId);
                  const unsupported = Boolean(info && !info.supported && !info.installed);
                  return (
                    <button
                      key={bId}
                      type="button"
                      role="radio"
                      aria-checked={status.local.backend === bId}
                      className={status.local.backend === bId ? 'on' : ''}
                      disabled={busy || installing || unsupported}
                      title={unsupported ? info?.problem : undefined}
                      onClick={() => status.local.backend !== bId && void act(() => api.updateTts({ localBackend: bId }), tt.saved)}
                    >
                      {tt.localBackends[bId]}
                    </button>
                  );
                })}
              </div>
              <p className="muted small" style={{ marginTop: 6 }}>
                {tt.localHardwareDetected(status.local.hardware.gpuLabel, tt.localBackends[status.local.activeBackend])}
                {(() => {
                  const hw = status.local.hardware;
                  if (status.local.activeBackend === 'qwen-cuda' && hw.gpuMemoryAvailableBytes !== undefined) {
                    return ` · ${tt.localGpuMemorySummary(
                      formatBytes(hw.gpuMemoryAvailableBytes),
                      hw.gpuMemoryTotalBytes ? formatBytes(hw.gpuMemoryTotalBytes) : undefined,
                    )}`;
                  }
                  if (status.local.activeBackend === 'mlx-metal' && hw.gpuMemoryAvailableBytes !== undefined) {
                    return ` · ${tt.localUnifiedMemorySummary(
                      formatBytes(hw.gpuMemoryAvailableBytes),
                      hw.gpuMemoryTotalBytes ? formatBytes(hw.gpuMemoryTotalBytes) : undefined,
                    )}`;
                  }
                  if (hw.ramAvailableBytes !== undefined) {
                    return ` · ${tt.localRamSummary(formatBytes(hw.ramAvailableBytes))}`;
                  }
                  return '';
                })()}
              </p>
              {status.local.backends
                .filter((b) => !b.supported && !b.installed && b.problem)
                .map((b) => (
                  <p key={b.id} className="muted small" style={{ marginTop: 4 }}>
                    {tt.localBackends[b.id]}: {b.problem}
                  </p>
                ))}
            </div>
          </div>

          {isGpuLocalBackend(status.local.activeBackend) ? (
            <div className="voice-row">
              <span className="voice-label">{tt.localModels}</span>
              <div className="voice-value">
                {(() => {
                  const gpuBackend = status.local.activeBackend;
                  const gpuInfo = status.local.backends.find((b) => b.id === gpuBackend);
                  const installed = Boolean(gpuInfo?.installed);
                  const canAct = !status.local.provided && !installing && !busy;
                  const warmup = installed ? status.local.warmup : undefined;
                  const warmingThis = warmup?.state === 'warming' && warmup.backend === gpuBackend;
                  const warmedThis = warmup?.state === 'ready' && warmup.backend === gpuBackend && warmup.ms !== undefined;
                  const failedWarmupThis = warmup?.state === 'failed' && warmup.backend === gpuBackend;
                  const modelTitle = gpuBackend === 'mlx-metal' ? tt.localMlxModelTitle : tt.localCudaModelTitle;
                  const modelDesc = gpuBackend === 'mlx-metal' ? tt.localMlxModelDesc : tt.localCudaModelDesc;
                  const fit = gpuInfo?.fit;
                  const insufficient = fit === 'insufficient';
                  return (
                    <ul className="voice-models">
                      <li className="voice-model selected">
                        <div className="voice-model-copy">
                          <div className="voice-model-head">
                            <strong>{modelTitle}</strong>
                            {gpuInfo?.downloadSize && <span className="muted small">{formatBytes(gpuInfo.downloadSize)}</span>}
                            {gpuInfo?.requiredMemoryBytes && (
                              <span className="muted small">
                                {gpuBackend === 'qwen-cuda'
                                  ? tt.localNeedVram(formatBytes(gpuInfo.requiredMemoryBytes))
                                  : tt.localNeedMemory(formatBytes(gpuInfo.requiredMemoryBytes))}
                              </span>
                            )}
                            {fit && fit !== 'unknown' && <span className={`ollama-fit ${fit}`}>{t.settings.backends.ollama.fit[fit]}</span>}
                            {gpuInfo?.recommended && <span className="pill">{t.voice.recommended}</span>}
                            {installed && <span className="pill ok">{t.voice.inUse}</span>}
                            {warmingThis && (
                              <span className="pill warn" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                <LogoSpinner size={12} />
                                {tt.localWarming}
                              </span>
                            )}
                            {warmedThis && <span className="pill ok">{tt.localWarmedUp(warmup.ms!)}</span>}
                            {failedWarmupThis && (
                              <span className="pill" style={{ color: 'var(--danger)' }}>
                                {tt.localWarmupFailed}
                              </span>
                            )}
                          </div>
                          <p className="muted small">{modelDesc}</p>
                          {insufficient && !installed && gpuInfo?.requiredMemoryBytes && gpuInfo.availableMemoryBytes !== undefined && (
                            <p className="small" style={{ color: 'var(--danger)', marginTop: 4 }}>
                              {tt.localMemoryInsufficient(
                                formatBytes(gpuInfo.requiredMemoryBytes),
                                formatBytes(gpuInfo.availableMemoryBytes),
                              )}
                            </p>
                          )}
                          {gpuInfo?.problem && !installed && (
                            <p className="small" style={{ color: 'var(--warn)', marginTop: 4 }}>
                              {gpuInfo.problem}
                            </p>
                          )}
                          {failedWarmupThis && warmup.error && (
                            <p className="small" style={{ color: 'var(--danger)', marginTop: 4 }}>
                              {warmup.error}
                            </p>
                          )}
                        </div>
                        {!status.local.provided && (
                          <div className="voice-model-actions">
                            {installed ? (
                              failedWarmupThis && (
                                <button
                                  type="button"
                                  className="ghost small-button"
                                  disabled={!canAct}
                                  onClick={() => void act(() => api.prepareTts())}
                                >
                                  {tt.localWarmupRetry}
                                </button>
                              )
                            ) : gpuInfo?.supported ? (
                              <button
                                type="button"
                                className="primary small-button"
                                disabled={!canAct || insufficient}
                                onClick={() => void act(() => api.installTts(status.local.model, gpuBackend))}
                              >
                                {gpuInfo.downloadSize ? tt.localInstallSize(formatBytes(gpuInfo.downloadSize)) : tt.localInstall}
                              </button>
                            ) : null}
                          </div>
                        )}
                      </li>
                    </ul>
                  );
                })()}
              </div>
            </div>
          ) : (
            <>
              <div className="voice-row">
                <span className="voice-label">{tt.localEngine}</span>
                <div className="voice-value">
                  {status.local.engine.installed ? (
                    <p className="small">
                      {status.local.engine.path}{' '}
                      {status.local.engine.version && <span className="muted">({status.local.engine.version})</span>}
                    </p>
                  ) : status.local.engine.supported ? (
                    <p className="muted small">{tt.localEngineMissing(formatBytes(status.local.engine.downloadSize ?? 0))}</p>
                  ) : (
                    <p className="muted small">{tt.localUnsupported}</p>
                  )}
                </div>
              </div>

              <div className="voice-row">
                <span className="voice-label">{tt.localModels}</span>
                <div className="voice-value">
                  <ul className="voice-models">
                    {status.local.models.map((m) => {
                      const [name, desc] = tt.localModelInfo[m.id];
                      const selected = status.local.model === m.id;
                      const canAct = !status.local.provided && !installing && !busy;
                      const warmup = selected && m.downloaded && status.local.engine.installed ? status.local.warmup : undefined;
                      const warmingThis =
                        warmup?.state === 'warming' &&
                        (!warmup.model || warmup.model === m.id) &&
                        (!warmup.backend || warmup.backend === status.local.activeBackend);
                      const warmedThis =
                        warmup?.state === 'ready' &&
                        (!warmup.model || warmup.model === m.id) &&
                        (!warmup.backend || warmup.backend === status.local.activeBackend) &&
                        warmup.ms !== undefined;
                      const failedWarmupThis =
                        warmup?.state === 'failed' &&
                        (!warmup.model || warmup.model === m.id) &&
                        (!warmup.backend || warmup.backend === status.local.activeBackend);
                      const needBytes =
                        (m.downloaded ? 0 : m.size) + (!status.local.engine.installed ? (status.local.engine.downloadSize ?? 0) : 0);
                      return (
                        <li key={m.id} className={`voice-model${selected ? ' selected' : ''}`}>
                          <div className="voice-model-copy">
                            <div className="voice-model-head">
                              <strong>{name}</strong>
                              <span className="muted small">{formatBytes(m.size)}</span>
                              {m.requiredMemoryBytes && (
                                <span className="muted small">{tt.localNeedMemory(formatBytes(m.requiredMemoryBytes))}</span>
                              )}
                              {m.fit && m.fit !== 'unknown' && (
                                <span className={`ollama-fit ${m.fit}`}>{t.settings.backends.ollama.fit[m.fit]}</span>
                              )}
                              {m.recommended && <span className="pill">{t.voice.recommended}</span>}
                              {selected && m.downloaded && status.local.engine.installed && (
                                <span className="pill ok">{t.voice.inUse}</span>
                              )}
                              {warmingThis && (
                                <span className="pill warn" style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                                  <LogoSpinner size={12} />
                                  {tt.localWarming}
                                </span>
                              )}
                              {warmedThis && <span className="pill ok">{tt.localWarmedUp(warmup.ms!)}</span>}
                              {failedWarmupThis && (
                                <span className="pill" style={{ color: 'var(--danger)' }}>
                                  {tt.localWarmupFailed}
                                </span>
                              )}
                              {!selected && m.downloaded && <span className="pill">{t.voice.downloaded}</span>}
                            </div>
                            <p className="muted small">{desc}</p>
                            {failedWarmupThis && warmup.error && (
                              <p className="small" style={{ color: 'var(--danger)', marginTop: 4 }}>
                                {warmup.error}
                              </p>
                            )}
                          </div>
                          {!status.local.provided && (
                            <div className="voice-model-actions">
                              {m.downloaded && status.local.engine.installed ? (
                                <>
                                  {failedWarmupThis && (
                                    <button
                                      type="button"
                                      className="ghost small-button"
                                      disabled={!canAct}
                                      onClick={() => void act(() => api.prepareTts())}
                                    >
                                      {tt.localWarmupRetry}
                                    </button>
                                  )}
                                  {!selected && (
                                    <button
                                      type="button"
                                      className="ghost small-button"
                                      disabled={!canAct}
                                      onClick={() => void act(() => api.updateTts({ localModel: m.id as TtsLocalModelId }), tt.saved)}
                                    >
                                      {t.voice.use}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="ghost small-button"
                                    disabled={!canAct}
                                    onClick={() => {
                                      if (!confirm(tt.localConfirmDelete(name))) return;
                                      void act(() => api.deleteTtsModel(m.id as TtsLocalModelId));
                                    }}
                                  >
                                    {tt.localDelete}
                                  </button>
                                </>
                              ) : status.local.engine.supported || status.local.engine.installed ? (
                                <button
                                  type="button"
                                  className="primary small-button"
                                  disabled={!canAct || m.fit === 'insufficient'}
                                  onClick={() => void act(() => api.installTts(m.id as TtsLocalModelId, status.local.activeBackend))}
                                >
                                  {needBytes > 0 ? tt.localInstallSize(formatBytes(needBytes)) : tt.localInstall}
                                </button>
                              ) : null}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </div>
              </div>
            </>
          )}

          {(job || (!status.local.provided && anyLocalDownloaded && !installing)) && (
            <div className="voice-row">
              <span className="voice-label" />
              <div className="voice-value">
                {job && (
                  <div className="voice-job">
                    <div className="voice-job-head">
                      <span className="small" style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        {installing && !job.total && <LogoSpinner size={12} />}
                        {job.step === 'model'
                          ? tt.localSteps.model(
                              job.backend === 'mlx-metal'
                                ? tt.localMlxModelTitle
                                : job.backend === 'qwen-cuda'
                                  ? tt.localCudaModelTitle
                                  : tt.localModelInfo[job.model][0],
                            )
                          : job.step === 'engine' && job.backend === 'mlx-metal'
                            ? tt.localSteps.mlxEngine
                            : job.step === 'engine' && job.backend === 'qwen-cuda'
                              ? tt.localSteps.cudaEngine
                              : tt.localSteps[job.step]}
                        {job.total && job.received !== undefined
                          ? ` (${Math.min(100, Math.round((job.received / job.total) * 100))}%)`
                          : ''}
                      </span>
                      {installing && (
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={busy}
                          onClick={() => void act(() => api.cancelTtsInstall())}
                        >
                          {tt.localCancel}
                        </button>
                      )}
                    </div>
                    {job.error && (
                      <p className="small" style={{ color: 'var(--danger)', marginTop: 4 }}>
                        {job.error}
                      </p>
                    )}
                  </div>
                )}

                {!status.local.provided && anyLocalDownloaded && !installing && (
                  <div style={{ marginTop: job ? 10 : 0 }}>
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={busy}
                      onClick={() => {
                        if (!confirm(tt.localConfirmUninstall)) return;
                        void act(() => api.uninstallTts(), tt.localRemoved);
                      }}
                    >
                      {tt.localUninstall}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* Speech depth */}
      <div className="voice-row">
        <span className="voice-label">{tt.depthLabel}</span>
        <div className="voice-value">
          <div className="segmented" role="radiogroup" aria-label={tt.depthLabel}>
            {TTS_SPEECH_DEPTHS.map((d) => (
              <button
                key={d}
                type="button"
                role="radio"
                aria-checked={status.speechDepth === d}
                className={status.speechDepth === d ? 'on' : ''}
                disabled={busy}
                onClick={() => status.speechDepth !== d && void act(() => api.updateTts({ speechDepth: d }), tt.saved)}
              >
                {tt.depths[d]}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Default speed */}
      <div className="voice-row">
        <span className="voice-label">{tt.rateLabel}</span>
        <div className="voice-value">
          <div className="tts-rate-row" role="radiogroup" aria-label={tt.rateLabel}>
            {TTS_RATES.map((r) => {
              const selected = Math.abs(status.rate - r) < 0.05;
              return (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`ghost small-button${selected ? ' on' : ''}`}
                  disabled={busy}
                  onClick={() => !selected && void act(() => api.updateTts({ rate: r }), tt.saved)}
                >
                  {tt.strip.rate(r)}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Checkboxes: Auto-read, distinct voices, speaker cue */}
      <div className="voice-row">
        <span className="voice-label">{tt.autoReadLabel}</span>
        <div className="voice-value">
          <label className="tts-check">
            <input
              type="checkbox"
              checked={status.autoRead}
              disabled={busy}
              onChange={(e) => void act(() => api.updateTts({ autoRead: e.target.checked }), tt.saved)}
            />
            <span>{tt.autoReadCheck}</span>
          </label>
        </div>
      </div>

      <div className="voice-row">
        <span className="voice-label">{tt.distinctVoicesLabel}</span>
        <div className="voice-value">
          <label className="tts-check">
            <input
              type="checkbox"
              checked={status.distinctVoices}
              disabled={busy}
              onChange={(e) => void act(() => api.updateTts({ distinctVoices: e.target.checked }), tt.saved)}
            />
            <span>{tt.distinctVoicesCheck}</span>
          </label>
        </div>
      </div>

      <div className="voice-row">
        <span className="voice-label">{tt.speakerCueLabel}</span>
        <div className="voice-value">
          <label className="tts-check">
            <input
              type="checkbox"
              checked={status.speakerCue}
              disabled={busy}
              onChange={(e) => void act(() => api.updateTts({ speakerCue: e.target.checked }), tt.saved)}
            />
            <span>{tt.speakerCueCheck}</span>
          </label>
        </div>
      </div>

      {/* Phase 3: Spoken briefing model */}
      <div className="voice-row">
        <span className="voice-label">{tt.briefingLabel}</span>
        <div className="voice-value">
          <select
            aria-label={tt.briefingLabel}
            value={status.briefing.model}
            disabled={busy}
            onChange={(e) => void act(() => api.updateTts({ briefingModel: e.target.value }), tt.saved)}
          >
            <option value="">{tt.briefingAuto}</option>
            <option value="none">{tt.briefingDigestOnly}</option>
            {status.briefing.available.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
          <p className="muted small" style={{ marginTop: 6 }}>
            {status.briefing.resolvedLabel ? tt.briefingResolved(status.briefing.resolvedLabel) : tt.briefingNoModel} {tt.briefingHint}
          </p>
        </div>
      </div>

      {/* Test playback */}
      <div className="tts-test-row">
        <button type="button" className="ghost small-button focus-digest-listen-btn" disabled={!status.ready} onClick={runTest}>
          {testing ? <StopSquareIcon size={14} /> : <SpeakerIcon size={15} />}
          <span>{testing ? tt.testStop : tt.testButton}</span>
        </button>
        {note && <span className="muted small">{note}</span>}
      </div>
    </section>
  );
}

import { useEffect, useRef, useState } from 'react';
import {
  TTS_MODES,
  TTS_OPENAI_VOICES,
  TTS_RATES,
  TTS_SPEECH_DEPTHS,
  type TtsGpuModelId,
  type TtsLocalBackendPref,
  type TtsLocalModelId,
  type TtsStatus,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { canRecord, Recorder } from '../recorder';
import { sectionId, settingsHref } from '../route';
import { primeAudioElement, ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot, useTtsStatus } from '../useTts';
import { formatBytes } from '../util';
import { encodeWav, isSilent, toBase64, WHISPER_RATE } from '../voice';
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
const REF_VOICE_MAX_BYTES = 5 * 1024 * 1024;
const REF_VOICE_MAX_RECORD_SEC = 10;

function isValidWavBytes(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 1024 &&
    bytes.length <= REF_VOICE_MAX_BYTES &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  );
}

/** Settings → Advanced → Voice output: system voice, cloud /audio/speech, local Kokoro/Qwen3-TTS neural TTS, and spoken briefings. */
export function TtsCard({ refreshKey = 0, active = true }: { refreshKey?: number; active?: boolean }) {
  const { t, lang } = useI18n();
  const tt = t.tts;
  const { status, setStatus, refresh, error } = useTtsStatus();
  const snap = useTtsSnapshot();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [cloudModel, setCloudModel] = useState('');
  const [refText, setRefText] = useState('');
  const [refError, setRefError] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordingSec, setRecordingSec] = useState(0);
  const [stagedAudioBase64, setStagedAudioBase64] = useState<string | null>(null);
  const [stagedLabel, setStagedLabel] = useState('');
  const [stagedPreviewUrl, setStagedPreviewUrl] = useState<string | null>(null);
  const [previewingRef, setPreviewingRef] = useState(false);
  const warmedAttemptRef = useRef<string>('');
  const recorderRef = useRef<Recorder | null>(null);
  const recordTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const previewObjectUrlRef = useRef<string | null>(null);
  const previewLoadingRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => setCloudModel(status?.cloud.model ?? ''), [status?.cloud.model]);
  useEffect(() => {
    if (!stagedAudioBase64) setRefText(status?.local.refVoice.text ?? '');
  }, [status?.local.refVoice.text, status?.local.refVoice.source, stagedAudioBase64]);
  useEffect(() => {
    if (active) void refresh();
  }, [active, refreshKey, refresh]);

  const stopRefPreview = () => {
    if (previewAudioRef.current) {
      previewAudioRef.current.onended = null;
      previewAudioRef.current.onerror = null;
      previewAudioRef.current.pause();
      previewAudioRef.current = null;
    }
    if (previewObjectUrlRef.current) {
      URL.revokeObjectURL(previewObjectUrlRef.current);
      previewObjectUrlRef.current = null;
    }
    setPreviewingRef(false);
  };

  const clearStagedRef = () => {
    stopRefPreview();
    if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
    setStagedAudioBase64(null);
    setStagedLabel('');
    setStagedPreviewUrl(null);
    setRefError('');
  };

  useEffect(() => {
    return () => {
      if (recordTimerRef.current !== null) window.clearInterval(recordTimerRef.current);
      recorderRef.current?.cancel();
      if (previewAudioRef.current) {
        previewAudioRef.current.onended = null;
        previewAudioRef.current.onerror = null;
        previewAudioRef.current.pause();
        previewAudioRef.current = null;
      }
      if (previewObjectUrlRef.current) {
        URL.revokeObjectURL(previewObjectUrlRef.current);
        previewObjectUrlRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
    };
  }, [stagedPreviewUrl]);

  // Proactively warm up the local neural TTS model when opening Settings with local mode already selected.
  useEffect(() => {
    if (!active || !status) return;
    if (status.mode !== 'local' || !status.local.ready || status.local.job?.state === 'running') return;
    if (status.local.warmup?.state !== 'idle') return;
    const key = `${status.local.activeBackend}:${status.local.gpuModel}:${status.local.model}:${status.local.engine.path ?? ''}`;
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
    status.local.engine.installed ||
    status.local.models.some((m) => m.downloaded) ||
    status.local.gpuModels.some((m) => m.downloaded) ||
    status.local.backends.some((b) => b.installed);

  const stopRecordingRef = async () => {
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    const rec = recorderRef.current;
    recorderRef.current = null;
    setRecording(false);
    setRecordingSec(0);
    if (!rec) return;
    try {
      const samples = await rec.stop();
      const durationSec = samples.length / WHISPER_RATE;
      if (durationSec < 2 || isSilent(samples, WHISPER_RATE)) {
        setRefError(tt.refVoiceTooShort);
        return;
      }
      const wavBytes = encodeWav(samples, WHISPER_RATE);
      if (!isValidWavBytes(wavBytes)) {
        setRefError(tt.refVoiceBadWav);
        return;
      }
      const previewBlob = new Blob([wavBytes.slice().buffer], { type: 'audio/wav' });
      const nextPreviewUrl = URL.createObjectURL(previewBlob);
      stopRefPreview();
      if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
      setStagedAudioBase64(toBase64(wavBytes));
      setStagedLabel(tt.refVoiceStagedRecord(durationSec.toFixed(1)));
      setStagedPreviewUrl(nextPreviewUrl);
      setRefError('');
      if (!refText.trim() || status.local.refVoice.source === 'builtin-tw') {
        setRefText(tt.refVoiceRecordSampleText);
      }
    } catch {
      setRefError(tt.refVoiceMicDenied);
    }
  };

  const startRecordingRef = async () => {
    setRefError('');
    stopRefPreview();
    const rec = new Recorder();
    recorderRef.current = rec;
    try {
      await rec.start();
      recordStartRef.current = Date.now();
      setRecording(true);
      setRecordingSec(0);
      recordTimerRef.current = window.setInterval(() => {
        const elapsed = Math.min(REF_VOICE_MAX_RECORD_SEC, Math.floor((Date.now() - recordStartRef.current) / 1000));
        setRecordingSec(elapsed);
        if (Date.now() - recordStartRef.current >= REF_VOICE_MAX_RECORD_SEC * 1000) {
          void stopRecordingRef();
        }
      }, 200);
    } catch {
      recorderRef.current = null;
      setRecording(false);
      setRefError(tt.refVoiceMicDenied);
    }
  };

  const handleUploadRefWav = async (file: File | undefined) => {
    if (!file) return;
    setRefError('');
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (!isValidWavBytes(buf)) {
        setRefError(tt.refVoiceBadWav);
        return;
      }
      const previewBlob = new Blob([buf.slice().buffer], { type: 'audio/wav' });
      const nextPreviewUrl = URL.createObjectURL(previewBlob);
      stopRefPreview();
      if (stagedPreviewUrl) URL.revokeObjectURL(stagedPreviewUrl);
      setStagedAudioBase64(toBase64(buf));
      setStagedLabel(tt.refVoiceStagedFile(file.name, formatBytes(buf.length)));
      setStagedPreviewUrl(nextPreviewUrl);
      if (status.local.refVoice.source === 'builtin-tw' && refText.trim() === status.local.refVoice.text) {
        setRefText('');
      }
    } catch {
      setRefError(tt.refVoiceBadWav);
    }
  };

  const toggleRefPreview = async () => {
    if (previewingRef) {
      stopRefPreview();
      return;
    }
    if (previewLoadingRef.current) return;
    previewLoadingRef.current = true;
    setRefError('');
    try {
      stopRefPreview();
      const audio = new Audio();
      audio.preload = 'auto';
      (audio as HTMLAudioElement & { playsInline?: boolean }).playsInline = true;
      audio.setAttribute?.('playsinline', '');
      previewAudioRef.current = audio;
      let url = stagedPreviewUrl;
      if (!url) {
        // Bless the audio element synchronously inside the tap gesture before awaiting the server WAV.
        primeAudioElement(audio);
        const blob = await api.ttsRefVoiceAudio();
        if (previewAudioRef.current !== audio) return;
        url = URL.createObjectURL(blob);
        previewObjectUrlRef.current = url;
      }
      audio.onended = null;
      audio.onerror = null;
      audio.pause();
      audio.muted = false;
      audio.src = url;
      setPreviewingRef(true);
      audio.onended = () => stopRefPreview();
      audio.onerror = () => stopRefPreview();
      await audio.play();
    } catch (e) {
      stopRefPreview();
      setRefError((e as Error).message);
    } finally {
      previewLoadingRef.current = false;
    }
  };

  const saveStagedRef = async () => {
    if (!stagedAudioBase64) return;
    const cleanText = refText.trim();
    if (!cleanText) {
      setRefError(tt.refVoiceNeedsText);
      return;
    }
    setBusy(true);
    setNote('');
    setRefError('');
    try {
      setStatus(await api.saveTtsRefVoice(stagedAudioBase64, cleanText));
      clearStagedRef();
      setNote(tt.refVoiceSaved);
    } catch (e) {
      setRefError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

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
                <a className="ghost small-button voice-link-btn" href={settingsHref('backends')}>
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
                    return ` · ${(hw.unifiedMemory ? tt.localUnifiedMemorySummary : tt.localGpuMemorySummary)(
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
            <>
              <div className="voice-row">
                <span className="voice-label">{tt.localModels}</span>
                <div className="voice-value">
                  {(() => {
                    const gpuBackend = status.local.activeBackend;
                    const gpuInfo = status.local.backends.find((b) => b.id === gpuBackend);
                    const canAct = !status.local.provided && !installing && !busy;
                    return (
                      <ul className="voice-models">
                        {status.local.gpuModels.map((m) => {
                          const [name, desc] = tt.localGpuModelInfo[m.id];
                          const selected = status.local.gpuModel === m.id;
                          const downloaded = m.downloaded;
                          const warmup = selected && downloaded ? status.local.warmup : undefined;
                          const warmingThis =
                            warmup?.state === 'warming' && warmup.backend === gpuBackend && (!warmup.gpuModel || warmup.gpuModel === m.id);
                          const warmedThis =
                            warmup?.state === 'ready' &&
                            warmup.backend === gpuBackend &&
                            (!warmup.gpuModel || warmup.gpuModel === m.id) &&
                            warmup.ms !== undefined;
                          const failedWarmupThis =
                            warmup?.state === 'failed' && warmup.backend === gpuBackend && (!warmup.gpuModel || warmup.gpuModel === m.id);
                          const insufficient = m.fit === 'insufficient';
                          const needBytes = gpuInfo?.installed ? m.size : (gpuInfo?.downloadSize ?? m.size);
                          return (
                            <li key={m.id} className={`voice-model${selected ? ' selected' : ''}`}>
                              <div className="voice-model-copy">
                                <div className="voice-model-head">
                                  <strong>{name}</strong>
                                  <span className="muted small">{formatBytes(m.size)}</span>
                                  <span className="muted small">
                                    {gpuBackend === 'qwen-cuda' && !status.local.hardware.unifiedMemory
                                      ? tt.localNeedVram(formatBytes(m.requiredMemoryBytes))
                                      : tt.localNeedMemory(formatBytes(m.requiredMemoryBytes))}
                                  </span>
                                  {m.fit !== 'unknown' && (
                                    <span className={`ollama-fit ${m.fit}`}>{t.settings.backends.ollama.fit[m.fit]}</span>
                                  )}
                                  {m.recommended && <span className="pill">{t.voice.recommended}</span>}
                                  {selected && downloaded && <span className="pill ok">{t.voice.inUse}</span>}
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
                                  {!selected && downloaded && <span className="pill">{t.voice.downloaded}</span>}
                                </div>
                                <p className="muted small">{desc}</p>
                                {insufficient && !downloaded && gpuInfo?.availableMemoryBytes !== undefined && (
                                  <p className="small" style={{ color: 'var(--danger)', marginTop: 4 }}>
                                    {tt.localMemoryInsufficient(
                                      formatBytes(m.requiredMemoryBytes),
                                      formatBytes(gpuInfo.availableMemoryBytes),
                                    )}
                                  </p>
                                )}
                                {gpuInfo?.problem && !downloaded && !gpuInfo.installed && (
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
                                  {downloaded ? (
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
                                          onClick={() => void act(() => api.updateTts({ localGpuModel: m.id as TtsGpuModelId }), tt.saved)}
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
                                          void act(() => api.deleteTtsGpuModel(m.id as TtsGpuModelId));
                                        }}
                                      >
                                        {tt.localDelete}
                                      </button>
                                    </>
                                  ) : gpuInfo?.supported ? (
                                    <button
                                      type="button"
                                      className="primary small-button"
                                      disabled={!canAct || insufficient}
                                      onClick={() => void act(() => api.installTts(status.local.model, gpuBackend, m.id as TtsGpuModelId))}
                                    >
                                      {tt.localInstallSize(formatBytes(needBytes))}
                                    </button>
                                  ) : null}
                                </div>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    );
                  })()}
                </div>
              </div>

              {status.local.gpuModel === 'qwen3-base-0.6b' && (
                <div className="voice-row">
                  <span className="voice-label">{tt.refVoiceLabel}</span>
                  <div className="voice-value">
                    <div className="tts-ref-box">
                      <div className="tts-ref-head">
                        <span className={`pill ${status.local.refVoice.source === 'custom' ? 'ok' : ''}`}>
                          {status.local.refVoice.source === 'custom' ? tt.refVoiceCustomBadge : tt.refVoiceBuiltinBadge}
                        </span>
                        {status.local.refVoice.customBytes !== undefined && (
                          <span className="muted small">{formatBytes(status.local.refVoice.customBytes)}</span>
                        )}
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={busy || recording}
                          onClick={() => void toggleRefPreview()}
                        >
                          {previewingRef ? tt.refVoicePreviewStop : tt.refVoicePreview}
                        </button>
                      </div>

                      <p className="muted small">{tt.refVoiceHint}</p>

                      {recording && <p className="small tts-ref-prompt">{tt.refVoiceRecordPrompt}</p>}

                      <div className="tts-ref-actions">
                        {canRecord() && (
                          <button
                            type="button"
                            className={`small-button ${recording ? 'primary' : 'ghost'}`}
                            disabled={busy}
                            onClick={() => (recording ? void stopRecordingRef() : void startRecordingRef())}
                          >
                            {recording ? tt.refVoiceRecordingStop(recordingSec) : tt.refVoiceRecord}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ghost small-button"
                          disabled={busy || recording}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          {tt.refVoiceUpload}
                        </button>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept=".wav,audio/wav"
                          style={{ display: 'none' }}
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = '';
                            void handleUploadRefWav(f);
                          }}
                        />
                        {status.local.refVoice.source === 'custom' && !stagedAudioBase64 && (
                          <button
                            type="button"
                            className="ghost small-button"
                            disabled={busy || recording}
                            onClick={() => {
                              stopRefPreview();
                              void act(() => api.resetTtsRefVoice(), tt.refVoiceResetDone);
                            }}
                          >
                            {tt.refVoiceReset}
                          </button>
                        )}
                      </div>

                      {stagedAudioBase64 ? (
                        <div className="tts-ref-stage">
                          <span className="small">{stagedLabel}</span>
                          <label className="tts-ref-field">
                            <span className="muted small">{tt.refVoiceTranscriptLabel}</span>
                            <textarea
                              className="tts-ref-transcript"
                              rows={2}
                              maxLength={300}
                              value={refText}
                              placeholder={tt.refVoiceTranscriptPlaceholder}
                              disabled={busy}
                              onChange={(e) => setRefText(e.target.value)}
                            />
                          </label>
                          <div className="tts-ref-actions">
                            <button
                              type="button"
                              className="primary small-button"
                              disabled={busy || !refText.trim()}
                              onClick={() => void saveStagedRef()}
                            >
                              {tt.refVoiceSave}
                            </button>
                            <button type="button" className="ghost small-button" disabled={busy} onClick={clearStagedRef}>
                              {tt.refVoiceDiscard}
                            </button>
                          </div>
                        </div>
                      ) : status.local.refVoice.source === 'custom' ? (
                        <div className="tts-ref-stage">
                          <label className="tts-ref-field">
                            <span className="muted small">{tt.refVoiceTranscriptLabel}</span>
                            <textarea
                              className="tts-ref-transcript"
                              rows={2}
                              maxLength={300}
                              value={refText}
                              placeholder={tt.refVoiceTranscriptPlaceholder}
                              disabled={busy}
                              onChange={(e) => setRefText(e.target.value)}
                            />
                          </label>
                          {refText.trim() && refText.trim() !== status.local.refVoice.text && (
                            <div className="tts-ref-actions">
                              <button
                                type="button"
                                className="primary small-button"
                                disabled={busy}
                                onClick={() => void act(() => api.updateTts({ localRefVoiceText: refText.trim() }), tt.saved)}
                              >
                                {tt.refVoiceSaveText}
                              </button>
                            </div>
                          )}
                        </div>
                      ) : (
                        <p className="muted small tts-ref-quote">
                          {tt.refVoiceTranscriptLabel}: {status.local.refVoice.text}
                        </p>
                      )}

                      {refError && (
                        <p className="small" style={{ color: 'var(--danger)' }}>
                          {refError}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </>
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
                              job.gpuModel
                                ? tt.localGpuModelInfo[job.gpuModel][0]
                                : job.backend === 'mlx-metal'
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

      {/* Checkboxes: Auto-read, stream-read, distinct voices, speaker cue */}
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
        <span className="voice-label">{tt.streamReadLabel}</span>
        <div className="voice-value">
          <label className="tts-check">
            <input
              type="checkbox"
              checked={status.streamRead}
              disabled={busy}
              onChange={(e) => void act(() => api.updateTts({ streamRead: e.target.checked }), tt.saved)}
            />
            <span>{tt.streamReadCheck}</span>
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

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import type { TtsStatus } from '../shared/types';
import { api } from './api';
import { ttsPlayer, type TtsPlayerSnapshot } from './ttsPlayer';

/** Subscribes to live TTS playback state (`useSyncExternalStore`). */
export function useTtsSnapshot(): TtsPlayerSnapshot {
  return useSyncExternalStore(ttsPlayer.subscribe, ttsPlayer.getSnapshot, ttsPlayer.getSnapshot);
}

/** Loads and polls voice output (TTS) status (every second while a local TTS install is running). */
export function useTtsStatus() {
  const [status, setStatus] = useState<TtsStatus | null>(null);
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const next = await api.tts();
      setStatus(next);
      ttsPlayer.syncStatus(next);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const busy = status?.local.job?.state === 'running' || status?.local.warmup?.state === 'warming';
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void refresh(), 800);
    return () => clearInterval(timer);
  }, [busy, refresh]);

  const updateStatus = useCallback((next: TtsStatus) => {
    setStatus(next);
    ttsPlayer.syncStatus(next);
  }, []);

  return { status, setStatus: updateStatus, refresh, error };
}

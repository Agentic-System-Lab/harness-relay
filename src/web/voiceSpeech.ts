// Browser speech synthesis helper (TTS) for spoken voice-control feedback.
// Safe in non-DOM test environments and cleanly cancellable on barge-in.

import type { Lang } from '../shared/types';

/** Whether this browser exposes the Web Speech synthesis API. */
export function canSpeak(): boolean {
  return typeof window !== 'undefined' && typeof window.speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance !== 'undefined';
}

/** Stop any speech currently playing or queued. Does NOT stop any running agent team. */
export function stopSpeaking(): void {
  if (!canSpeak()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    /* synthesis unavailable */
  }
}

/** Whether the browser is currently speaking aloud. */
export function isSpeaking(): boolean {
  if (!canSpeak()) return false;
  try {
    return window.speechSynthesis.speaking;
  } catch {
    return false;
  }
}

/** Speak `text` aloud in `lang`, cancelling any previous utterance first. */
export function speakText(text: string, lang: Lang, opts?: { onStart?: () => void; onEnd?: () => void }): boolean {
  const cleaned = text.trim();
  if (!cleaned || !canSpeak()) return false;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(cleaned);
    utterance.lang = lang === 'zh-TW' ? 'zh-TW' : 'en-US';
    utterance.rate = lang === 'zh-TW' ? 1.05 : 1.0;
    if (opts?.onStart) utterance.onstart = opts.onStart;
    if (opts?.onEnd) {
      utterance.onend = opts.onEnd;
      utterance.onerror = opts.onEnd;
    }
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}

// The meeting panel's decisions about the speech engines, apart from the component so they can be tested.

import type { DiarizationStatus, MeetingStatus, VoiceStatus } from '../shared/types';

/**
 * Whether the panel starts the speech engines ahead of recording (`POST /api/voice/prepare`): while the
 * meeting has yet to start or is paused, once something is ready to start. Never while it records (the
 * engines already work, and a warm-up would compete with the live diarization) or once it ended.
 */
export function warmsSpeechEngines(status: MeetingStatus, voiceReady: boolean, diarizationReady: boolean): boolean {
  return (status === 'prep' || status === 'paused') && (voiceReady || diarizationReady);
}

/**
 * Whether the voice engine's install button also installs multi-speaker diarization: only when it says
 * so (diarization offered for this computer and not installed yet, nor provided with the installation,
 * whose files are never installed here). One the user installed and turned off stays off.
 */
export function installsDiarizationWithVoice(diarization: DiarizationStatus | undefined): boolean {
  return Boolean(diarization?.supported && !diarization.installed && !diarization.provided);
}

/**
 * What a meeting note's setup box asks for before recording. Voice input: a cloud model to set up, its install,
 * or, when its files come with the installation (`provided`), Settings alone, as nothing here installs them.
 * Then, once voice input is ready, speaker separation: its install, or turning it on; nothing when it is not
 * included with the installation's files.
 */
export function meetingSetupAsks(v: VoiceStatus | null | undefined): {
  voice?: 'cloud' | 'install' | 'provided';
  diarization?: 'install' | 'enable';
} {
  if (!v) return {};
  if (!v.ready) return { voice: v.mode === 'cloud' ? 'cloud' : v.provided ? 'provided' : 'install' };
  const d = v.diarization;
  if (!d?.supported || (d.installed && d.enabled)) return {};
  if (d.installed) return { diarization: 'enable' };
  return d.provided ? {} : { diarization: 'install' };
}

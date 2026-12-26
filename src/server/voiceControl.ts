// Server-side voice control: optional model-assisted command parsing (using Settings → Members → Model connections)
// and OpenAI Realtime WebRTC SDP exchange (keeping the OpenAI API key strictly on the server).

import { randomBytes } from 'node:crypto';
import type { Lang, VoiceParseRequest, VoiceParseResponse, VoiceRealtimeSessionResponse } from '../shared/types';
import {
  HOST_COPILOT_REALTIME_TOOLS,
  VOICE_REALTIME_TOOLS,
  parseVoiceCommand,
  realtimeSessionInstructions,
  validateVoiceToolCall,
} from '../shared/voiceControl';
import { API_BACKEND_HOST } from './backends';
import { HttpError } from './errors';
import { currentLang, t } from './i18n';
import { llmComplete, llmTarget, type LlmDeps } from './llmQuery';
import { pinnedSend } from './oauth/net';
import type { SettingsStore } from './settings';

const REALTIME_TIMEOUT_MS = 20_000;
const PARSE_TIMEOUT_MS = 15_000;
const MAX_SDP_BYTES = 128 * 1024;

/** Injectable network dependencies for offline unit tests. */
export interface VoiceControlDeps {
  send?: typeof pinnedSend;
  llmDeps?: LlmDeps;
}

/** Build a multipart/form-data payload for OpenAI's `POST /v1/realtime/calls` SDP exchange. */
export function buildRealtimeMultipart(
  sdp: string,
  session: Record<string, unknown>,
  boundary = `relay-${randomBytes(12).toString('hex')}`,
): { contentType: string; body: string } {
  const crlf = '\r\n';
  const sessionJson = JSON.stringify(session);
  const body =
    `--${boundary}${crlf}` +
    `Content-Disposition: form-data; name="sdp"${crlf}` +
    `Content-Type: application/sdp${crlf}${crlf}` +
    `${sdp}${crlf}` +
    `--${boundary}${crlf}` +
    `Content-Disposition: form-data; name="session"${crlf}` +
    `Content-Type: application/json${crlf}${crlf}` +
    `${sessionJson}${crlf}` +
    `--${boundary}--${crlf}`;
  return { contentType: `multipart/form-data; boundary=${boundary}`, body };
}

/** Extract a JSON object from a model reply (handling optional ```json fences). */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed) ?? '';
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Parse a spoken utterance into a validated `VoiceCommand`.
 * Always runs the deterministic local rule parser first; only calls the user's configured
 * `parserModel` when the utterance does not match a local rule.
 */
export async function parseVoiceUtterance(
  settings: SettingsStore,
  req: VoiceParseRequest,
  deps: VoiceControlDeps = {},
): Promise<VoiceParseResponse> {
  const text = req.text.trim();
  const local = parseVoiceCommand(text);
  if (local.type !== 'unknown' || !text) {
    return { command: local, source: 'rules' };
  }

  const parserModel = settings.voice.parserModel.trim();
  if (!parserModel) {
    return { command: local, source: 'rules' };
  }

  let target;
  try {
    target = llmTarget(settings.backends.forRun(), parserModel);
  } catch {
    return { command: local, source: 'rules' };
  }

  const titles = (req.conversationTitles ?? [])
    .slice(0, 20)
    .map((c) => `- ${c.title} (${c.id})`)
    .join('\n');

  const system = [
    'Classify a spoken voice command for Harness Relay into ONE JSON object: {"tool":"<name>","args":{...}}.',
    'Allowed tools: new_chat, list_conversations, switch_conversation, send_message, stop_conversation, list_waiting, read_latest_reply, open_decision, approve_once, confirm_team, unknown.',
    'Forbidden actions: if the user asks to delete a conversation, send an outbox/email item, or permanently/always allow permissions, return {"tool":"forbidden","args":{"action":"delete_conversation"|"send_outbox"|"approve_always"}}.',
    'If the utterance is a normal chat message to the active team rather than an app command, return {"tool":"unknown","args":{"text":"<original>"}}.',
    'Output JSON only, with no explanation.',
  ].join('\n');

  const prompt = [
    `Active conversation ID: ${req.activeConversationId ?? 'none'}`,
    titles ? `Recent conversations:\n${titles}` : '',
    `Spoken utterance: ${text}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  try {
    const answer = await llmComplete(target, { system, prompt, maxTokens: 220 }, AbortSignal.timeout(PARSE_TIMEOUT_MS), deps.llmDeps);
    const obj = parseJsonObject(answer.text);
    const tool = typeof obj?.tool === 'string' ? obj.tool : '';
    if (!tool || tool === 'unknown') return { command: local, source: 'model' };
    const validated = validateVoiceToolCall(tool, obj?.args);
    if (validated.type === 'unknown') return { command: local, source: 'model' };
    return { command: validated, source: 'model' };
  } catch {
    // Fall back gracefully to the deterministic result so voice control never breaks on a transient LLM error.
    return { command: local, source: 'rules' };
  }
}

/**
 * Exchange a browser WebRTC SDP offer with OpenAI Realtime (`POST https://api.openai.com/v1/realtime/calls`),
 * keeping the user's OpenAI API key strictly on the Harness Relay server.
 */
export async function createRealtimeVoiceSession(
  settings: SettingsStore,
  sdpOffer: string,
  lang: Lang = currentLang(),
  deps: VoiceControlDeps = {},
): Promise<VoiceRealtimeSessionResponse> {
  const sdp = sdpOffer.trim();
  if (!sdp || sdp.length > MAX_SDP_BYTES || !sdp.includes('v=0')) {
    throw new HttpError(400, t().voiceRealtimeBadSdp);
  }
  const key = settings.backends.forRun().apis.openai;
  if (!key) {
    throw new HttpError(503, t().voiceRealtimeNeedsOpenAiKey);
  }

  const v = settings.voice;
  const hcMode = settings.hostCopilot()?.mode ?? 'off';
  const tools = hcMode === 'off' ? [...VOICE_REALTIME_TOOLS] : [...VOICE_REALTIME_TOOLS, ...HOST_COPILOT_REALTIME_TOOLS];
  const session = {
    type: 'realtime',
    model: v.realtimeModel,
    instructions: realtimeSessionInstructions(lang, hcMode),
    audio: {
      input: {
        turn_detection: {
          type: 'server_vad',
          interrupt_response: true,
        },
      },
      output: {
        voice: v.realtimeVoice,
      },
    },
    tools,
    tool_choice: 'auto',
  };

  const { contentType, body } = buildRealtimeMultipart(sdp, session);
  const url = new URL(`https://${API_BACKEND_HOST.openai}/v1/realtime/calls`);
  const send = deps.send ?? pinnedSend;

  let res: Response;
  let answerText: string;
  try {
    res = await send(
      url,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'Content-Type': contentType,
          Accept: 'application/sdp, application/json',
        },
        body,
        timeoutMs: REALTIME_TIMEOUT_MS,
      },
      undefined,
    );
    answerText = await res.text();
  } catch (err) {
    throw new HttpError(503, t().voiceRealtimeFailed((err as Error).message));
  }

  if (res.status < 200 || res.status > 299) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(answerText) as { error?: { message?: string } | string };
      const msg = typeof parsed.error === 'string' ? parsed.error : parsed.error?.message;
      if (msg) detail = msg;
    } catch {
      const compact = answerText.replace(/\s+/g, ' ').trim().slice(0, 240);
      if (compact) detail = compact;
    }
    throw new HttpError(503, t().voiceRealtimeFailed(detail));
  }

  if (!answerText.includes('v=0')) {
    throw new HttpError(503, t().voiceRealtimeFailed('missing SDP answer'));
  }

  return {
    sdp: answerText,
    model: v.realtimeModel,
    voice: v.realtimeVoice,
  };
}

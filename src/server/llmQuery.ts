import { API_BACKEND_LABEL, isApiBackend, parseBackendModel, type ApiBackend } from '../shared/types';
import type { RunBackends } from './agents/types';
import { API_BACKEND_HOST } from './backends';
import type { ProviderRequest } from './oauth/broker';
import { pinnedSend, resolveAddresses, SYSTEM_NET, type McpNet } from './oauth/net';
import { isLocalHost, isLoopbackHost, localAddresses, relayPorts } from './relaySandbox';

/*
 * The sub-model RLM mode's `llm_query()` asks (`RELAY_RLM=<backend>/<model>`, `runCode.ts`): one plain
 * completion with no tools, on a model connection of Settings → Members → Model connections (OpenAI's, Anthropic's
 * or xAI's API key, or one of the user's own OpenAI-compatible endpoints). The only inference request
 * Harness Relay makes itself; every other one is a CLI's.
 *
 * The key stays in the server: it goes only to the backend's own host (the API's, or the endpoint's
 * address as Settings checked it), over a connection of its own to the addresses looked up, following no
 * redirect (`pinnedSend()`), and never to the runner, its sandbox or what the agent is told. An endpoint
 * on one of Harness Relay's own ports is refused, as when Settings lists its models (`endpointModels.ts`).
 */

/** Where a sub-model's requests go, with its key. */
export interface LlmTarget {
  /** Its id, as `RELAY_RLM` names it: `<backend>/<model>`. */
  id: string;
  kind: ApiBackend | 'endpoint';
  /** The model's own name, as its backend serves it. */
  model: string;
  url: URL;
  key?: string;
}

/** One inline image attached to a multimodal `LlmRequest` (never written to disk). */
export interface LlmImage {
  mime: 'image/jpeg' | 'image/png';
  base64: string;
}

/** One question to the sub-model. */
export interface LlmRequest {
  prompt: string;
  system?: string;
  maxTokens: number;
  /** Optional inline images for multimodal VLM calls (e.g. Labs Proactive Observer). */
  images?: readonly LlmImage[];
}

/**
 * Its answer: the text, what it cost in tokens as the backend reports them, and whether it was cut at
 * `maxTokens`; through a CLI (`cliSubModel.ts`), also its cost in US dollars where the CLI reports one.
 */
export interface LlmAnswer {
  text: string;
  inputTokens: number;
  outputTokens: number;
  truncated: boolean;
  costUsd?: number;
}

/** How long one question may take. */
export const LLM_TIMEOUT_MS = 120_000;

/** Characters of Chinese, Japanese and Korean (their scripts, punctuation and full-width forms). */
const WIDE_CHARS = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/gu;

/** Characters of any other text to a token, cautiously: English and code run nearer four. */
export const CHARS_PER_TOKEN = 3;

/**
 * A cautious count of the tokens `text` takes for a sub-model whose tokenizer Harness Relay does not
 * know: each character of Chinese, Japanese or Korean as one token (today's tokenizers give most of
 * them one or less; an older one may give more), and other characters `CHARS_PER_TOKEN` to a token,
 * rounded up.
 */
export function promptTokens(text: string): number {
  const wide = text.match(WIDE_CHARS)?.length ?? 0;
  return wide + Math.ceil((text.length - wide) / CHARS_PER_TOKEN);
}

/** The most an answer may be, in bytes. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

/**
 * Where `id` (`<backend>/<model>`) is asked, from the model connections set up now. Throws, saying what
 * to set up, when it is not one or its backend is not set up.
 */
export function llmTarget(backends: RunBackends, id: string): LlmTarget {
  const parsed = parseBackendModel(id);
  if (!parsed) throw new Error(`${id} is not a model as <backend>/<model>`);
  if (isApiBackend(parsed.backend)) {
    const key = backends.apis[parsed.backend];
    if (!key) throw new Error(`no ${API_BACKEND_LABEL[parsed.backend]} API key is set up in Settings → Members → Model connections`);
    const path = parsed.backend === 'anthropic' ? '/v1/messages' : '/v1/chat/completions';
    return { id, kind: parsed.backend, model: parsed.model, url: new URL(`https://${API_BACKEND_HOST[parsed.backend]}${path}`), key };
  }
  const endpoint = backends.endpoints.find((e) => e.id === parsed.backend);
  if (!endpoint) throw new Error(`the model connection ${parsed.backend} is not set up in Settings → Members → Model connections`);
  return {
    id,
    kind: 'endpoint',
    model: parsed.model,
    // Its base URL has passed `validEndpointUrl()`: http(s), no credentials, query or fragment, no trailing slash.
    url: new URL(`${endpoint.baseUrl}/chat/completions`),
    ...(endpoint.apiKey ? { key: endpoint.apiKey } : {}),
  };
}

/** The request for `req` in the backend's own API: Anthropic's Messages, else OpenAI's Chat Completions. */
export function llmRequest(target: LlmTarget, req: LlmRequest): ProviderRequest {
  const json = { 'Content-Type': 'application/json', Accept: 'application/json', 'Accept-Encoding': 'identity' };
  const images = req.images && req.images.length > 0 ? req.images : undefined;
  if (target.kind === 'anthropic') {
    const content = images
      ? [
          ...images.map((img) => ({
            type: 'image',
            source: { type: 'base64', media_type: img.mime, data: img.base64 },
          })),
          { type: 'text', text: req.prompt },
        ]
      : req.prompt;
    return {
      method: 'POST',
      headers: { ...json, 'x-api-key': target.key ?? '', 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: target.model,
        max_tokens: req.maxTokens,
        ...(req.system ? { system: req.system } : {}),
        messages: [{ role: 'user', content }],
      }),
      timeoutMs: LLM_TIMEOUT_MS,
    };
  }
  const content = images
    ? [
        { type: 'text', text: req.prompt },
        ...images.map((img) => ({
          type: 'image_url',
          image_url: { url: `data:${img.mime};base64,${img.base64}` },
        })),
      ]
    : req.prompt;
  return {
    method: 'POST',
    headers: { ...json, ...(target.key ? { Authorization: `Bearer ${target.key}` } : {}) },
    body: JSON.stringify({
      model: target.model,
      messages: [...(req.system ? [{ role: 'system', content: req.system }] : []), { role: 'user', content }],
      // OpenAI's own API takes the newer name; xAI's and the endpoints (vLLM, Ollama…) the older one.
      ...(target.kind === 'openai' ? { max_completion_tokens: req.maxTokens } : { max_tokens: req.maxTokens }),
      stream: false,
    }),
    timeoutMs: LLM_TIMEOUT_MS,
  };
}

/**
 * Resolves `target` and verifies all resolved IP addresses are loopback on this machine.
 * Returns the pinned loopback address list (to pass into `llmComplete(..., { pinnedAddresses })`
 * so a `*.localhost` DNS rebinding resolver cannot swap IPs between check and send), or
 * `undefined` if the target is hosted/remote or resolves to any non-loopback address.
 */
export async function resolveLoopbackLlmAddresses(
  target: LlmTarget,
  deps: Pick<LlmDeps, 'net'> = defaultDeps,
): Promise<string[] | undefined> {
  if (target.kind !== 'endpoint') return undefined;
  if (!isLoopbackHost(target.url.hostname)) return undefined;
  try {
    const addrs = await resolveAddresses(target.url, deps.net);
    return addrs.length > 0 && addrs.every((a) => isLoopbackHost(a)) ? addrs : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks whether `target` resolves strictly to loopback addresses on this machine.
 * Hosted API backends (`openai`, `anthropic`, `xai`) are always non-local; custom endpoints
 * must have a loopback hostname AND resolve only to loopback addresses (preventing DNS rebinding).
 */
export async function isLocalLlmTarget(target: LlmTarget, deps: Pick<LlmDeps, 'net'> = defaultDeps): Promise<boolean> {
  return (await resolveLoopbackLlmAddresses(target, deps)) !== undefined;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);

/** The text of a message's content: a string, or the text parts of a list of them. */
function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((p) =>
      p && typeof p === 'object' && (p as { type?: unknown }).type === 'text' ? String((p as { text?: unknown }).text ?? '') : '',
    )
    .join('');
}

/** An answer in the backend's own API, read; throws when it is not one. */
export function llmAnswer(target: LlmTarget, body: unknown): LlmAnswer {
  const o = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const usage = (o.usage && typeof o.usage === 'object' ? o.usage : {}) as Record<string, unknown>;
  if (target.kind === 'anthropic') {
    if (!Array.isArray(o.content)) throw new Error(`${target.id} answered with no content`);
    return {
      text: contentText(o.content),
      inputTokens: num(usage.input_tokens),
      outputTokens: num(usage.output_tokens),
      truncated: o.stop_reason === 'max_tokens',
    };
  }
  const choice = Array.isArray(o.choices) ? (o.choices[0] as Record<string, unknown> | undefined) : undefined;
  const message = choice?.message as Record<string, unknown> | undefined;
  if (!message) throw new Error(`${target.id} answered with no message`);
  return {
    text: contentText(message.content),
    inputTokens: num(usage.prompt_tokens),
    outputTokens: num(usage.completion_tokens),
    truncated: choice?.finish_reason === 'length',
  };
}

/** A response's body as text, at most `max` bytes (more is refused), its reading cancelled by `signal`. */
async function bodyText(res: Response, max: number, signal?: AbortSignal): Promise<string> {
  if (!res.body) return '';
  const reader = res.body.getReader();
  // Cancelled when the run ends: what is left of the answer is not read.
  signal?.addEventListener('abort', () => void reader.cancel().catch(() => undefined), { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error(`the answer is larger than ${max / (1024 * 1024)} MB`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Why a backend refused a question: its status and its own message (never the request, which holds the key). */
function refusal(target: LlmTarget, status: number, text: string): Error {
  let message = '';
  try {
    const err = (JSON.parse(text) as { error?: unknown }).error;
    message =
      typeof err === 'string'
        ? err
        : typeof (err as { message?: unknown })?.message === 'string'
          ? (err as { message: string }).message
          : '';
  } catch {
    /* not JSON */
  }
  const said = (message || text).replace(/\s+/g, ' ').trim().slice(0, 300);
  return new Error(`${target.id} answered ${status}${said ? `: ${said}` : ''}`);
}

/** What `llmComplete` needs (swapped in tests). */
export interface LlmDeps {
  send: typeof pinnedSend;
  net: McpNet;
  relayPorts: () => number[];
  own: () => string[];
}

const defaultDeps: LlmDeps = { send: pinnedSend, net: SYSTEM_NET, relayPorts, own: localAddresses };

/** Ask the sub-model one question. Throws with a reason the agent can be told (never the key). */
export async function llmComplete(
  target: LlmTarget,
  req: LlmRequest,
  signal: AbortSignal,
  deps: LlmDeps = defaultDeps,
  opts?: { pinnedAddresses?: readonly string[] },
): Promise<LlmAnswer> {
  // The run's end ends the request itself (its connection closed, so the backend stops), not only the wait.
  let stop!: (err: Error) => void;
  const stopped = new Promise<never>((_resolve, reject) => (stop = reject));
  stopped.catch(() => undefined);
  const onAbort = () => stop(new Error('the run ended'));
  if (signal.aborted) throw new Error('the run ended');
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const port = Number(target.url.port || (target.url.protocol === 'https:' ? 443 : 80));
    let addresses: string[] | undefined = opts?.pinnedAddresses ? [...opts.pinnedAddresses] : undefined;
    if (target.kind === 'endpoint' && deps.relayPorts().includes(port)) {
      // A name that leads to this computer on one of Harness Relay's own ports, as Settings refuses it.
      addresses ??= await Promise.race([resolveAddresses(target.url, deps.net), stopped]);
      const own = deps.own();
      if (addresses.some((a) => isLocalHost(a, own))) throw new Error(`${target.id}'s endpoint is one of Harness Relay's own ports`);
    }
    const res = await Promise.race([deps.send(target.url, { ...llmRequest(target, req), signal }, addresses), stopped]);
    const text = await Promise.race([bodyText(res, MAX_ANSWER_BYTES, signal), stopped]);
    if (res.status < 200 || res.status > 299) throw refusal(target, res.status, text);
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(`${target.id} answered with something other than JSON`);
    }
    return llmAnswer(target, body);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

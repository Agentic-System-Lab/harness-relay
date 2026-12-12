import { readFileSync, statSync } from 'node:fs';
import {
  TOOL_CALL_KINDS,
  type AgentLimits,
  type ApiBackend,
  type ApprovalAnswer,
  type ApprovalKind,
  type NativeItemsOff,
  type NativeOnPart,
  type NativePart,
  type Permission,
  type PlanEntry,
  type Provider,
  type ToolCallKind,
} from '../../shared/types';
import type { RunErrorKind, TokenLimits } from '../../shared/types';
import { programFile } from '../cliVersion';
import { CONFIG } from '../config';
import type { TurnHooks } from '../hooks';
import type { WriteGuard } from '../writeGuard';

/** Normalised events every CLI adapter emits while an agent is working. */
export type AgentEvent =
  | { type: 'session'; sessionId: string }
  /** A chunk of reply text. Consecutive chunks belong to the same text block. */
  | { type: 'text'; text: string }
  /** The current text block is finished; the next `text` starts a new block. */
  | { type: 'text_end' }
  /** A chunk of the agent's reasoning (consecutive chunks join up). */
  | { type: 'thinking'; text: string }
  /** The agent's plan / to-do list, replacing the previous one. */
  | { type: 'plan'; entries: PlanEntry[] }
  /**
   * `kind`: what the call does, when the CLI says or its adapter can tell (`toolCallKind()`).
   * `parentId`: the id of the call that started the subagent making this one (its `tool_start`'s id),
   * for a subagent's call; the chat shows it inside that call. `agent` and `model`: on a call that
   * starts a subagent, its name and model, when the CLI says. A second `tool_start` with the same id
   * updates the call's detail, agent and model.
   */
  | {
      type: 'tool_start';
      id: string;
      name: string;
      detail?: string;
      kind?: ToolCallKind;
      parentId?: string;
      agent?: string;
      model?: string;
    }
  /**
   * `error`: the CLI's stated reason when a call failed or was refused (shown under the tool).
   * `output`: the end of what the call returned.
   * `detail`: what the call was about, when the CLI only says so once it is done (a web search's
   * query); it replaces the one from `tool_start`.
   */
  | { type: 'tool_end'; id: string; ok: boolean; error?: string; output?: string; detail?: string }
  /**
   * What the CLI reports about its own run, not the agent's words: it compacted the context, retried a
   * request, switched models. Shown as Harness Relay's note in the reply, never forwarded as the agent's.
   */
  | { type: 'notice'; text: string };

/** Something an agent wants to do that its permission does not cover. */
export interface ApprovalRequest {
  kind: ApprovalKind;
  /** The command, file path or URL. */
  detail?: string;
  /** The agent's own description of why / what (often its tool-call description). */
  reason?: string;
  /** The tool's name, for kind "other". */
  tool?: string;
  /** The command exactly as the CLI will run it, when `detail` is a tidied-up form for display. */
  command?: string;
  /** Allowing it runs the command outside the CLI's sandbox. */
  outsideSandbox?: boolean;
  /**
   * Asked in a read-only conversation by an agent in Harness Relay's own sandbox, which keeps it from
   * writing whatever the answer: allowing it cannot lift read-only.
   */
  readOnlySandbox?: boolean;
  /** Nothing tells this request from another (a call the agent names in no way): no rule keys, no "always allow". */
  noRule?: boolean;
  /** Allowing it writes nothing in the working directory (a call of Harness Relay's own tools): it takes no folder lock. */
  noLock?: boolean;
  /**
   * A network connection a command in the CLI's sandbox wants to open: only its host (`detail`) is known,
   * not what the command sends or why (`reason` is Harness Relay's own words). "Approve for me" tells the
   * lead agent so.
   */
  connection?: boolean;
  /** More access for the rest of the turn (Codex's permissions request): "Approve for me" never grants it for the user. */
  grant?: boolean;
}

export interface RunOptions {
  bin: string;
  env: NodeJS.ProcessEnv;
  prompt: string;
  /** Role briefing, injected through each CLI's system-prompt mechanism. */
  systemPrompt: string;
  /** Resume this CLI session; when absent a new session is started. */
  sessionId?: string;
  cwd: string;
  /**
   * The conversation's other working directories (in parallel mode, the agent's worktrees of them):
   * the agent may use them as it uses `cwd`, with the same access.
   */
  addDirs?: string[];
  permission: Permission;
  model?: string;
  /** Reasoning effort (e.g. low / medium / high / xhigh); undefined = the CLI's default. */
  effort?: string;
  signal: AbortSignal;
  onEvent: (e: AgentEvent) => void;
  /**
   * Ask the user about something the permission does not cover; resolves with their answer.
   * Absent when the conversation refuses such requests automatically. `withdrawn`: aborted by the
   * adapter when its CLI stops waiting for this answer while the turn goes on (it withdrew the request,
   * or decided it by itself): the card then says so at once, and the adapter sends no answer.
   */
  requestApproval?: (req: ApprovalRequest, withdrawn?: AbortSignal) => Promise<ApprovalAnswer>;
  /** Images the user attached to the messages in this prompt, passed to the CLI as images. */
  images?: { path: string; mimeType: string }[];
  /** Folder holding the conversation's attached files (their paths are listed in the prompt). */
  attachmentsDir?: string;
  /** MCP servers from Harness Relay's tool library, besides the CLI's own. */
  mcpServers?: McpServerSpec[];
  /** Folders outside the working directory the agent may read (its skills). */
  readDirs?: string[];
  /** What the CLI loads by itself to leave out of this run, all of a kind (its own skills, MCP servers…). */
  nativeOff?: readonly NativePart[];
  /** Single items of what the CLI loads by itself to leave out of this run. */
  nativeItems?: NativeItemsOff;
  /** What the CLI can do by itself that this run turns on (its workflows: `NATIVE_ON_SUPPORT`); off when absent. */
  nativeOn?: readonly NativeOnPart[];
  /**
   * Paths the agent's sandbox may not let it read below full access: the browsers' folders,
   * Harness Relay's database and its own temporary folder (`protectedReads()`, worked out by the
   * adapter when not given).
   */
  protectedPaths?: string[];
  /**
   * The team checks' protected paths in this run's working directories, for the CLI to refuse writing
   * them before it happens, each adapter as its CLI allows (`src/server/writeGuard.ts`); what it does not
   * refuse is still found once the team has answered.
   */
  guard?: WriteGuard;
  /**
   * The team's hooks for this turn (`src/server/hooks.ts`): an adapter whose CLI can (`HOOK_PROVIDERS`)
   * has it ask `before` each tool call the hooks cover, refusing it when told why, and pass the result
   * `after`, telling the agent what comes back. Absent when the team has none for this turn.
   */
  hooks?: TurnHooks;
  /**
   * The model backends set up in Settings, with their keys (`SettingsStore.backendsFor()`): an open
   * agent's run reads it with `backendRun()`, and a run of Claude Code, Codex or Grok, which gets the
   * user's own endpoints only, with `endpointModel()` (both in `src/server/backends.ts`).
   */
  backends?: RunBackends;
  /**
   * The user lets the CLI's commands use a terminal in the relay sandbox (Settings, the CLI's card;
   * `SettingsStore.sandboxTerminal()`): OpenHands does not run below full access on macOS without it.
   */
  sandboxTerminal?: boolean;
  /**
   * Whose state this run is, as a stable key from the orchestrator (`stateKeys`): one per member of a
   * conversation, and one each for the lead agent's runs for a conversation (designing, changing and
   * reviewing its team's work) and the group sorter's.
   * An open agent keeps everything its run may write (sessions, logs, caches) in a folder of that key's
   * own, which no run of another key can read or write; without a key, in a folder of the run's own,
   * removed after it (nothing can be resumed then).
   */
  stateKey?: string;
  /**
   * Empty the key's state folder before the run: this key's previous run had a lower permission
   * (read-only → edit → full), so nothing it wrote may be read now. The session starts afresh too.
   */
  freshState?: boolean;
  /**
   * The member's own limits (`AgentConfig.limits`, only those of its CLI: `agentLimitsFor()`): each
   * adapter whose CLI has one gives it (`AGENT_LIMITS`); absent = none.
   */
  limits?: AgentLimits;
  /**
   * The JSON shape the answer must have (a JSON Schema whose objects list every property as required
   * and allow no others, as Codex's strict structured output needs), for the lead agent's turns: Claude
   * Code (`--json-schema`) and Codex (`outputSchema` on `turn/start`) ask their maker's models for it and
   * give it back as `RunResult.structured`; the others, and those two on the user's own endpoint, ignore
   * it, and the caller reads the reply's text instead.
   */
  outputSchema?: OutputSchema;
  /**
   * Steering (`ConversationSettings.steer`): a runner whose CLI can take a message into its running turn
   * (`STEER_PROVIDERS`) calls this with a way to send one (`SteerTurn`) once the turn can take one, and
   * with undefined once it no longer can (the turn is ending or over), at the latest before `run`
   * settles. It may call it again (another way, or undefined) as the turn goes on. Absent: the turn is
   * not steered (the conversation has steering off, or it is a lead agent's run).
   */
  onSteer?: (steer: SteerTurn | undefined) => void;
  /**
   * A plain answer with no tool at all, for RLM mode's sub-model asked through a CLI (`cliSubModel.ts`):
   * the CLI is given none of its own tools, MCP servers, skills, hooks, memory, subagents or plugins, nor
   * Harness Relay's (`mcpServers` is not passed on), the system prompt is the whole of its instructions
   * where the CLI takes one in place of its own, and no session is kept. Only the runners of
   * `SUB_MODEL_CLIS` honour it, and it is given to no other.
   */
  toolless?: boolean;
  /**
   * Safety timeout for this turn in milliseconds; defaults to `TURN_TIMEOUT_MS` (`CONFIG.turnTimeoutMs`).
   * Orchestrator and lead callers pass the live value from Settings → Advanced → Runtime limits.
   */
  timeoutMs?: number;
}

/** A JSON Schema for `RunOptions.outputSchema`. */
export type OutputSchema = Record<string, unknown>;

/**
 * Sends `text` into the running turn as a message of the user's. Resolves true once the CLI took it
 * into this turn (it will reach the model before the turn ends), false when the CLI refused it or the
 * turn ended first: the orchestrator then lets the message wait in the queue, so a false must mean the
 * CLI will not act on it. Never rejects.
 */
export type SteerTurn = (text: string) => Promise<boolean>;

/**
 * The state keys the orchestrator gives its runs (`RunOptions.stateKey`): a branched conversation is
 * another conversation, so its members start with state of their own.
 */
export const stateKeys = {
  /** A member of a conversation. */
  member: (conversationId: string, agentId: string): string => `conv.${conversationId}.${agentId}`,
  /** The lead agent designing a conversation's team. */
  lead: (conversationId: string): string => `lead.${conversationId}`,
  /** The lead agent changing a conversation's team at the user's request. */
  revise: (conversationId: string): string => `revise.${conversationId}`,
  /** The lead agent sorting a conversation into a sidebar group. */
  sort: (conversationId: string): string => `sort.${conversationId}`,
  /** The lead agent reviewing the team's replies in a conversation. */
  review: (conversationId: string): string => `review.${conversationId}`,
  /** The lead agent tidying the long-term memory, which no conversation owns. */
  memory: (): string => 'memory',
  /** The lead agent drafting for an editor (`LeadDrafts`): a template, team checks, a schedule, the sidebar's groups. */
  draft: (key: string): string => `draft.${key}`,
  /** The lead agent looking through the user's chats for topics to suggest (`Suggestions`), which no conversation owns. */
  suggestions: (): string => 'suggestions',
};

/** The model backends one open-agent run may use, with their secrets (never sent to the client). */
export interface RunBackends {
  /** The API key of each API backend that has one. */
  apis: Partial<Record<ApiBackend, string>>;
  endpoints: RunEndpoint[];
  /**
   * The ids of endpoints deleted in Settings (and not added again): a Claude Code, Codex or Grok run
   * on a model of one fails (`endpointRunModel()`), since its id would otherwise go to the CLI's own service.
   */
  deletedEndpoints?: string[];
}

/** A custom OpenAI-compatible endpoint, with its key when it has one. */
export interface RunEndpoint {
  id: string;
  name: string;
  baseUrl: string;
  models: string[];
  apiKey?: string;
  /**
   * Its models' context windows and output limits as a run uses them (`effectiveLimits()`: the user's
   * over the server's), by model id: only the models that have one (`runLimits()` reads them).
   */
  limits?: Record<string, TokenLimits>;
}

/** An MCP server to hand to a CLI, with its secret values. */
export interface McpServerSpec {
  name: string;
  transport: 'stdio' | 'http';
  command: string;
  args: string[];
  url: string;
  env: Record<string, string>;
  headers: Record<string, string>;
  /**
   * Its `Authorization` header holds the access token of the server's own sign-in, given for this turn
   * only (`McpOAuth.forTurn()`): a CLI that keeps a session's servers on disk (Goose) has it taken out
   * once the turn is over.
   */
  signedIn?: boolean;
  /**
   * An HTTP server's stdio stand-in, for a CLI that turns out to take no HTTP MCP server (its ACP
   * `mcpCapabilities.http`): made only when called (Harness Relay's gateway, `GrantOptions.fallback`).
   */
  fallback?: () => McpServerSpec | undefined;
}

/**
 * An attached image as base64, or undefined when it is missing or too large to send inline
 * (the agent can still read it from its path). The default limit keeps it under the Anthropic
 * API's 5 MB per image once base64-encoded.
 */
export function imageData(path: string, maxBytes = 3_750_000): string | undefined {
  try {
    if (statSync(path).size > maxBytes) return undefined;
    return readFileSync(path).toString('base64');
  } catch {
    return undefined;
  }
}

/** Keep the end of long output (commands print their result last). */
export function tailText(s: string, max = 4000): string {
  const t = s.replace(/\r/g, '').trimEnd();
  return t.length > max ? '…' + t.slice(t.length - max) : t;
}

export interface RunResult {
  sessionId?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  /**
   * The answer in the shape `RunOptions.outputSchema` asked for, as the CLI gave it (parsed JSON), when
   * it gave one; the caller checks it, and reads the reply's text when it is missing or not an object.
   */
  structured?: unknown;
  /**
   * The AI credits the turn used, as Copilot reports them (its `assistant.usage` events), which are not
   * US dollars; not kept with the reply yet.
   */
  aiCredits?: number;
}

/** What a turn spent, as `RunResult` has it. */
export type RunUsage = Pick<RunResult, 'costUsd' | 'inputTokens' | 'outputTokens'>;

export interface AgentRunner {
  provider: Provider;
  run(opts: RunOptions): Promise<RunResult>;
}

/** Thrown when a CLI turn fails or is cancelled. */
export class AgentRunError extends Error {
  constructor(
    message: string,
    public aborted = false,
    /** What the turn had spent when it failed or was stopped, as far as its CLI said (kept with the reply). */
    public usage?: RunUsage,
    /**
     * What kind of failure it was, when the CLI said so itself (Codex's `codexErrorInfo`): else the orchestrator
     * reads it from the message (`classifyRunError()`), to try the turn again or move it to another model.
     */
    public kind?: RunErrorKind,
  ) {
    super(message);
  }
}

/**
 * A turn that could not start because its CLI could not be given the turn's hooks (no hook program, a
 * shell they cannot run in, a CLI that does not confirm them, a sandbox that cannot protect them). With
 * the team's hooks the turn fails closed; with Context workspace's own alone (`TurnHooks.optional`) the
 * adapter runs it again without them (`withoutOptionalHooks()`).
 */
export class HooksUnavailableError extends AgentRunError {
  /** The CLI itself cannot take them (not this turn's setting, nor a gateway away for a moment): not asked again. */
  ofTheCli = false;

  /** One the CLI itself gives: `withoutOptionalHooks()` remembers it, until the CLI's program changes. */
  static ofTheCli(message: string): HooksUnavailableError {
    const err = new HooksUnavailableError(message);
    err.ofTheCli = true;
    return err;
  }
}

/**
 * `run(o)`, and when it fails only because the turn's optional hooks (`TurnHooks.optional`: Context
 * workspace's own, none of the team's) could not be given to its CLI, `run(o)` again without them, as
 * the turn would have run before: they never cost a turn. Before the second try the hooks are disposed
 * of, their grants revoked (the turn's own disposal later finds nothing left).
 */
export async function withoutOptionalHooks(o: RunOptions, run: (o: RunOptions) => Promise<RunResult>): Promise<RunResult> {
  const without = async (): Promise<RunResult> => {
    const { hooks, ...rest } = o;
    // Their program's grant goes now, not at the turn's end: nothing is left to answer it.
    await hooks?.dispose().catch(() => undefined);
    return run(rest);
  };
  // A CLI that could not take them once is not asked again, until it changes: each try costs a start of it.
  if (o.hooks?.optional && optionalHooksRefused(o.bin, o.env)) return without();
  try {
    return await run(o);
  } catch (err) {
    if (!(err instanceof HooksUnavailableError) || err.aborted || !o.hooks?.optional || o.signal.aborted) throw err;
    console.warn(`[hooks] ${err.message}: this turn runs without Context workspace's hooks`);
    if (err.ofTheCli) {
      const key = programFile(o.bin, o.env);
      if (key) REFUSED_OPTIONAL_HOOKS.add(key);
    }
    return without();
  }
}

/** The CLIs (by the program file and its size and time, `programFile()`) that could not take Context workspace's own hooks, for the server's life. */
const REFUSED_OPTIONAL_HOOKS = new Set<string>();

/** Whether this CLI could not take Context workspace's own hooks before (`withoutOptionalHooks()`): then a turn has none. */
export function optionalHooksRefused(bin: string, env: NodeJS.ProcessEnv): boolean {
  const key = programFile(bin, env);
  return Boolean(key) && REFUSED_OPTIONAL_HOOKS.has(key);
}

/** For tests: forget the CLIs that could not take them. */
export function forgetRefusedOptionalHooks(): void {
  REFUSED_OPTIONAL_HOOKS.clear();
}

/**
 * Per-turn safety net; long coding tasks are fine, a hung CLI is not. 1 day unless
 * `RELAY_TURN_TIMEOUT_MIN` or Settings → Advanced → Runtime limits says otherwise (`config.ts`);
 * a turn waiting for the user's answer counts too.
 */
export const TURN_TIMEOUT_MS = CONFIG.turnTimeoutMs;

/** Effective timeout for a turn: `opts.timeoutMs` when provided, else startup `TURN_TIMEOUT_MS`. */
export function turnTimeoutMs(opts?: Pick<RunOptions, 'timeoutMs'>): number {
  return opts?.timeoutMs ?? TURN_TIMEOUT_MS;
}

/** An ACP tool call's `kind` as a `ToolCallKind`: one ACP does not name (`switch_mode`, say) is `other`; none, undefined. */
export function toolCallKind(kind: unknown): ToolCallKind | undefined {
  if (typeof kind !== 'string' || !kind) return undefined;
  return (TOOL_CALL_KINDS as readonly string[]).includes(kind) ? (kind as ToolCallKind) : 'other';
}

// `target_file` / `target_directory`: Grok's read_file and list_dir.
const DETAIL_KEYS = [
  'command',
  'cmd',
  'file_path',
  'filePath',
  'target_file',
  'path',
  'target_directory',
  'pattern',
  'url',
  'query',
  'description',
  'prompt',
];
/** Keys whose value is a file or folder path: too long, it loses its start, not its file name. */
const PATH_KEYS = new Set(['file_path', 'filePath', 'target_file', 'path', 'target_directory']);

/**
 * One-line summary of a tool's input for display. `wholePaths`: leave a path as it is, for an
 * approval card, which wraps it and where its start (inside the project or not) matters.
 */
export function summarizeInput(input: unknown, { wholePaths = false } = {}): string | undefined {
  if (input == null) return undefined;
  if (typeof input === 'string') return clip(input);
  if (typeof input !== 'object') return clip(String(input));
  const obj = input as Record<string, unknown>;
  for (const k of DETAIL_KEYS) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return !PATH_KEYS.has(k) ? clip(v) : wholePaths ? v.trim() : clipPath(v);
    if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string')) return clip(v.join(' '));
  }
  return undefined;
}

/**
 * What a server-side web search did, from its `action` (the Responses API shape Codex and Grok
 * both report, with snake_case or camelCase types): the query, the page it opened, or the text it
 * looked for on a page.
 */
export function webSearchDetail(action: unknown): string | undefined {
  if (!action || typeof action !== 'object') return undefined;
  const a = action as Record<string, unknown>;
  const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const queries = Array.isArray(a.queries) ? a.queries.filter((q): q is string => typeof q === 'string' && !!q.trim()) : [];
  const query = text(a.query) ?? (queries.length ? queries.join(' | ') : undefined);
  const url = text(a.url);
  const pattern = text(a.pattern);
  const detail = query ?? (pattern && url ? `"${pattern}" · ${url}` : (pattern ?? url));
  return detail ? clip(detail) : undefined;
}

export function clip(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

/** Like `clip()`, but a long path loses its start, from a folder boundary when it can: "…/dir/file.ts". */
export function clipPath(s: string, n = 160): string {
  const one = s.replace(/\s+/g, ' ').trim();
  if (one.length <= n) return one;
  const tail = one.slice(one.length - (n - 1));
  // Not a trailing separator: that would leave only "…/".
  const sep = tail.slice(0, -1).search(/[\\/]/);
  return '…' + (sep > 0 ? tail.slice(sep) : tail);
}

export function parseJsonLine(line: string): Record<string, any> | null {
  const t = line.trim();
  if (!t.startsWith('{')) return null;
  try {
    return JSON.parse(t) as Record<string, any>;
  } catch {
    return null;
  }
}

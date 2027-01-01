/*
 * What the orchestrator's tests share (test/orchestrator*.test.ts): a fake claude CLI swapped into
 * `runners`, steered by `fake`, and a new database, store, orchestrator and project folder before each
 * test. Vitest runs test files side by side, but the tests of one file one after another, so they are
 * split by topic into several files. Each file gets a copy of this module of its own (Vitest isolates
 * test files), with a temporary folder and a data folder of its own.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, vi } from 'vitest';
import type { AgentConfig, Conversation, ConversationSettings } from '../src/shared/types';
import { slow, stuck } from './timeouts';

// Each test runs git several times (a snapshot before and after each turn, worktrees), and the files
// that share this module run side by side: 20 s rather than Vitest's 5 s, for a busy machine.
vi.setConfig({ testTimeout: stuck(20_000) });

/** When `gate` is set, copying a branch's attached files waits for it. */
export const copying: { gate: Promise<void> | undefined } = { gate: undefined };
// Hoisted above `copying`, but the module is first loaded below (`await import`), after it.
vi.mock('../src/server/attachments', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/server/attachments')>();
  return {
    ...real,
    copyAttachments: async (...args: Parameters<typeof real.copyAttachments>) => {
      if (copying.gate) await copying.gate;
      return real.copyAttachments(...args);
    },
  };
});

// Worktrees live under RELAY_DATA_DIR, which is read when the server modules load.
export const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-orch-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

export const { openDatabase } = await import('../src/server/db');
export const { Hub } = await import('../src/server/hub');
export const { Orchestrator, branchAfterCut, branchOrigin, branchPause } = await import('../src/server/orchestrator');
export const { SettingsStore } = await import('../src/server/settings');
export const { Store } = await import('../src/server/store');
export const { AgentRunError, runners, stateKeys } = await import('../src/server/agents');
export const { removeTree } = await import('../src/server/fsRemove');
export const { stateFolder } = await import('../src/server/agents/open');
export const { PLANNER_BRIEFING, REVISER_BRIEFING, TEMPLATE_BRIEFING } = await import('../src/server/planner');
export const { CHECKS_BRIEFING } = await import('../src/server/checksDraft');
export const { SCHEDULE_BRIEFING } = await import('../src/server/scheduleDraft');
export const { GROUPER_BRIEFING, ORGANIZER_BRIEFING } = await import('../src/server/grouping');
const { ADJUSTMENT_BRIEFING, ADJUSTMENT_FILES_BRIEFING } = await import('../src/server/projectAdjustments');
const { PROJECT_ASK_BRIEFING, PROJECT_FILES_ASK_BRIEFING } = await import('../src/server/projectAsk');
const { WORKSPACE_ASK_BRIEFING } = await import('../src/server/workspaceAsk');
export const { PROJECT_FILES_PLAN_BRIEFING, PROJECT_PLAN_BRIEFING } = await import('../src/server/projectPlan');
// Harness Relay's own repositories (snapshots, kept refs, worktrees' git folders): the test's own, also
// in a file that loaded a server module (and so DATA_DIR) before this one.
const { setRepoStore } = await import('../src/server/workspace');
setRepoStore(join(root, 'data', 'repos'));
export const { REVIEWER_BRIEFING } = await import('../src/server/reviewer');
export const { TIDY_BRIEFING } = await import('../src/server/memory');
export const { SUGGEST_BRIEFING } = await import('../src/server/suggestions');
export const { APPROVAL_EXPLAINER_BRIEFING, APPROVAL_REVIEWER_BRIEFING } = await import('../src/server/approvalReview');
export const { withLang } = await import('../src/server/i18n');
export const { attachmentPath, attachmentsDir, safeFileName } = await import('../src/server/attachments');
export const { mediaRoots, resolveMedia } = await import('../src/server/media');
export const { worktreeDir } = await import('../src/server/workspace');
export const { BUSY_RETRY_MS, MISSED_AFTER_MS, Scheduler, scheduleTime } = await import('../src/server/scheduler');
export const { defaultCheckCommandDeps } = await import('../src/server/checkCommands');
export const { RunCheck } = await import('../src/server/checks');

/** A fake CLI run. */
export interface Call {
  name: string;
  sessionId?: string;
  prompt: string;
  cwd?: string;
  /** The other working directories it was given. */
  addDirs?: string[];
  systemPrompt?: string;
  images?: { path: string; mimeType: string }[];
  attachmentsDir?: string;
  nativeOff?: readonly string[];
  nativeItems?: Record<string, string[]>;
  nativeOn?: readonly string[];
  sandboxTerminal?: boolean;
  stateKey?: string;
  freshState?: boolean;
  permission?: string;
  /** The CLI's home it was started with (its account's). */
  home?: string;
  model?: string;
  effort?: string;
  /** It was given a way to ask the user's approval (`requestApproval`). */
  asksApproval?: boolean;
  /** The names of the MCP servers it was given. */
  mcpServers?: string[];
  /** What was sent into its running turn (steering), and the turn took. */
  steered?: string[];
  /** Its run was stopped (its signal aborted) before it ended. */
  aborted?: boolean;
  /** It was asked for a plain answer with no tool at all (`RunOptions.toolless`). */
  toolless?: boolean;
  /** What it may not read, when the run names it (`RunOptions.protectedPaths`). */
  protectedPaths?: readonly string[];
  /** The folders outside its working directories it may read (`RunOptions.readDirs`). */
  readDirs?: readonly string[];
}

/** Every fake CLI run, in order (emptied before each test; a test empties it with `calls.length = 0`). */
export const calls: Call[] = [];

// Made again before each test. A test that needs an orchestrator or a store of its own sets it with
// `setOrchestrator` or `setStore`.
export let n = 0;
export let orchestrator: InstanceType<typeof Orchestrator>;
export let store: InstanceType<typeof Store>;
export let db: ReturnType<typeof openDatabase>;
export let project: string;
export let settings: InstanceType<typeof SettingsStore>;

export function setOrchestrator(o: InstanceType<typeof Orchestrator>): void {
  orchestrator = o;
}

export function setStore(s: InstanceType<typeof Store>): void {
  store = s;
}

/** How the fake CLIs behave. Each test sets what it needs; all of it is reset before each test. */
export interface Fake {
  /** Resolves when the fake agent may finish its turn. */
  gate: Promise<void>;
  /** Per-agent gates: when set, that agent waits for its own gate instead of `gate`. */
  gates: Record<string, Promise<void>>;
  /** What the fake lead agent replies when asked to design a team (auto team). */
  leadReply: string;
  leadFail: string | undefined;
  leadFailTimes: number | undefined;
  writeFiles: boolean;
  /** When set, the fake lead agent waits for it before replying. */
  leadGate: Promise<void> | undefined;
  /** What the fake lead agent replies when asked to change a team (team drawer). */
  reviseReply: string;
  /** When set, the fake lead agent waits for it before changing the team (or until it is stopped). */
  reviseGate: Promise<void> | undefined;
  /** When set, the next fake lead agent run, once stopped, ends only when it resolves (a CLI slow to exit). */
  reviseLinger: Promise<void> | undefined;
  /** When set, the fake lead agent's CLI fails with this message when asked to change a team. */
  reviseFail: string | undefined;
  /** What the fake lead agent replies when asked to sort a conversation into a sidebar group. */
  sorterReply: string;
  /** When set, the fake lead agent waits for it before sorting (or until it is stopped). */
  sorterGate: Promise<void> | undefined;
  /** What the fake lead agent replies when asked to review the team's replies (lead review). */
  reviewReply: string;
  /** When set, the fake lead agent waits for it before reviewing (or until it is stopped). */
  reviewGate: Promise<void> | undefined;
  /** When set, the fake lead agent's CLI fails with this message when asked to review. */
  reviewFail: string | undefined;
  /** With `reviewFail`: how many reviews fail before the next ones answer (undefined: every one fails). */
  reviewFailTimes: number | undefined;
  /** With `reviewFail`: what each failed review had spent, as its CLI said. */
  reviewFailCost: number | undefined;
  /** What the fake lead agent replies when asked to tidy the long-term memory. */
  tidyReply: string;
  /** When set, the fake lead agent waits for it before tidying (or until it is stopped). */
  tidyGate: Promise<void> | undefined;
  /** What the fake lead agent replies when asked for suggestions to explore. */
  suggestReply: string;
  /** When set, the fake lead agent waits for it before suggesting (or until it is stopped). */
  suggestGate: Promise<void> | undefined;
  /** What the fake lead agent replies when asked to review an approval request ("Approve for me"). */
  approverReply: string;
  /** When set, the fake lead agent waits for it before reviewing an approval request (or until it is stopped). */
  approverGate: Promise<void> | undefined;
  /** When set, the fake lead agent's CLI fails with this message when asked to review an approval request. */
  approverFail: string | undefined;
  /** What the fake lead agent replies when asked to explain a pending approval request in plain words. */
  explainerReply: string;
  /** When set, the fake lead agent waits for it before answering an approval explanation. */
  explainerGate: Promise<void> | undefined;
  /** When set, the fake lead agent's CLI fails with this message when explaining an approval request. */
  explainerFail: string | undefined;
  /** What the fake lead agent replies when asked for a draft (a template, team checks, a schedule, the sidebar's groups). */
  draftReply: string;
  /** When set, the fake lead agent waits for it before answering a draft (or until it is stopped). */
  draftGate: Promise<void> | undefined;
  /** When set, the fake lead agent's CLI fails with this message when asked for a draft. */
  draftFail: string | undefined;
  /** Runs inside an agent's fake CLI turn after it wrote its files (e.g. to commit them itself). */
  during: ((name: string, cwd: string, addDirs?: readonly string[]) => void) | undefined;
  /** Agents that ask the user a question until their prompt carries an answer ("ANSWER:"). */
  asking: Set<string>;
  /** Makes an agent's fake CLI run fail (after it wrote its files), e.g. to simulate a rate limit. */
  fail: ((name: string, sessionId?: string) => Error | undefined) | undefined;
  /** The way to ask the user that a fake CLI run whose prompt says "keep asking" had (kept past its turn). */
  keptAsk: ((req: { kind: 'fetch'; detail: string }) => Promise<unknown>) | undefined;
  /** What an agent replies instead of "<name> done", when it returns text. */
  reply: ((name: string, prompt: string) => string | undefined) | undefined;
  /** Runs inside an agent's turn, awaited, with what the run was given (to ask for approvals, say). */
  inTurn: ((name: string, o: import('../src/server/agents/types').RunOptions) => Promise<void>) | undefined;
  /** What a member's run says it spent, in its result (none by default). */
  runUsage: import('../src/server/agents/types').RunUsage | undefined;
  /** The structured answer each of the lead agent's runs gives (`RunResult.structured`), besides its text. */
  structured: Partial<Record<'lead' | 'reviewer' | 'reviser' | 'sorter' | 'drafter', unknown>>;
  /** The answer's shape each of the lead agent's runs was last asked for (`RunOptions.outputSchema`). */
  schemas: Partial<Record<'lead' | 'reviewer' | 'reviser' | 'sorter' | 'drafter' | 'suggester', unknown>>;
  /**
   * Steering: the agents whose fake CLI takes a message into its running turn (`RunOptions.onSteer`)
   * while it waits for its gate; `refuseSteer` names those that refuse one. A turn that took messages
   * says so in its reply ("Alice done; heard: …").
   */
  steer: Set<string>;
  refuseSteer: Set<string>;
  /** Steering: while set, a message sent into a turn waits for it before the fake CLI says whether it took it. */
  steerWait?: Promise<void>;
}

const fresh = (): Fake => ({
  gate: Promise.resolve(),
  gates: {},
  leadReply: '',
  leadFail: undefined,
  leadFailTimes: undefined,
  writeFiles: true,
  leadGate: undefined,
  reviseReply: '',
  reviseGate: undefined,
  reviseLinger: undefined,
  reviseFail: undefined,
  sorterReply: '{"group": 0}',
  sorterGate: undefined,
  reviewReply: '{"summary": "All good.", "highlights": [], "nextSteps": []}',
  reviewGate: undefined,
  reviewFail: undefined,
  reviewFailTimes: undefined,
  reviewFailCost: undefined,
  tidyReply: '{"changes": []}',
  tidyGate: undefined,
  suggestReply: '{"suggestions": []}',
  suggestGate: undefined,
  approverReply: '{"decision": "approve", "reason": "Installing a dependency the task needs."}',
  approverGate: undefined,
  approverFail: undefined,
  explainerReply:
    '{"summary": "Installs a project package.", "whyOutside": "It downloads from the internet.", "risk": "Can touch files and network while running.", "suggestion": "Allow once if expected."}',
  explainerGate: undefined,
  explainerFail: undefined,
  draftReply: '{"reason": "Kept as it is."}',
  draftGate: undefined,
  draftFail: undefined,
  during: undefined,
  asking: new Set(),
  fail: undefined,
  keptAsk: undefined,
  reply: undefined,
  inTurn: undefined,
  runUsage: undefined,
  structured: {},
  schemas: {},
  steer: new Set(),
  refuseSteer: new Set(),
  steerWait: undefined,
});

export const fake: Fake = fresh();

// A fake CLI: writes `<name>.txt` and `shared.txt` in its cwd, then replies.
beforeAll(() => {
  runners.claude = {
    provider: 'claude',
    async run(o) {
      if (o.prompt === 'Reply with exactly RELAY_MODEL_OK.') {
        o.onEvent({ type: 'text', text: 'RELAY_MODEL_OK' });
        return {};
      }
      const isBriefing = (base: string) => o.systemPrompt === base || Boolean(o.systemPrompt?.startsWith(`${base}\n\n`));
      if (
        [
          TEMPLATE_BRIEFING,
          CHECKS_BRIEFING,
          SCHEDULE_BRIEFING,
          ORGANIZER_BRIEFING,
          PROJECT_PLAN_BRIEFING,
          ADJUSTMENT_BRIEFING,
          ADJUSTMENT_FILES_BRIEFING,
          PROJECT_ASK_BRIEFING,
          PROJECT_FILES_ASK_BRIEFING,
          PROJECT_FILES_PLAN_BRIEFING,
          WORKSPACE_ASK_BRIEFING,
        ].some(isBriefing)
      ) {
        calls.push({
          name: 'drafter',
          prompt: o.prompt,
          cwd: o.cwd,
          ...(o.addDirs ? { addDirs: o.addDirs } : {}),
          systemPrompt: o.systemPrompt,
          stateKey: o.stateKey,
          freshState: o.freshState,
          permission: o.permission,
          model: o.model,
          effort: o.effort,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          ...(o.toolless ? { toolless: true } : {}),
          ...(o.protectedPaths ? { protectedPaths: o.protectedPaths } : {}),
          ...(o.readDirs ? { readDirs: o.readDirs } : {}),
        });
        if (fake.draftGate && !o.signal?.aborted) {
          await Promise.race([fake.draftGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) {
          calls.findLast((c) => c.name === 'drafter')!.aborted = true;
          throw new AgentRunError('stopped', true);
        }
        if (fake.draftFail) throw new Error(fake.draftFail);
        fake.schemas.drafter = o.outputSchema;
        o.onEvent({ type: 'text', text: fake.draftReply });
        o.onEvent({ type: 'text_end' });
        return { costUsd: 0.03, ...('drafter' in fake.structured ? { structured: fake.structured.drafter } : {}) };
      }
      if (isBriefing(GROUPER_BRIEFING)) {
        calls.push({
          name: 'sorter',
          prompt: o.prompt,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          sandboxTerminal: o.sandboxTerminal,
          stateKey: o.stateKey,
          model: o.model,
          effort: o.effort,
        });
        if (fake.sorterGate && !o.signal?.aborted) {
          await Promise.race([fake.sorterGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        fake.schemas.sorter = o.outputSchema;
        o.onEvent({ type: 'text', text: fake.sorterReply });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'sorter-session', ...('sorter' in fake.structured ? { structured: fake.structured.sorter } : {}) };
      }
      if (isBriefing(APPROVAL_EXPLAINER_BRIEFING)) {
        const call: Call = {
          name: 'explainer',
          prompt: o.prompt,
          cwd: o.cwd,
          stateKey: o.stateKey,
          permission: o.permission,
          model: o.model,
          effort: o.effort,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          ...(o.requestApproval ? { asksApproval: true } : {}),
        };
        calls.push(call);
        o.signal?.addEventListener('abort', () => (call.aborted = true), { once: true });
        if (fake.explainerGate && !o.signal?.aborted) {
          await Promise.race([fake.explainerGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        if (fake.explainerFail) throw new Error(fake.explainerFail);
        o.onEvent({ type: 'text', text: fake.explainerReply });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'explainer-session' };
      }
      if (isBriefing(APPROVAL_REVIEWER_BRIEFING)) {
        const call: Call = {
          name: 'approver',
          prompt: o.prompt,
          cwd: o.cwd,
          stateKey: o.stateKey,
          permission: o.permission,
          model: o.model,
          effort: o.effort,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          ...(o.requestApproval ? { asksApproval: true } : {}),
        };
        calls.push(call);
        o.signal?.addEventListener('abort', () => (call.aborted = true), { once: true });
        if (fake.approverGate && !o.signal?.aborted) {
          await Promise.race([fake.approverGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        if (fake.approverFail) throw new Error(fake.approverFail);
        o.onEvent({ type: 'text', text: fake.approverReply });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'approver-session' };
      }
      if (isBriefing(REVIEWER_BRIEFING)) {
        calls.push({
          name: 'reviewer',
          prompt: o.prompt,
          cwd: o.cwd,
          ...(o.addDirs ? { addDirs: o.addDirs } : {}),
          stateKey: o.stateKey,
          permission: o.permission,
          model: o.model,
          effort: o.effort,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          ...(o.requestApproval ? { asksApproval: true } : {}),
        });
        if (fake.reviewGate && !o.signal?.aborted) {
          await Promise.race([fake.reviewGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        if (fake.reviewFail && (fake.reviewFailTimes === undefined || fake.reviewFailTimes-- > 0)) {
          throw fake.reviewFailCost === undefined
            ? new Error(fake.reviewFail)
            : new AgentRunError(fake.reviewFail, false, { costUsd: fake.reviewFailCost });
        }
        fake.schemas.reviewer = o.outputSchema;
        o.onEvent({ type: 'text', text: fake.reviewReply });
        o.onEvent({ type: 'text_end' });
        return {
          costUsd: 0.03,
          sessionId: 'reviewer-session',
          ...('reviewer' in fake.structured ? { structured: fake.structured.reviewer } : {}),
        };
      }
      if (isBriefing(TIDY_BRIEFING)) {
        calls.push({
          name: 'tidier',
          prompt: o.prompt,
          cwd: o.cwd,
          stateKey: o.stateKey,
          freshState: o.freshState,
          permission: o.permission,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
        });
        if (fake.tidyGate && !o.signal?.aborted) {
          await Promise.race([fake.tidyGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        o.onEvent({ type: 'text', text: fake.tidyReply });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'tidier-session' };
      }
      if (isBriefing(SUGGEST_BRIEFING)) {
        calls.push({
          name: 'suggester',
          prompt: o.prompt,
          cwd: o.cwd,
          stateKey: o.stateKey,
          freshState: o.freshState,
          permission: o.permission,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          ...(o.toolless ? { toolless: true } : {}),
        });
        fake.schemas.suggester = o.outputSchema;
        if (fake.suggestGate && !o.signal?.aborted) {
          await Promise.race([fake.suggestGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        o.onEvent({ type: 'text', text: fake.suggestReply });
        o.onEvent({ type: 'text_end' });
        return { sessionId: 'suggester-session' };
      }
      if (isBriefing(REVISER_BRIEFING)) {
        calls.push({
          name: 'reviser',
          prompt: o.prompt,
          cwd: o.cwd,
          stateKey: o.stateKey,
          model: o.model,
          effort: o.effort,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          home: o.env?.CLAUDE_CONFIG_DIR,
        });
        // Only the run that starts while it is set lingers.
        const linger = fake.reviseLinger;
        fake.reviseLinger = undefined;
        if (fake.reviseGate && !o.signal?.aborted) {
          await Promise.race([fake.reviseGate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        }
        // Like a CLI that takes a while to end once it is stopped.
        if (o.signal?.aborted && linger) await linger;
        if (o.signal?.aborted) throw new AgentRunError('stopped', true);
        if (fake.reviseFail) throw new Error(fake.reviseFail);
        fake.schemas.reviser = o.outputSchema;
        o.onEvent({ type: 'text', text: fake.reviseReply });
        o.onEvent({ type: 'text_end' });
        return {
          costUsd: 0.02,
          sessionId: 'reviser-session',
          ...('reviser' in fake.structured ? { structured: fake.structured.reviser } : {}),
        };
      }
      if (isBriefing(PLANNER_BRIEFING)) {
        calls.push({
          name: 'lead',
          sessionId: o.sessionId,
          prompt: o.prompt,
          nativeOff: o.nativeOff,
          nativeItems: o.nativeItems,
          nativeOn: o.nativeOn,
          sandboxTerminal: o.sandboxTerminal,
          stateKey: o.stateKey,
          home: o.env?.CLAUDE_CONFIG_DIR,
          model: o.model,
          effort: o.effort,
        });
        if (fake.leadGate) await fake.leadGate;
        if (fake.leadFail && (fake.leadFailTimes === undefined || fake.leadFailTimes-- > 0)) {
          throw new Error(fake.leadFail);
        }
        fake.schemas.lead = o.outputSchema;
        o.onEvent({ type: 'text', text: fake.leadReply });
        o.onEvent({ type: 'text_end' });
        return { costUsd: 0.01, sessionId: 'lead-session', ...('lead' in fake.structured ? { structured: fake.structured.lead } : {}) };
      }
      const name = (/You are @([\p{L}\p{N}_-]+)/u.exec(o.systemPrompt) ?? /You are ([^,]+), the lead member/.exec(o.systemPrompt))![1]!;
      calls.push({
        name,
        sessionId: o.sessionId,
        prompt: o.prompt,
        cwd: o.cwd,
        ...(o.addDirs ? { addDirs: o.addDirs } : {}),
        systemPrompt: o.systemPrompt,
        images: o.images,
        attachmentsDir: o.attachmentsDir,
        nativeOff: o.nativeOff,
        nativeItems: o.nativeItems,
        nativeOn: o.nativeOn,
        sandboxTerminal: o.sandboxTerminal,
        stateKey: o.stateKey,
        freshState: o.freshState,
        permission: o.permission,
        home: o.env?.CLAUDE_CONFIG_DIR,
        model: o.model,
        effort: o.effort,
        ...(o.mcpServers?.length ? { mcpServers: o.mcpServers.map((s) => s.name) } : {}),
        ...(o.protectedPaths ? { protectedPaths: o.protectedPaths } : {}),
        ...(o.readDirs ? { readDirs: o.readDirs } : {}),
      });
      if (fake.writeFiles) {
        writeFileSync(join(o.cwd, 'shared.txt'), `written by ${name}\n`);
        writeFileSync(join(o.cwd, `${name}.txt`), `${name}\n`);
        // In each other working directory too.
        for (const dir of o.addDirs ?? []) writeFileSync(join(dir, `${name}.txt`), `${name} was here\n`);
      }
      fake.during?.(name, o.cwd, o.addDirs);
      // Steering: from here until it ends, the turn may take a message (or refuse one).
      const call = calls.findLast((c) => c.name === name)!;
      if (fake.steer.has(name)) {
        o.onSteer?.(async (text) => {
          if (fake.steerWait) await fake.steerWait;
          if (fake.refuseSteer.has(name)) return false;
          (call.steered ??= []).push(text);
          return true;
        });
      }
      await fake.inTurn?.(name, o);
      // What the fake acts on below is what was said in the chat, never the chat's automation as the turn
      // prompt describes it (its message may hold the same words).
      const asked = o.prompt.replace(
        /\n\nThis chat's automation, as it is now[^\n]*\n(?:- [^\n]*(?:\n|$)|This chat has no automation now\.(?:\n|$))*/,
        '\n',
      );
      // Like a real CLI, a run ends when it is stopped.
      if (!o.signal?.aborted) {
        await Promise.race([fake.gates[name] ?? fake.gate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
      }
      o.onSteer?.(undefined);
      if (o.signal?.aborted) throw new AgentRunError('stopped', true);
      const failure = fake.fail?.(name, o.sessionId);
      if (failure) throw failure;
      if (asked.includes('keep asking')) fake.keptAsk = o.requestApproval;
      if (asked.includes('crash after asking')) {
        // The CLI asks, then dies before the user answers.
        void o.requestApproval?.({ kind: 'command', detail: 'npm install left-pad' });
        throw new Error('CLI crashed');
      }
      if (asked.includes('please install')) {
        // Something the permission does not cover: ask (when the conversation asks).
        const answer = o.requestApproval
          ? await o.requestApproval({ kind: 'command', detail: 'npm install left-pad', reason: 'Install a dependency' })
          : undefined;
        const outcome = !answer ? 'not asked' : answer.allow ? 'installed' : `skipped (${answer.note ?? 'no note'})`;
        o.onEvent({ type: 'text', text: `${name} ${outcome}` });
        o.onEvent({ type: 'text_end' });
        return { sessionId: `session-${name}` };
      }
      if (asked.includes('search the web')) {
        // Like a server-side web search: what it searched for only comes with the result.
        o.onEvent({ type: 'tool_start', id: `ws-${name}`, name: 'Web search' });
        o.onEvent({ type: 'tool_end', id: `ws-${name}`, ok: true, detail: `${name}'s query` });
        // Most calls say what they are about from the start.
        o.onEvent({ type: 'tool_start', id: `sh-${name}`, name: 'Shell', detail: 'npm test', kind: 'execute' });
        o.onEvent({ type: 'tool_end', id: `sh-${name}`, ok: true, output: 'ok' });
      }
      if (asked.includes('use a subagent')) {
        // A subagent's calls between the agent's words, one the CLI says only later was a subagent's,
        // and a note about the CLI's own run.
        o.onEvent({ type: 'tool_start', id: `ag-${name}`, name: 'Agent', detail: 'Look around', agent: 'Explore', model: 'haiku' });
        o.onEvent({ type: 'text', text: 'While it looks, ' });
        o.onEvent({ type: 'tool_start', id: `rd-${name}`, name: 'Read', detail: 'a.ts', parentId: `ag-${name}` });
        o.onEvent({ type: 'text', text: 'a word.' });
        o.onEvent({ type: 'tool_end', id: `rd-${name}`, ok: true });
        o.onEvent({ type: 'tool_start', id: `ls-${name}`, name: 'Shell', detail: 'ls' });
        o.onEvent({ type: 'tool_start', id: `ls-${name}`, name: 'bash', parentId: `ag-${name}` });
        o.onEvent({ type: 'tool_end', id: `ag-${name}`, ok: true, output: 'Found it.' });
        o.onEvent({ type: 'notice', text: 'Claude Code compacted the conversation' });
      }
      if (fake.asking.has(name) && !asked.includes('ANSWER:')) {
        o.onEvent({ type: 'text', text: `${name} asks: A or B?\n\n[ASK_USER]` });
        o.onEvent({ type: 'text_end' });
        return { sessionId: `session-${name}` };
      }
      const heard = call.steered?.length
        ? `; heard: ${call.steered.map((s) => /<message from="user">\n([\s\S]*?)\n<\/message>/.exec(s)?.[1]).join(' | ')}`
        : '';
      o.onEvent({ type: 'text', text: (fake.reply?.(name, o.prompt) ?? `${name} done`) + heard });
      o.onEvent({ type: 'text_end' });
      return { sessionId: `session-${name}`, ...fake.runUsage };
    },
  };
});

// As the server does at its next start: a folder a run locked (`chmod 000`) stays set aside until then, and
// rmSync cannot remove it as it is (Node 24's, not even an empty one).
afterAll(async () => {
  // The last test's work in the background first (what a run records once its replies are in, say), as the
  // server waits for it on shutdown: its folders cannot go from under it.
  orchestrator.stopAll();
  await orchestrator.settled(slow(10_000));
  removeTree(root, { restore: true });
  // Windows: a process of the last test (a git command, say) may still be letting go of a file in it, which
  // refuses its removal for a moment (EPERM, EBUSY): again, as Node retries those, and without blocking the
  // event loop meanwhile, or a git command still running there could never end and would hold the folder for
  // good (a run on CI once retried for four minutes so). A busy runner (its antivirus scanning what git wrote)
  // can hold one for seconds; Node waits 0.5 s longer before each try: ten tries, about 27 s in all.
  if (process.platform === 'win32' && existsSync(root)) await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
  expect(existsSync(root)).toBe(false);
}, stuck(60_000));

beforeEach(() => {
  calls.length = 0;
  db = openDatabase(':memory:');
  store = new Store(db);
  // Only the fake claude CLI exists here, so the lead agent may only staff claude members.
  settings = new SettingsStore(db);
  orchestrator = new Orchestrator(store, new Hub(), settings, {
    context: async () => ({ available: ['claude'], catalog: [], presets: store.listPresets() }),
  });
  // A failed turn fails as it is (most tests fail one on purpose, "rate limited" say): the tests of Harness Relay's
  // own retries and model switches turn them on (test/orchestrator-recovery.test.ts), and wait for no retry.
  // Cross-thread wake coalescing (`taskWakeBatchSeconds`, RFC-002) is 0 here so harness tests see immediate wakes;
  // `test/task-wake-rfc002.test.ts` tests batching & rate limiting explicitly.
  settings.setLimits({ turnRetries: 0, modelSwitches: 0, taskWakeBatchSeconds: 0 });
  orchestrator.retryWaitMs = () => 0;
  Object.assign(fake, fresh());
  project = join(root, `project-${++n}`);
  rmSync(project, { recursive: true, force: true });
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, 'shared.txt'), 'original\n');
});

export const agents: AgentConfig[] = [
  { id: 'a', name: 'Alice', provider: 'claude', role: '' },
  { id: 'b', name: 'Bob', provider: 'claude', role: '' },
];

export function conversation(settings: Partial<ConversationSettings>): Conversation {
  const conv: Conversation = {
    id: `conv-${n}-${Math.random().toString(36).slice(2)}`,
    title: 'test',
    createdAt: 0,
    updatedAt: 0,
    agents,
    settings: { mode: 'parallel', rounds: 1, maxHops: 5, permission: 'edit', cwd: project, ...settings },
    messages: [],
    agentState: {},
    worktrees: {},
  };
  store.create(conv);
  return conv;
}

export async function finish(convId: string): Promise<void> {
  await vi.waitFor(() => expect(orchestrator.isRunning(convId)).toBe(false), { timeout: 20_000, interval: 50 });
}

export const agentMessages = (conv: Conversation) => conv.messages.filter((m) => m.author.kind === 'agent');
export const textOf = (m: Conversation['messages'][number]) => m.parts.map((p) => (p.type === 'text' ? p.text : '')).join('');
export const firstUserMessage = (conv: Conversation) => conv.messages.find((m) => m.author.kind === 'user')!;

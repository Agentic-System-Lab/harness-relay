/*
 * Background jobs in a conversation (`src/server/jobs.ts`, the orchestrator's part): the job tools given
 * to a turn only while Settings → Tools → Tool library has them on (as it has by default) and the chat may edit files; a job's card in
 * the reply of the turn that started it; the member woken with its end (at once, or from the queue once
 * the team is free), not when it asked not to be, past the limit of wakes in a row, or when someone
 * stopped it; Stop on its card; each turn told which still run; and its jobs stopped and their folders
 * removed with the chat, or when the server stops.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { handBackOf, handedBack } from '../src/shared/handBack';
import { CONFIG } from '../src/server/config';
import { JOB_LIMITS, TEAM_WORKTREE, type ChatMessage, type Conversation, type GatewayGroup, type JobPart } from '../src/shared/types';
import type { GatewayContext, GrantOptions, ToolGateway } from '../src/server/gateway';
import { JobManager, defaultJobDeps, jobFolder, type JobDeps, type JobOwner } from '../src/server/jobs';
import { Outbox } from '../src/server/outbox';
import { projectRoot } from '../src/server/projectFolders';
import { Scheduler } from '../src/server/scheduler';
import { DURABLE_LIMITS } from '../src/shared/durable';
import type { SpawnResult } from '../src/server/process';
import type { RelaySandboxSpec } from '../src/server/relaySandbox';
import {
  agents,
  calls,
  conversation,
  db,
  fake,
  finish,
  Hub,
  Orchestrator,
  orchestrator,
  project,
  root,
  runners,
  setOrchestrator,
  settings,
  SettingsStore,
  store,
  Store,
  textOf,
  withLang,
} from './orchestrator-harness';

/** A stand-in gateway: it records each grant. */
function fakeGateway() {
  const grants: { ctx: GatewayContext; groups: readonly GatewayGroup[]; o?: GrantOptions }[] = [];
  orchestrator.gateway = {
    grant(ctx: GatewayContext, groups: readonly GatewayGroup[], o?: GrantOptions) {
      grants.push({ ctx, groups, o });
      return {
        spec: { name: 'relay', transport: 'stdio' as const, command: 'node', args: ['relay-mcp.mjs'], url: '', env: {}, headers: {} },
        revoke: () => undefined,
      };
    },
    toolNames: () => ['job_start'],
    tool: () => undefined,
  } as unknown as ToolGateway;
  orchestrator.outbox = new Outbox(db);
  return grants;
}

const result = (o: Partial<SpawnResult> = {}): SpawnResult => ({
  code: 0,
  signal: null,
  stdout: '',
  stdoutBytes: Buffer.alloc(0),
  stdoutTruncated: false,
  stdoutSize: 0,
  stderr: '',
  aborted: false,
  timedOut: false,
  ...o,
});

/**
 * The orchestrator's jobs on stand-ins: each one runs until the test ends it (`runs[i].end`), or it is stopped;
 * within `limits` (the server's environment's, by default), on Linux unless `o.platform` says another system.
 * `specs` gets the sandbox each job below full access asked for.
 */
function standInJobs(limits: Partial<JobDeps['limits']> = {}, o: { platform?: NodeJS.Platform } = {}) {
  const specs: RelaySandboxSpec[] = [];
  const runs: { onStdout?: (b: Buffer) => void; end: (r?: Partial<SpawnResult>) => void }[] = [];
  const run = (o: { signal?: AbortSignal; onStdout?: (b: Buffer) => void }) =>
    new Promise<SpawnResult>((resolve) => {
      o.signal?.addEventListener('abort', () => resolve(result({ code: null, aborted: true })));
      runs.push({ onStdout: o.onStdout, end: (r = {}) => resolve(result(r)) });
    });
  const deps: JobDeps = {
    ...defaultJobDeps(),
    dataDir: join(root, 'data'),
    platform: o.platform ?? 'linux',
    runShellScript: (_shell, _flags, _script, o) => run(o),
    runProcess: (o) => run(o),
    sandboxCommand: async (_bin, _args, _env, spec) => {
      specs.push(spec);
      return { bin: 'sandboxed', args: [], env: {}, failure: () => undefined, dispose: async () => undefined } as never;
    },
    makeRunDirs: () => {
      mkdirSync(join(root, 'tmp'), { recursive: true });
      const tmp = mkdtempSync(join(root, 'tmp', 'run-'));
      return { tmp, hostTmp: tmp };
    },
    removeRunDirs: () => undefined,
    limits: { ...defaultJobDeps().limits, ...limits },
  };
  const manager = new JobManager(deps);
  orchestrator.useJobs(manager);
  return { manager, runs, specs };
}

const solo = (permission: 'edit' | 'full' | 'read-only' = 'edit') => {
  const conv = conversation({ mode: 'roundtable', permission });
  conv.agents = [agents[0]!];
  store.saveMeta(conv);
  return conv;
};

/** The first turn starts a job (`req`), the later ones do nothing of the kind. */
function startsJob(
  grants: ReturnType<typeof fakeGateway>,
  req: Partial<{ name: string; command: string; timeoutMin: number; wake: boolean }> = {},
) {
  const started: JobPart[] = [];
  fake.inTurn = async () => {
    if (started.length) return;
    started.push(await grants.at(-1)!.ctx.jobs!.start({ name: 'train', command: 'python train.py', timeoutMin: 30, wake: true, ...req }));
  };
  return started;
}

const cardOf = (msg: ChatMessage | undefined) => msg?.parts.find((p): p is JobPart => p.type === 'job');

describe('background jobs in a conversation', () => {
  it('starts no job for a turn that ended meanwhile (stopped, or done while the project was looked through)', async () => {
    const grants = fakeGateway();
    const { runs } = standInJobs();
    settings.setJobs(true);
    const conv = solo();
    let jobs: NonNullable<ReturnType<typeof fakeGateway>[number]['ctx']['jobs']> | undefined;
    fake.inTurn = async () => {
      jobs ??= grants.at(-1)!.ctx.jobs;
    };
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    await expect(jobs!.start({ name: 'late', command: 'x', timeoutMin: 5, wake: true })).rejects.toThrow(/turn has ended/);
    expect(runs).toHaveLength(0);
    expect(cardOf(firstReply(conv))).toBeUndefined();
  });

  it('gives the job tools only while the tool library has them on, in a chat that may edit files', async () => {
    const grants = fakeGateway();
    standInJobs();
    settings.tools.update({ relayTools: { browser: [] } });
    const conv = solo();
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    expect(grants).toEqual([]);

    settings.setJobs(true);
    await orchestrator.send(conv.id, 'second');
    await finish(conv.id);
    expect(grants).toHaveLength(1);
    expect(grants[0]!.groups).toEqual(['jobs']);
    expect(grants[0]!.ctx.jobs).toBeDefined();
    expect(calls.at(-1)!.mcpServers).toEqual(['relay']);
    expect(calls.at(-1)!.systemPrompt).toContain('start a background job with the Relay tool job_start');
    expect(calls.at(-1)!.systemPrompt).toContain("in Harness Relay's sandbox");
    expect(calls.at(-1)!.systemPrompt).toContain('A chat runs 2 jobs at once at most.');

    // With the user's own groups, beside them; with full access, said to run as the member does.
    settings.tools.update({ relayTools: { browser: ['claude'] } });
    const full = solo('full');
    await orchestrator.send(full.id, 'third');
    await finish(full.id);
    expect(grants.at(-1)!.groups).toEqual(['browser', 'jobs']);
    expect(calls.at(-1)!.systemPrompt).toContain('with full access, as you do');

    // A read-only chat runs no code of its own: its turns get the user's groups alone.
    const readOnly = solo('read-only');
    await orchestrator.send(readOnly.id, 'fourth');
    await finish(readOnly.id);
    expect(grants.at(-1)!.groups).toEqual(['browser']);
    expect(grants.at(-1)!.ctx.jobs).toBeUndefined();
  });

  it('gives them in a new install, nothing saved and the environment leaving them on (off in the tests), until turned off', async () => {
    const was = CONFIG.backgroundJobs;
    CONFIG.backgroundJobs = true;
    try {
      const grants = fakeGateway();
      standInJobs();
      settings.tools.update({ relayTools: { browser: [] } });
      const conv = solo();
      await orchestrator.send(conv.id, 'first');
      await finish(conv.id);
      expect(grants).toHaveLength(1);
      expect(grants[0]!.groups).toEqual(['jobs']);
      expect(calls.at(-1)!.systemPrompt).toContain('start a background job with the Relay tool job_start');

      // Unticked and saved in the tool library, the next turn has none.
      settings.setJobs(false);
      await orchestrator.send(conv.id, 'second');
      await finish(conv.id);
      expect(grants).toHaveLength(1);
      expect(calls.at(-1)!.mcpServers ?? []).not.toContain('relay');
    } finally {
      CONFIG.backgroundJobs = was;
    }
  });

  it("puts a job's card in the reply, and wakes the member that started it with its end", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      const started = startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      expect(cardOf(reply)).toMatchObject({
        id: started[0]!.id,
        name: 'train',
        status: 'running',
        sandboxed: true,
        timeoutMin: 30,
        cwd: conv.settings.cwd,
      });
      expect(orchestrator.busy()).toBe(1);

      runs[0]!.onStdout!(Buffer.from('epoch 1: loss 0.3\n'));
      expect(cardOf(reply)!.tail).toBe('epoch 1: loss 0.3');
      runs[0]!.end({ code: 0 });
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      await finish(conv.id);

      expect(cardOf(reply)).toMatchObject({ status: 'succeeded', exitCode: 0, woke: 'woke' });
      const wake = conv.messages.find((m) => m.eventSource === 'job')!;
      expect(wake.author.kind).toBe('user');
      expect(textOf(wake)).toBe('@Alice The background job "train" ended: succeeded.');
      expect(wake.event).toContain('The background job "train" (' + started[0]!.id + ') that @Alice started succeeded (exit code 0)');
      expect(wake.event).toContain('epoch 1: loss 0.3');
      // The member reads it as Harness Relay's, not the user's words.
      expect(calls[1]!.prompt).toContain('<message from="user" via="job">');
      expect(calls[1]!.prompt).toContain('<event source="job">');
      expect(orchestrator.busy()).toBe(0);
      // Kept as it was across a restart of the store.
      const kept = store.get(conv.id)!.messages.find((m) => m.id === wake.id)!;
      expect(kept).toMatchObject({ eventSource: 'job' });
    }));

  it('keeps the wake in the queue while the team works, and sends it once the team is free', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      let release!: () => void;
      fake.gate = new Promise((r) => (release = r));
      await orchestrator.send(conv.id, 'meanwhile, tidy the README');
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      // Each turn is told which jobs still run.
      expect(calls[1]!.prompt).toContain("This chat's background jobs still running");
      expect(calls[1]!.prompt).toContain('"train": running for');
      runs[0]!.end({ code: 1 });
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('queued'));
      expect(conv.queue?.some((m) => m.eventSource === 'job')).toBe(true);
      release();
      await vi.waitFor(() => expect(calls).toHaveLength(3));
      await finish(conv.id);
      expect(calls[2]!.prompt).toContain('<event source="job">');
      expect(calls[2]!.prompt).toContain('failed (exit code 1)');
      expect(calls[2]!.prompt).not.toContain("This chat's background jobs still running");
    }));

  it("gives up a job's end that finds the queue full, logged with why, and wakes nobody", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      let release!: () => void;
      fake.gate = new Promise((r) => (release = r));
      await orchestrator.send(conv.id, 'meanwhile, tidy the README');
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      for (let i = 0; i < 20; i++) await orchestrator.send(conv.id, `later ${i}`);
      expect(conv.queue).toHaveLength(20);
      runs[0]!.end({ code: 1 });
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('none'));
      expect(conv.queue!.some((m) => m.eventSource === 'job')).toBe(false);
      const failed = store.durable.conversationEvents(conv.id, 500).filter((e) => e.kind === 'signal_failed');
      expect(failed).toHaveLength(1);
      expect(failed[0]!.runId).toBeUndefined();
      expect(failed[0]!.detail).toMatchObject({ kind: 'job_ended', disposition: 'dead_letter', reason: 'queue full' });
      release();
      orchestrator.stop(conv.id);
      await finish(conv.id);
    }));

  it('wakes nobody when the member asked not to be woken, when someone stopped it, or past the wakes in a row', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);

      const quiet = solo();
      startsJob(grants, { wake: false });
      await orchestrator.send(quiet.id, 'go');
      await finish(quiet.id);
      runs[0]!.end({ code: 0 });
      await vi.waitFor(() => expect(cardOf(quiet.messages.at(-1))!.woke).toBe('off'));
      expect(calls).toHaveLength(1);

      // Stop on its card: stopped, said why, nobody woken; a second Stop finds nothing running.
      const stopped = solo();
      const started = startsJob(grants);
      await orchestrator.send(stopped.id, 'go');
      await finish(stopped.id);
      expect(() => orchestrator.stopJob(stopped.id, 'job-missing')).toThrow(expect.objectContaining({ status: 404 }));
      const job = started[0]!;
      expect(() => orchestrator.stopJob(quiet.id, job.id)).toThrow(expect.objectContaining({ status: 404 }));
      orchestrator.stopJob(stopped.id, job.id);
      await vi.waitFor(() => expect(cardOf(stopped.messages.at(-1))!.status).toBe('stopped'));
      expect(cardOf(stopped.messages.at(-1))).toMatchObject({ reason: 'You pressed Stop on its card.', woke: 'off' });
      expect(() => orchestrator.stopJob(stopped.id, job.id)).toThrow(expect.objectContaining({ status: 409 }));
      expect(calls).toHaveLength(2);

      // Jobs woke the team too many times in a row without the user: a note, and no wake.
      const busy = solo();
      startsJob(grants);
      await orchestrator.send(busy.id, 'go');
      await finish(busy.id);
      for (let i = 0; i < 10; i++) {
        const m: ChatMessage = {
          id: `wake-${i}`,
          author: { kind: 'user' },
          createdAt: Date.now(),
          parts: [{ type: 'text', text: 'ended' }],
          status: 'done',
          event: 'x',
          eventSource: 'job',
        };
        busy.messages.push(m);
        store.saveMessage(busy.id, m, true);
      }
      const card = cardOf(busy.messages.find((m) => cardOf(m)));
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(card!.woke).toBe('limit'));
      expect(textOf(busy.messages.at(-1)!)).toContain('background jobs woke it 10 times in a row');
      // The note hands the chat back to the user: it needs them (the sidebar, the alerts, a project's For me to handle).
      expect(busy.messages.at(-1)!.parts[0]).toMatchObject({ type: 'text', handBack: 'job-wakes' });
      expect(store.list(() => false).find((c) => c.id === busy.id)!.handedBack).toBe(true);
      expect(calls).toHaveLength(3);
    }));

  it("sends a job's end held for a moment once the hold ends, looked at again on a timer a restart keeps, once for each job", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      const started = startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      // A request holds the chat for a moment (a settings change, say): nothing starts there meanwhile, and it lets go
      // by itself.
      (orchestrator as unknown as { reserve(id: string): () => void }).reserve(conv.id);
      const t0 = Date.now();
      runs[0]!.end({ code: 0 });
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('queued'));
      expect(store.durable.liveTimers(conv.id)).toEqual([
        expect.objectContaining({ kind: 'queue_retry', payload: { tries: 0, lang: 'en' } }),
      ]);
      // Recorded once for the job, settled as the queue keeps it.
      expect(store.durable.listSignals(conv.id)).toEqual([
        expect.objectContaining({ kind: 'job_ended', idempotencyKey: `job:${started[0]!.id}`, status: 'completed' }),
      ]);
      const [timer] = store.durable.liveTimers(conv.id);
      expect(timer!.wakeAt).toBeGreaterThanOrEqual(t0 + DURABLE_LIMITS.queueRetryMs);

      // Still held at its time: looked at again later.
      const tick = (o: InstanceType<typeof Orchestrator>, at: number) => new Scheduler(store, o, () => at).durableTimersTick(at);
      await tick(orchestrator, timer!.wakeAt);
      expect(calls).toHaveLength(1);
      const [again] = store.durable.liveTimers(conv.id);
      expect(again).toMatchObject({ kind: 'queue_retry', payload: { tries: 1 } });

      // Harness Relay restarts meanwhile, which ends the hold: the timer still sends the wake.
      const next = new Orchestrator(new Store(db), new Hub(), settings);
      setOrchestrator(next);
      await tick(next, again!.wakeAt);
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      await finish(conv.id);
      expect(calls[1]!.prompt).toContain('<event source="job">');
      expect(store.durable.liveTimers(conv.id)).toEqual([]);
    }));

  it("holds a job's end in the queue while Relay has handed the chat back to the user, until the user goes on", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      // The chat waits for the user (the relay's handoffs ran out, say).
      orchestrator.systemNote(conv, 'Reached the relay limit (1 hand-offs); back to you.', [], 'relay');
      runs[0]!.end({ code: 0 });
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('queued'));
      // Not started, nor started when something that held the chat lets go: it waits for the user, and the chat still does.
      expect(conv.queue?.map((m) => m.eventSource)).toEqual(['job']);
      await orchestrator.exclusive(conv.id, 'busy', async () => undefined);
      expect(orchestrator.isRunning(conv.id)).toBe(false);
      expect(calls).toHaveLength(1);
      expect(handedBack(conv.messages)).toBe(true);
      // Let the team continue: the job's end goes along, and the chat is no longer handed back.
      await orchestrator.send(conv.id, '');
      await finish(conv.id);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.prompt).toContain('<event source="job">');
      expect(conv.queue ?? []).toEqual([]);
      expect(handedBack(conv.messages)).toBe(false);
    }));

  it("holds a job's end in the queue after the user's Stop, which it does not end, until the user goes on", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      // The user asks something else, then presses Stop.
      let release!: () => void;
      fake.gate = new Promise((r) => (release = r));
      await orchestrator.send(conv.id, 'meanwhile, tidy the README');
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      orchestrator.stop(conv.id);
      release();
      fake.gate = Promise.resolve();
      await finish(conv.id);
      expect(store.get(conv.id)!.heldByStop).toBe(true);
      // The job ends: Harness Relay's own message, it waits in the queue, and the Stop still holds the chat.
      runs[0]!.end({ code: 0 });
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('queued'));
      expect(conv.queue?.map((m) => m.eventSource)).toEqual(['job']);
      expect(store.get(conv.id)!.heldByStop).toBe(true);
      await orchestrator.exclusive(conv.id, 'busy', async () => undefined);
      expect(orchestrator.isRunning(conv.id)).toBe(false);
      expect(calls).toHaveLength(2);
      expect(store.durable.liveTimers(conv.id)).toEqual([]);
      // Let the team continue: the job's end goes along.
      await orchestrator.send(conv.id, '');
      await finish(conv.id);
      expect(calls).toHaveLength(3);
      expect(calls[2]!.prompt).toContain('<event source="job">');
      expect(conv.queue ?? []).toEqual([]);
      expect(store.get(conv.id)!.heldByStop).toBeUndefined();
    }));

  it.each(['failed', 'to confirm'] as const)(
    "holds a job's end in the queue while a team design (%s) waits for the user's word, never looked at again by itself",
    (state) =>
      withLang('en', async () => {
        const grants = fakeGateway();
        const { runs } = standInJobs();
        settings.setJobs(true);
        const conv = solo();
        startsJob(grants);
        await orchestrator.send(conv.id, 'train it');
        await finish(conv.id);
        // The lead member's design of a team for a later message failed, or waits for the user to confirm it: the user
        // decides what comes next.
        const design: ChatMessage = {
          id: 'design',
          author: { kind: 'system' },
          createdAt: Date.now(),
          parts: [],
          status: 'done',
          plan:
            state === 'failed'
              ? { status: 'failed', lead: { provider: 'claude' } }
              : { status: 'ready', lead: { provider: 'claude' }, source: 'custom', agents: [agents[0]!], awaitingConfirmation: true },
        };
        conv.messages.push(design);
        store.saveMessage(conv.id, design, true);
        runs[0]!.end({ code: 0 });
        const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
        await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('queued'));
        // Waiting for the user, not for something that lets go by itself: no timer looks at it again.
        expect(conv.queue?.map((m) => m.eventSource)).toEqual(['job']);
        expect(store.durable.liveTimers(conv.id)).toEqual([]);
        await orchestrator.exclusive(conv.id, 'busy', async () => undefined);
        expect(orchestrator.isRunning(conv.id)).toBe(false);
        expect(calls).toHaveLength(1);
        // The user goes on (a message, or their word on the design): the job's end goes along.
        if (state === 'failed') await orchestrator.send(conv.id, 'go on');
        else orchestrator.declinePlan(conv.id, 'design');
        await finish(conv.id);
        expect(calls).toHaveLength(2);
        expect(calls[1]!.prompt).toContain('<event source="job">');
        expect(conv.queue ?? []).toEqual([]);
      }),
  );

  it('hands the chat back past the wakes in a row only once the run at work ends, so a later turn of it does not end that unseen', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs({ jobWakesInARow: 1 });
      settings.setJobs(true);
      // With team checks that send a failure back by themselves: not once the chat is handed back.
      writeFileSync(join(project, '.gitignore'), '.env\n');
      writeFileSync(join(project, '.env'), 'A=1\n');
      const conv = conversation({ mode: 'roundtable', permission: 'edit', checks: { protectedPaths: ['.env'], autoFix: true } });
      startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      // A job's end already woke the team once since the user's message: the next one is past the limit.
      const woke: ChatMessage = {
        id: 'woke-once',
        author: { kind: 'user' },
        createdAt: Date.now(),
        parts: [{ type: 'text', text: 'ended' }],
        status: 'done',
        event: 'x',
        eventSource: 'job',
      };
      conv.messages.push(woke);
      store.saveMessage(conv.id, woke, true);
      // The team goes on (Let the team continue: no message of the user's), Alice's turn held.
      let release!: () => void;
      fake.gates.Alice = new Promise((r) => (release = r));
      fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
      await orchestrator.send(conv.id, '');
      await vi.waitFor(() => expect(calls).toHaveLength(3));
      runs[0]!.end({ code: 0 });
      const card = cardOf(conv.messages.find((m) => cardOf(m)));
      await vi.waitFor(() => expect(card!.woke).toBe('limit'));
      // Not while the team works: Bob's turn, after Alice's, would come after the note and end it.
      expect(conv.messages.some((m) => handBackOf(m))).toBe(false);
      release();
      await finish(conv.id);
      // The checks failed and would have gone back to Bob by themselves: the hand-back came first.
      expect(calls.slice(2).map((c) => c.name)).toEqual(['Alice', 'Bob']);
      expect(conv.messages.filter((m) => m.checks).at(-1)!.checks!.status).toBe('failed');
      expect(conv.messages.some((m) => m.autoFix)).toBe(false);
      const note = conv.messages.at(-1)!;
      expect(handBackOf(note)).toBe('job-wakes');
      expect(textOf(note)).toContain('background jobs woke it 1 times in a row');
      expect(handedBack(conv.messages)).toBe(true);
      expect(store.list(() => false).find((c) => c.id === conv.id)!.handedBack).toBe(true);
    }));

  /**
   * A job's end refused at the wakes in a row (one, here) while Alice's turn is held: its card marked to hand the chat back
   * once the run ends. `release` lets the turn go on.
   */
  async function refusedWhileWorking(more: Partial<Conversation['settings']> = {}) {
    const grants = fakeGateway();
    const { runs } = standInJobs({ jobWakesInARow: 1 });
    settings.setJobs(true);
    const conv = conversation({ mode: 'roundtable', permission: 'edit', ...more });
    startsJob(grants);
    await orchestrator.send(conv.id, 'train it');
    await finish(conv.id);
    const woke: ChatMessage = {
      id: `woke-${conv.id}`,
      author: { kind: 'user' },
      createdAt: Date.now(),
      parts: [{ type: 'text', text: 'ended' }],
      status: 'done',
      event: 'x',
      eventSource: 'job',
    };
    conv.messages.push(woke);
    store.saveMessage(conv.id, woke, true);
    let release!: () => void;
    fake.gates.Alice = new Promise((r) => (release = r));
    const before = calls.length;
    await orchestrator.send(conv.id, '');
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(before));
    runs.at(-1)!.end({ code: 0 });
    const reply = conv.messages.find((m) => cardOf(m))!;
    await vi.waitFor(() => expect(cardOf(reply)!.woke).toBe('limit'));
    // Marked on its card, in the database too: no note while the team works.
    expect(cardOf(reply)!.handBackPending).toBe(true);
    expect(cardOf(new Store(db).get(conv.id)!.messages.find((m) => m.id === reply.id))!.handBackPending).toBe(true);
    expect(conv.messages.some((m) => handBackOf(m))).toBe(false);
    return { conv, reply, release };
  }
  const settled = (conv: Conversation, reply: ChatMessage) => {
    expect(cardOf(reply)!.handBackPending).toBeUndefined();
    expect(cardOf(new Store(db).get(conv.id)!.messages.find((m) => m.id === reply.id))!.handBackPending).toBeUndefined();
  };

  it('writes no hand-back at the run’s end when the user spoke meanwhile, queued or steered into the turn, or stopped the run', () =>
    withLang('en', async () => {
      // A message the user sends while Alice works waits in the queue, and goes on after the run: the count started again.
      const queued = await refusedWhileWorking();
      // A branch's copy of the card hands nothing back: the job's end belongs to the chat it was started in.
      const copy = await orchestrator.branch(queued.conv.id, queued.reply.id);
      expect(cardOf(copy.messages.find((m) => cardOf(m)))!.handBackPending).toBeUndefined();
      expect((await orchestrator.send(queued.conv.id, 'I am here: also do Y')).queued).toBe(true);
      queued.release();
      await finish(queued.conv.id);
      expect(queued.conv.messages.some((m) => handBackOf(m))).toBe(false);
      expect(textOf(queued.conv.messages.find((m) => m.author.kind === 'user' && textOf(m).includes('I am here'))!)).toBe(
        'I am here: also do Y',
      );
      settled(queued.conv, queued.reply);

      // Steered into Alice's running turn.
      fake.steer.add('Alice');
      const steered = await refusedWhileWorking({ steer: true });
      await orchestrator.send(steered.conv.id, 'I am here, steering');
      expect(steered.conv.messages.some((m) => m.steered)).toBe(true);
      steered.release();
      await finish(steered.conv.id);
      expect(steered.conv.messages.some((m) => handBackOf(m))).toBe(false);
      settled(steered.conv, steered.reply);
      fake.steer.clear();

      // Stop: the user is there, and knows.
      const stopped = await refusedWhileWorking();
      orchestrator.stop(stopped.conv.id);
      stopped.release();
      await finish(stopped.conv.id);
      expect(stopped.conv.messages.some((m) => handBackOf(m))).toBe(false);
      settled(stopped.conv, stopped.reply);
    }));

  it('keeps the hand-back through a restart: the run carried on after it ends with the note', () =>
    withLang('en', async () => {
      const { conv, reply } = await refusedWhileWorking();
      orchestrator.stopAll();
      await orchestrator.settled(10_000);
      orchestrator.stoppedCleanly();
      // Harness Relay stopped: no note, the mark kept for the run it carries on.
      expect(conv.messages.some((m) => handBackOf(m))).toBe(false);
      expect(cardOf(new Store(db).get(conv.id)!.messages.find((m) => m.id === reply.id))!.handBackPending).toBe(true);
      fake.gates = {};
      const kept = new Store(db);
      const next = new Orchestrator(kept, new Hub(), new SettingsStore(db), {
        context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
      } as never);
      try {
        next.useJobs(standInJobs({ jobWakesInARow: 1 }).manager);
        await next.resumeInterrupted();
        await vi.waitFor(() => expect(next.isRunning(conv.id)).toBe(false), { timeout: 20_000, interval: 50 });
        const after = kept.get(conv.id)!;
        expect(after.messages.filter((m) => handBackOf(m)).map(handBackOf)).toEqual(['job-wakes']);
        expect(handedBack(after.messages)).toBe(true);
        expect(after.messages.at(-1)!.author.kind).toBe('system');
        expect(cardOf(after.messages.find((m) => m.id === reply.id))!.handBackPending).toBeUndefined();
      } finally {
        next.stopAll();
        await next.settled(10_000);
      }
    }));

  it('hands the chat back at the next start when Harness Relay carries no run on after the restart', () =>
    withLang('en', async () => {
      const { conv } = await refusedWhileWorking();
      orchestrator.stopAll();
      await orchestrator.settled(10_000);
      orchestrator.stoppedCleanly();
      fake.gates = {};
      const saved = new SettingsStore(db);
      expect(saved.setLimits({ restartResumes: 0 })).not.toHaveProperty('error');
      const kept = new Store(db);
      const next = new Orchestrator(kept, new Hub(), saved, {
        context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
      } as never);
      try {
        next.useJobs(standInJobs({ jobWakesInARow: 1 }).manager);
        await next.resumeInterrupted();
        const after = kept.get(conv.id)!;
        expect(next.isRunning(conv.id)).toBe(false);
        // Not carried on (its note says so), and handed back: the job's end past the limit waits for the user.
        expect(handBackOf(after.messages.at(-1)!)).toBe('job-wakes');
        expect(after.messages.filter((m) => handBackOf(m))).toHaveLength(1);
      } finally {
        saved.setLimits({ restartResumes: null });
        next.stopAll();
        await next.settled(10_000);
      }
    }));

  it('writes no second note: a relay that ran out of handoffs in the same run, or a job’s end past the limit once handed back', () =>
    withLang('en', async () => {
      // The relay's handoffs run out in the run that held the job's end: one note, the relay's.
      const relay = await refusedWhileWorking({ mode: 'relay', maxHops: 1 });
      fake.reply = (name) => (name === 'Alice' ? '@Bob over to you.' : '@Alice back to you.');
      relay.release();
      await finish(relay.conv.id);
      expect(relay.conv.messages.filter((m) => handBackOf(m)).map(handBackOf)).toEqual(['relay']);
      settled(relay.conv, relay.reply);

      // Idle, handed back already: the next job's end past the limit writes nothing more.
      fake.reply = () => undefined;
      const grants = fakeGateway();
      const { runs } = standInJobs({ jobWakesInARow: 1 });
      const idle = solo();
      startsJob(grants);
      await orchestrator.send(idle.id, 'go');
      await finish(idle.id);
      const woke: ChatMessage = {
        id: `woke-${idle.id}`,
        author: { kind: 'user' },
        createdAt: Date.now(),
        parts: [{ type: 'text', text: 'ended' }],
        status: 'done',
        event: 'x',
        eventSource: 'job',
      };
      idle.messages.push(woke);
      store.saveMessage(idle.id, woke, true);
      orchestrator.systemNote(idle, 'Reached the relay limit (1 hand-offs); back to you.', [], 'relay');
      runs.at(-1)!.end({ code: 0 });
      const card = cardOf(idle.messages.find((m) => cardOf(m)));
      await vi.waitFor(() => expect(card!.woke).toBe('limit'));
      expect(idle.messages.filter((m) => handBackOf(m)).map(handBackOf)).toEqual(['relay']);
      expect(card!.handBackPending).toBeUndefined();
    }));

  it("stops a deleted chat's jobs and removes their folders, and every job when the server stops", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { manager } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      const first = startsJob(grants);
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      const job = first[0]!;
      const folder = jobFolder(conv.id, job.id, join(root, 'data'));
      expect(existsSync(folder)).toBe(true);
      await orchestrator.deleteConversation(conv.id);
      expect(job).toMatchObject({ status: 'stopped', reason: 'The chat was deleted.' });
      expect(existsSync(folder)).toBe(false);
      expect(calls).toHaveLength(1);

      const other = solo();
      const next = startsJob(grants);
      await orchestrator.send(other.id, 'go');
      await finish(other.id);
      const second = next[0];
      orchestrator.stopAll();
      await manager.settled();
      expect(cardOf(other.messages.at(-1))).toMatchObject({
        id: second!.id,
        status: 'stopped',
        reason: 'Harness Relay stopped while it ran.',
        woke: 'none',
      });
    }));

  it('stops the jobs of the replies a Retry or a Resend drops, and wakes nobody for them', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { manager } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      const started = startsJob(grants);
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      const question = conv.messages.find((m) => m.author.kind === 'user')!;
      await orchestrator.resend(conv.id, question.id, 'train it again');
      await finish(conv.id);
      await manager.settled();
      expect(started[0]).toMatchObject({ status: 'stopped', woke: 'off' });
      expect(manager.running()).toEqual([]);
      // The resent run, and no wake after it.
      expect(calls).toHaveLength(2);
      expect(conv.messages.some((m) => m.eventSource === 'job')).toBe(false);
    }));

  it("asks nothing in the run a job's end starts when the run that started it asked nothing either, now or from the queue", async () => {
    const grants = fakeGateway();
    const { runs } = standInJobs();
    settings.setJobs(true);
    const conv = solo();
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
    // A job an automation's run started, nobody watching.
    const unattended = () => {
      const job = orchestrator.jobs.start(
        { convId: conv.id, agentId: 'a', agentName: 'Alice', messageId: reply.id, unattended: true },
        { name: 'nightly', command: 'x', timeoutMin: 5, wake: true },
        { cwd: conv.settings.cwd, extraCwds: [], unsandboxed: true, protectedPaths: [], privateRoots: [] },
      );
      reply.parts.push(job.part);
      return job;
    };
    unattended();
    expect(grants.at(-1)!.ctx.unattended).toBe(false);
    runs.at(-1)!.end({ code: 0 });
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    await finish(conv.id);
    expect(grants.at(-1)!.ctx.unattended).toBe(true);

    // Its end queued while the user's own run goes on: the run that takes it from the queue asks nothing either.
    unattended();
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    await orchestrator.send(conv.id, 'meanwhile');
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(grants.at(-1)!.ctx.unattended).toBe(false);
    runs.at(-1)!.end({ code: 0 });
    await vi.waitFor(() => expect(conv.queue?.some((m) => m.job?.unattended)).toBe(true));
    release();
    await vi.waitFor(() => expect(calls).toHaveLength(4));
    await finish(conv.id);
    expect(grants.at(-1)!.ctx.unattended).toBe(true);
  });

  it("lets a branch's copy of a card neither stop nor read a job that goes on in the chat it was started in", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      standInJobs();
      settings.setJobs(true);
      const original = solo();
      const started = startsJob(grants);
      await orchestrator.send(original.id, 'go');
      await finish(original.id);
      const branch = solo();
      const copy: ChatMessage = {
        id: 'copied',
        author: { kind: 'agent', agentId: 'a' },
        createdAt: Date.now(),
        status: 'done',
        parts: [{ ...started[0]!, status: 'stopped', reason: 'It goes on in the chat it was started in.' }],
      };
      branch.messages.push(copy);
      store.saveMessage(branch.id, copy, true);
      const seen: string[] = [];
      fake.inTurn = async () => {
        const jobs = grants.at(-1)!.ctx.jobs!;
        seen.push(jobs.stop(started[0]!.id));
        await jobs.output(started[0]!.id, { chars: 100 }).catch((e: Error) => seen.push(e.message));
      };
      await orchestrator.send(branch.id, 'stop it');
      await finish(branch.id);
      expect(seen).toEqual([
        `The background job "train" (${started[0]!.id}) is not running in this chat: it stopped.`,
        'That job goes on in the chat it was started in: this chat cannot read it.',
      ]);
      expect(started[0]!.status).toBe('running');
      expect(() => orchestrator.stopJob(branch.id, started[0]!.id)).toThrow(expect.objectContaining({ status: 409 }));
    }));

  /** A job started outside a turn, with its card in `reply`, as one a turn of `owner` started. */
  const jobIn = (conv: Conversation, reply: ChatMessage, owner: Partial<JobOwner> = {}) => {
    const job = orchestrator.jobs.start(
      { convId: conv.id, agentId: 'a', agentName: 'Alice', messageId: reply.id, unattended: false, ...owner },
      { name: 'train', command: 'x', timeoutMin: 5, wake: true },
      { cwd: conv.settings.cwd, extraCwds: [], unsandboxed: true, protectedPaths: [], privateRoots: [] },
    );
    reply.parts.push(job.part);
    return job;
  };
  const firstReply = (conv: Conversation) => conv.messages.find((m) => m.author.kind === 'agent')!;

  it("drops a job's end that waits in the queue when a Resend drops the reply that started it", () =>
    withLang('en', async () => {
      fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      // Alice asks the user: the chat waits, and a job's end waits with it in the queue.
      fake.asking.add('Alice');
      await orchestrator.send(conv.id, 'train it');
      await finish(conv.id);
      expect(conv.pause).toBeDefined();
      const job = jobIn(conv, firstReply(conv));
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(job.part.woke).toBe('queued'));
      const question = conv.messages.find((m) => m.author.kind === 'user')!;
      await orchestrator.resend(conv.id, question.id, 'train it again');
      await finish(conv.id);
      expect(conv.queue?.some((m) => m.eventSource === 'job') ?? false).toBe(false);
      expect(calls.at(-1)!.prompt).not.toContain('via="job"');
    }));

  it("makes the run a job's end starts the automation's run when one of its runs started the job: its cards wait for the user", () =>
    withLang('en', async () => {
      fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      // As on macOS and Linux, where such a card can run (on Windows every one is blocked as `windows`, before this rule).
      orchestrator.interactiveDeps = { ...orchestrator.interactiveDeps, platform: 'linux' };
      const conv = solo();
      await orchestrator.send(conv.id, 'first');
      await finish(conv.id);
      // The woken member proposes a command to run by hand: from an automation's run, nobody watched it.
      fake.reply = (_name, prompt) =>
        prompt.includes('via="job"') ? 'Sign in first.\n\n<interactive reason="To sign in.">npm login</interactive>' : undefined;
      jobIn(conv, firstReply(conv), { unattended: true, automation: conv.id });
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      await finish(conv.id);
      const card = conv.messages.at(-1)!.parts.find((p) => p.type === 'interactive');
      expect(card).toMatchObject({ blocked: 'automation' });

      // One a run the user watched started (in another chat: this one waits for the user now): its card can be started.
      const watched = solo();
      await orchestrator.send(watched.id, 'first');
      await finish(watched.id);
      jobIn(watched, firstReply(watched));
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(calls).toHaveLength(4));
      await finish(watched.id);
      const second = watched.messages.at(-1)!.parts.find((p) => p.type === 'interactive');
      expect(second).toBeDefined();
      expect(second).not.toHaveProperty('blocked');
    }));

  it("keeps a run nobody watches so when a job's end reaches it from the queue, and an answer the user gives goes on as theirs", async () => {
    const grants = fakeGateway();
    const { runs } = standInJobs();
    settings.setJobs(true);
    const conv = conversation({ mode: 'roundtable', permission: 'edit' });
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    // A job of a member no longer in the team, which an automation's run started: its end wakes the whole team, asking nothing.
    let release!: () => void;
    fake.gates = { Alice: new Promise((r) => (release = r)) };
    jobIn(conv, firstReply(conv), { agentId: 'gone', agentName: 'Carol', unattended: true });
    runs.at(-1)!.end({ code: 0 });
    await vi.waitFor(() => expect(calls.at(-1)!.name).toBe('Alice'));
    expect(grants.at(-1)!.ctx.unattended).toBe(true);
    // Meanwhile another job, of Bob's, ends: its end goes into Bob's turn, and is no sign the user is here.
    jobIn(conv, firstReply(conv), { agentId: 'b', agentName: 'Bob' });
    runs.at(-1)!.end({ code: 0 });
    await vi.waitFor(() => expect(conv.queue?.some((m) => m.eventSource === 'job')).toBe(true));
    release();
    await vi.waitFor(() => expect(calls.at(-1)!.name).toBe('Bob'));
    await finish(conv.id);
    expect(calls.at(-1)!.prompt).toContain('via="job"');
    expect(grants.at(-1)!.ctx.unattended).toBe(true);
  });

  it("resumes the member that asked when the user answers, a job's end naming another member waiting beside the answer", () =>
    withLang('en', async () => {
      fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = conversation({ mode: 'roundtable', permission: 'edit' });
      conv.agents = [agents[0]!, agents[1]!];
      store.saveMeta(conv);
      fake.asking.add('Alice');
      await orchestrator.send(conv.id, 'pick one');
      await finish(conv.id);
      expect(conv.pause?.askers).toEqual(['a']);
      jobIn(conv, firstReply(conv), { agentId: 'b', agentName: 'Bob' });
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(conv.queue?.some((m) => m.eventSource === 'job')).toBe(true));
      calls.length = 0;
      await orchestrator.send(conv.id, 'ANSWER: A');
      await finish(conv.id);
      // Alice goes on with the answer (the job's end, which names Bob, is not the user's reply).
      expect(calls[0]!.name).toBe('Alice');
      expect(calls[0]!.prompt).toContain(
        'You asked the user a question and their reply is among the messages above (one marked via="job" is not their reply)',
      );
    }));

  it("lets the team checks' own fix go when only a job's end waits in the queue, which failing checks hold", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = conversation({ mode: 'roundtable', permission: 'edit', checks: { previewApp: true, autoFix: true } });
      conv.agents = [agents[0]!];
      store.saveMeta(conv);
      // Alice makes an app the preview cannot open (the checks fail and fix themselves), and starts a job that ends in her turn.
      fake.during = (name, cwd) => {
        if (name !== 'Alice' || calls.length > 1) return;
        mkdirSync(join(cwd, 'snake'), { recursive: true });
        writeFileSync(join(cwd, 'snake', 'main.py'), 'print(1)\n');
      };
      fake.inTurn = async () => {
        if (calls.length > 1) return;
        await grants.at(-1)!.ctx.jobs!.start({ name: 'train', command: 'x', timeoutMin: 5, wake: true });
        runs.at(-1)!.end({ code: 0 });
      };
      await orchestrator.send(conv.id, 'make a snake game');
      await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(2));
      await finish(conv.id);
      // The fix goes, as no message of the user's waits; the job's end waits, held by the checks that still fail.
      expect(calls[1]!.prompt).toContain('via="team-checks"');
      expect(calls[1]!.prompt).not.toContain('via="job"');
      expect(conv.queue?.filter((m) => m.eventSource === 'job')).toHaveLength(1);
    }));

  it("gives the woken member more of the job's output than its card shows, and says nobody was woken when the run could not start", () =>
    withLang('en', async () => {
      fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo();
      await orchestrator.send(conv.id, 'first');
      await finish(conv.id);
      const long = jobIn(conv, firstReply(conv));
      runs.at(-1)!.onStdout!(Buffer.from('y'.repeat(JOB_LIMITS.eventTailChars - 10)));
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      await finish(conv.id);
      expect(long.part.tail!.length).toBeLessThanOrEqual(JOB_LIMITS.tailChars + 2);
      const wake = conv.messages.find((m) => m.eventSource === 'job')!;
      expect(wake.event).toContain('y'.repeat(JOB_LIMITS.eventTailChars - 10));

      const failing = vi
        .spyOn(orchestrator as unknown as { start: () => Promise<void> }, 'start')
        .mockRejectedValueOnce(new Error('could not start'));
      const job = jobIn(conv, firstReply(conv));
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(job.part.woke).toBe('none'));
      expect(textOf(conv.messages.at(-1)!)).toContain('could not start');
      // Given up (a job's end is tried once), logged with why: no run took it.
      const failed = store.durable.conversationEvents(conv.id, 500).filter((e) => e.kind === 'signal_failed');
      expect(failed.at(-1)!.runId).toBeUndefined();
      expect(failed.at(-1)!.detail).toMatchObject({ kind: 'job_ended', disposition: 'dead_letter', reason: 'not started' });
      failing.mockRestore();
    }));

  // A Windows folder as the desktop app names it is a POSIX path, which a Windows test run has none of.
  it.skipIf(process.platform === 'win32')(
    'keeps the Windows folders the desktop app names (WSL2) from a job below full access, and gives native Windows no job tools',
    () =>
      withLang('en', async () => {
        // In WSL2, the server's environment names the Windows folders agents may not reach (RELAY_WINDOWS_PROTECTED).
        const appData = mkdtempSync(join(root, 'AppData-'));
        const was = process.env.RELAY_WINDOWS_PROTECTED;
        process.env.RELAY_WINDOWS_PROTECTED = JSON.stringify([appData, '/mnt/c/Users/nobody/AppData']);
        try {
          const grants = fakeGateway();
          const { runs, specs } = standInJobs();
          settings.setJobs(true);
          const conv = solo();
          startsJob(grants);
          await orchestrator.send(conv.id, 'train it');
          await finish(conv.id);
          expect(grants.at(-1)!.groups).toContain('jobs');
          expect(specs).toHaveLength(1);
          // Read-only in the working directory, its results folder alone writable, the Windows folder unreadable
          // (one that does not exist is left out, as a sandbox may refuse to start for it).
          expect(specs[0]).toMatchObject({ permission: 'read-only', cwd: conv.settings.cwd, allowedHosts: [] });
          expect(specs[0]!.protectedPaths).toContain(appData);
          expect(specs[0]!.protectedPaths).not.toContain('/mnt/c/Users/nobody/AppData');
          runs[0]!.end({ code: 0 });
          await vi.waitFor(() => expect(calls).toHaveLength(2));
          await finish(conv.id);

          // On Windows itself (the desktop app's server where WSL2 cannot run) a turn gets no job tools.
          const native = fakeGateway();
          standInJobs({}, { platform: 'win32' });
          const onWindows = solo();
          await orchestrator.send(onWindows.id, 'train it');
          await finish(onWindows.id);
          expect(native.flatMap((g) => g.groups)).not.toContain('jobs');
        } finally {
          if (was === undefined) delete process.env.RELAY_WINDOWS_PROTECTED;
          else process.env.RELAY_WINDOWS_PROTECTED = was;
        }
      }),
  );

  it('runs a project chat’s job in its team’s worktree, kept from the other chats’ worktrees and the project’s secret files', async () => {
    const grants = fakeGateway();
    const { specs } = standInJobs();
    settings.setJobs(true);
    store.createGroup({ id: 'g', name: 'Launch' });
    store.setTaskGroup('g', true, 'Ship v2');
    const folder = join(project, 'game');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'README.md'), 'game\n');
    writeFileSync(join(folder, '.env'), 'API_TOKEN=x\n');
    // A secret file under a folder named like a pattern: a job runs in Harness Relay's own sandbox, which takes
    // every path as a name, so that file alone is kept from it.
    mkdirSync(join(folder, 'app', '[id]'), { recursive: true });
    writeFileSync(join(folder, 'app', '[id]', 'api-key.ts'), 'export {};\n');
    writeFileSync(join(folder, 'app', '[id]', 'page.tsx'), 'export {};\n');
    store.setTaskRoot('g', await projectRoot(folder));
    const other = solo();
    const conv = solo();
    for (const c of [other, conv]) {
      store.moveToGroup(c.id, 'g');
      expect(await orchestrator.giveProjectFolder(c.id, folder)).toBe(true);
    }
    // The other chat's team works first, in a worktree of its own.
    await orchestrator.send(other.id, 'build the page');
    await finish(other.id);
    startsJob(grants);
    await orchestrator.send(conv.id, 'train it');
    await finish(conv.id);
    expect(specs).toHaveLength(1);
    const worktreeOf = (id: string) => store.get(id)!.worktrees[TEAM_WORKTREE]!.find((w) => w.root === folder)!.path;
    const own = worktreeOf(conv.id);
    expect(specs[0]).toMatchObject({ permission: 'read-only', cwd: own });
    // What its member's own turn may not read, a job it starts may not either: the other chat's worktrees
    // (the folder holding them, beside its own chat's) and the project's secret files.
    const theirs = join(own.slice(0, own.indexOf(sep + conv.id + sep)), other.id);
    expect(worktreeOf(other.id).startsWith(theirs + sep)).toBe(true);
    expect(specs[0]!.protectedPaths).toEqual(
      expect.arrayContaining([theirs, join(folder, '.env'), join(folder, 'app', '[id]', 'api-key.ts')]),
    );
    expect(specs[0]!.protectedPaths).not.toContain(join(folder, 'app'));
    expect(specs[0]!.protectedPaths.some((p) => own.startsWith(p))).toBe(false);
  });

  it('refuses a job past the limits, in the agent’s words', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      standInJobs();
      settings.setJobs(true);
      const conv = solo();
      const refused: string[] = [];
      fake.inTurn = async () => {
        const jobs = grants.at(-1)!.ctx.jobs!;
        for (let i = 0; i < 3; i++)
          await jobs.start({ name: `j${i}`, command: 'x', timeoutMin: 5, wake: true }).catch((e: Error) => refused.push(e.message));
      };
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(refused).toEqual([expect.stringContaining('already runs 2 background jobs')]);
      expect(conv.messages.at(-1)!.parts.filter((p) => p.type === 'job')).toHaveLength(2);
      // The tools reach this chat's jobs only.
      const jobs = grants.at(-1)!.ctx.jobs!;
      expect(jobs.list().map((j) => j.name)).toEqual(['j0', 'j1']);
      expect(() => jobs.stop('job-nope')).toThrow(/no background job job-nope in this chat/);
      expect(jobs.stop(jobs.list()[0]!.id)).toMatch(/^Stopping the background job "j0"/);
    }));

  it("keeps to the limits the server's environment sets: a chat's jobs at once, told in the briefing, and wakes in a row", () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs({ jobsPerChat: 1, jobWakesInARow: 3 });
      settings.setJobs(true);
      const conv = solo();
      const refused: string[] = [];
      fake.inTurn = async () => {
        const jobs = grants.at(-1)!.ctx.jobs!;
        for (let i = 0; i < 2; i++)
          await jobs.start({ name: `j${i}`, command: 'x', timeoutMin: 5, wake: true }).catch((e: Error) => refused.push(e.message));
      };
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(calls.at(-1)!.systemPrompt).toContain('A chat runs one job at once at most.');
      expect(refused).toEqual([expect.stringContaining('already runs 1 background job, the most at once')]);
      fake.inTurn = undefined;

      // Three wakes in a row without the user: the next end only updates its card.
      for (let i = 0; i < 3; i++) {
        const m: ChatMessage = {
          id: `wake-${i}`,
          author: { kind: 'user' },
          createdAt: Date.now(),
          parts: [{ type: 'text', text: 'ended' }],
          status: 'done',
          event: 'x',
          eventSource: 'job',
        };
        conv.messages.push(m);
        store.saveMessage(conv.id, m, true);
      }
      const card = cardOf(conv.messages.find((m) => cardOf(m)));
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(card!.woke).toBe('limit'));
      expect(textOf(conv.messages.at(-1)!)).toContain('background jobs woke it 3 times in a row');
      expect(calls).toHaveLength(1);
    }));

  it('releases dependent project tasks when a real JobManager silent (wake: false) job ends', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      store.createGroup({ id: 'g-job', name: 'Job Project' });
      store.setTaskGroup('g-job', true, 'Ship', undefined, { review: 'auto' });
      const upstream = solo();
      const downstream = solo();
      store.moveToGroup(upstream.id, 'g-job');
      store.moveToGroup(downstream.id, 'g-job');
      store.setTaskDepends(downstream.id, 'g-job', [upstream.id]);
      store.holdTaskOpening('g-job', downstream.id, 'Run downstream after silent job', false);

      fake.inTurn = async () => {
        await grants.at(-1)!.ctx.jobs!.start({ name: 'silent-build', command: 'echo ok', timeoutMin: 5, wake: false });
      };
      await orchestrator.send(upstream.id, 'kick off build');
      await finish(upstream.id);
      fake.inTurn = undefined;
      // Downstream stays held while the silent job is still running.
      expect(downstream.messages.filter((m) => m.author.kind === 'user')).toHaveLength(0);
      expect(store.taskOpening(downstream.id)).toBeDefined();

      // Ending the real JobManager job triggers `tell('end', job)` BEFORE `.finally(() => jobs.delete(id))`;
      // `JobManager.running()` must exclude the already-ended job so `taskRunEnded()` fires and releases downstream.
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() =>
        expect(downstream.messages.filter((m) => m.author.kind === 'user').map((m) => textOf(m))).toEqual([
          'Run downstream after silent job',
        ]),
      );
      await finish(downstream.id);
    }));

  it('preserves full access and member session state after a watched background job ends (direct and queued)', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      orchestrator.interactiveDeps = { ...orchestrator.interactiveDeps, platform: 'linux' };
      const conv = solo('full');
      const seenPerms: string[] = [];
      const seenPrompts: string[] = [];
      const seenSessionIds: (string | undefined)[] = [];
      const origRun = runners.claude.run;
      let turnCount = 0;
      let holdNext: Promise<void> | undefined;
      runners.claude.run = async (opts) => {
        turnCount++;
        seenPerms.push(opts.permission);
        seenPrompts.push(opts.systemPrompt);
        seenSessionIds.push(opts.sessionId);
        if (holdNext) {
          const wait = holdNext;
          holdNext = undefined;
          await wait;
        }
        if (turnCount === 1) {
          await grants.at(-1)!.ctx.jobs!.start({ name: 'train-1', command: 'echo 1', timeoutMin: 5, wake: true });
        } else if (turnCount === 2) {
          // A second job started during the watched job wake MUST also remain unsandboxed and watched!
          const second = await grants.at(-1)!.ctx.jobs!.start({ name: 'train-2', command: 'echo 2', timeoutMin: 5, wake: true });
          expect(second.sandboxed).toBe(false);
        }
        const reply = turnCount === 4 ? 'Queued wake done.\n\n<interactive reason="Sign in">npm login</interactive>' : `Done ${turnCount}`;
        opts.onEvent({ type: 'text', text: reply });
        return { sessionId: 'sess-full-1' };
      };
      try {
        // 1. Interactive full-access turn starts a watched background job.
        await orchestrator.send(conv.id, 'train it');
        await finish(conv.id);
        expect(seenPerms).toEqual(['full']);
        expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'full', unattended: false });
        expect(store.get(conv.id)!.agentState[conv.agents[0]!.id]).toMatchObject({
          permission: 'full',
          sessionId: 'sess-full-1',
        });

        // 2. First job finishes and wakes the member directly -> MUST remain 'full', attended, same session, accurate briefing!
        runs[0]!.end({ code: 0 });
        await vi.waitFor(() => expect(seenPerms).toHaveLength(2));
        await finish(conv.id);
        expect(seenPerms).toEqual(['full', 'full']);
        expect(seenSessionIds).toEqual([undefined, 'sess-full-1']);
        expect(seenPrompts[1]).toContain('Full access: you may edit files and run commands without approval');
        expect(seenPrompts[1]).toContain('with full access, as you do');
        expect(seenPrompts[1]).not.toContain('Unattended runs cap full access');
        expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'full', unattended: false });
        expect(store.get(conv.id)!.agentState[conv.agents[0]!.id]).toMatchObject({
          permission: 'full',
          sessionId: 'sess-full-1',
        });
        // Still attributed as autonomous for the rolling-24h autonomous budget safety net.
        expect(store.get(conv.id)!.messages.findLast((m) => m.author.kind === 'agent')?.autonomous).toBe(true);

        // 3. While the user runs Turn 3, the second watched job finishes and enters the queue -> drained by startQueued()
        //    MUST ALSO stay 'full', unattended: false, allow handoff cards, and keep the exact same session!
        let releaseTurn3!: () => void;
        holdNext = new Promise((r) => (releaseTurn3 = r));
        await orchestrator.send(conv.id, 'meanwhile inspect');
        await vi.waitFor(() => expect(seenPerms).toHaveLength(3));
        runs[1]!.end({ code: 0 });
        await vi.waitFor(() => expect(conv.queue?.some((m) => m.eventSource === 'job')).toBe(true));
        releaseTurn3();
        await vi.waitFor(() => expect(seenPerms).toHaveLength(4));
        await finish(conv.id);
        expect(seenPerms).toEqual(['full', 'full', 'full', 'full']);
        expect(seenSessionIds).toEqual([undefined, 'sess-full-1', 'sess-full-1', 'sess-full-1']);
        expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'full', unattended: false });
        const queuedCard = conv.messages.findLast((m) => m.author.kind === 'agent')!.parts.find((p) => p.type === 'interactive');
        expect(queuedCard).toBeDefined();
        expect(queuedCard).not.toHaveProperty('blocked');

        // 4. Subsequent interactive turn MUST still resume the exact same session (never wiped by a permission downgrade).
        await orchestrator.send(conv.id, 'next step');
        await finish(conv.id);
        expect(seenPerms).toEqual(['full', 'full', 'full', 'full', 'full']);
        expect(seenSessionIds).toEqual([undefined, 'sess-full-1', 'sess-full-1', 'sess-full-1', 'sess-full-1']);
      } finally {
        runners.claude.run = origRun;
      }
    }));

  it('keeps conv.allowRules and Approve-for-me working on watched job wakes, while failing closed on mixed watched+unattended queues', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);

      // 1. Edit + Approve-for-me + conv.allowRules chat: watched job wake honors BOTH allowRules AND Approve-for-me
      //    (for a command NOT in allowRules, startReview() runs and still excludes the synthetic job wake message).
      const editConv = solo('edit');
      editConv.settings.approvals = 'auto';
      editConv.allowRules = [{ kind: 'command', key: 'npm test' }];
      store.saveMeta(editConv);
      let ruleApproval: { allow: boolean; note?: string } | undefined;
      let reviewApproval: { allow: boolean; note?: string } | undefined;
      let wakeTurn = 0;
      fake.approverReply = '{"decision": "approve", "reason": "Matches the user request"}';
      fake.inTurn = async (_name, opts) => {
        wakeTurn++;
        if (wakeTurn === 1) {
          await grants.at(-1)!.ctx.jobs!.start({ name: 'build', command: 'npm run build', timeoutMin: 5, wake: true });
        } else if (wakeTurn === 2 && opts.requestApproval) {
          ruleApproval = await opts.requestApproval({ kind: 'command', command: 'npm test', detail: 'npm test' });
          reviewApproval = await opts.requestApproval({ kind: 'command', command: 'npm install lodash', detail: 'npm install lodash' });
        }
      };
      const approverBefore = calls.filter((c) => c.name === 'approver').length;
      await orchestrator.send(editConv.id, 'build and install lodash');
      await finish(editConv.id);
      runs[0]!.end({ code: 0 });
      await vi.waitFor(() => expect(wakeTurn).toBe(2));
      await finish(editConv.id);
      expect(ruleApproval).toEqual({ allow: true });
      expect(reviewApproval).toEqual({ allow: true });
      const approverCalls = calls.filter((c) => c.name === 'approver').slice(approverBefore);
      expect(approverCalls).toHaveLength(1);
      expect(approverCalls[0]!.prompt).toContain('build and install lodash');
      expect(approverCalls[0]!.prompt).not.toContain('background job "build" ended');
      expect(grants.at(-1)!.ctx.unattended).toBe(false);

      // 2. Mixed queue [watchedJob, unattendedJob] without any human message MUST fail closed as unattended (clamped to 'edit').
      fake.inTurn = undefined;
      const mixed = solo('full');
      const seenMixedPerms: string[] = [];
      const origRun = runners.claude.run;
      runners.claude.run = async (opts) => {
        seenMixedPerms.push(opts.permission);
        opts.onEvent({ type: 'text', text: 'ok' });
        return { sessionId: 's-mix' };
      };
      try {
        await orchestrator.send(mixed.id, 'init');
        await finish(mixed.id);
        expect(seenMixedPerms).toEqual(['full']);
        const reply = firstReply(mixed);
        let release!: () => void;
        runners.claude.run = async (opts) => {
          seenMixedPerms.push(opts.permission);
          if (seenMixedPerms.length === 2) await new Promise<void>((r) => (release = r));
          opts.onEvent({ type: 'text', text: 'ok' });
          return { sessionId: 's-mix' };
        };
        await orchestrator.send(mixed.id, 'busy');
        await vi.waitFor(() => expect(seenMixedPerms).toHaveLength(2));
        jobIn(mixed, reply, { unattended: false });
        jobIn(mixed, reply, { unattended: true });
        runs.at(-2)!.end({ code: 0 });
        runs.at(-1)!.end({ code: 0 });
        await vi.waitFor(() => expect(mixed.queue?.length).toBe(2));
        release();
        await vi.waitFor(() => expect(seenMixedPerms).toHaveLength(3));
        await finish(mixed.id);
        expect(seenMixedPerms).toEqual(['full', 'full', 'edit']);
        expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'edit', unattended: true });
      } finally {
        runners.claude.run = origRun;
      }

      // 3. Mixed queue [watchedJob, scheduledMsg (approvals: 'ask')] without a human message:
      //    MUST fail closed to unattended ('edit'), while still asking the user (refuseApprovals: false)!
      const mixedAsk = solo('full');
      mixedAsk.schedule = {
        text: 'please install',
        repeat: { kind: 'daily', time: '09:00' },
        timeZone: 'UTC',
        lang: 'en',
        enabled: true,
        approvals: 'ask',
        missed: 'skip',
        newChat: false,
        updatedAt: Date.now(),
      };
      store.saveSchedule(mixedAsk);
      await orchestrator.send(mixedAsk.id, 'seed');
      await finish(mixedAsk.id);
      let releaseBusy!: () => void;
      let busyEntered = false;
      fake.gates = { Alice: new Promise((r) => (releaseBusy = r)) };
      fake.inTurn = async () => {
        busyEntered = true;
      };
      await orchestrator.send(mixedAsk.id, 'working');
      await vi.waitFor(() => expect(busyEntered).toBe(true));
      jobIn(mixedAsk, firstReply(mixedAsk), { unattended: false });
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(mixedAsk.queue?.some((m) => m.eventSource === 'job')).toBe(true));
      const queuedSched = await orchestrator.sendScheduled(mixedAsk.id);
      expect(queuedSched.result).toBe('queued');
      const mixedAskPerms: string[] = [];
      fake.inTurn = async (_name, opts) => {
        mixedAskPerms.push(opts.permission);
      };
      fake.gates = {};
      releaseBusy();
      await vi.waitFor(() => expect(orchestrator.isWaiting(mixedAsk.id)).toBe(true));
      expect(mixedAskPerms).toEqual(['edit']);
      expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'edit', unattended: true });
      orchestrator.stop(mixedAsk.id);
      await finish(mixedAsk.id);

      // 4. Mixed queue [userMsg, unattendedJob]: the human message means the user is here -> stays 'full' and attended!
      fake.inTurn = undefined;
      const withHuman = solo('full');
      await orchestrator.send(withHuman.id, 'seed');
      await finish(withHuman.id);
      let releaseBusy2!: () => void;
      let busyEntered2 = false;
      fake.gates = { Alice: new Promise((r) => (releaseBusy2 = r)) };
      fake.inTurn = async () => {
        busyEntered2 = true;
      };
      await orchestrator.send(withHuman.id, 'working');
      await vi.waitFor(() => expect(busyEntered2).toBe(true));
      jobIn(withHuman, firstReply(withHuman), { unattended: true });
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(withHuman.queue?.some((m) => m.job?.unattended)).toBe(true));
      await orchestrator.send(withHuman.id, 'I am here now');
      const withHumanPerms: string[] = [];
      fake.inTurn = async (_name, opts) => {
        withHumanPerms.push(opts.permission);
      };
      fake.gates = {};
      releaseBusy2();
      await vi.waitFor(() => expect(withHumanPerms).toHaveLength(1));
      await finish(withHuman.id);
      expect(withHumanPerms).toEqual(['full']);
      expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'full', unattended: false });
    }));

  it('preserves full access for a watched job wake carried across server restart, real usage-limit reset (putOffForUsageReset), and auto-confirmed plan', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);
      const conv = solo('full');
      await orchestrator.send(conv.id, 'start');
      await finish(conv.id);

      // 1. Server restart during a watched job wake: checkpoint persists watchedJobWake -> carry-on stays 'full'.
      const seenAfterRestart: string[] = [];
      let wakeStarted = false;
      fake.gates = { Alice: new Promise(() => undefined) };
      fake.inTurn = async (_name, opts) => {
        if (!wakeStarted) wakeStarted = true;
        else seenAfterRestart.push(opts.permission);
      };
      try {
        jobIn(conv, firstReply(conv), { unattended: false });
        runs.at(-1)!.end({ code: 0 });
        await vi.waitFor(() => expect(wakeStarted).toBe(true));
        orchestrator.stopAll();
        await orchestrator.settled(10_000);
        orchestrator.stoppedCleanly();
        fake.gates = {};

        const kept = new Store(db);
        const next = new Orchestrator(kept, new Hub(), new SettingsStore(db), {
          context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
        } as never);
        try {
          next.gateway = orchestrator.gateway;
          next.outbox = orchestrator.outbox;
          next.useJobs(standInJobs().manager);
          await next.resumeInterrupted();
          await vi.waitFor(() => expect(seenAfterRestart).toHaveLength(1), { timeout: 20_000, interval: 50 });
          await vi.waitFor(() => expect(next.isRunning(conv.id)).toBe(false), { timeout: 20_000, interval: 50 });
          expect(seenAfterRestart).toEqual(['full']);
          expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'full', unattended: false });
        } finally {
          next.stopAll();
          await next.settled(10_000);
        }
      } finally {
        fake.gates = {};
        fake.inTurn = undefined;
      }

      // 2. Real usage-limit failure during a watched job wake -> putOffForUsageReset() persists watchedJobWake: true
      //    on the usage_reset timer -> makeUpTurn() runs at 'full' and stays budget-autonomous!
      const resetAt = Date.now() + 60_000;
      const limitStore = new Store(db);
      const limitOrch = new Orchestrator(limitStore, new Hub(), settings, {
        context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
        usageResetAt: async () => resetAt,
      } as never);
      setOrchestrator(limitOrch);
      limitOrch.gateway = orchestrator.gateway;
      limitOrch.outbox = orchestrator.outbox;
      const limitJobs = standInJobs();
      limitOrch.useJobs(limitJobs.manager);
      const timerConv = conversation({ mode: 'roundtable', permission: 'full' });
      timerConv.agents = [agents[0]!];
      limitStore.saveMeta(timerConv);
      await limitOrch.send(timerConv.id, 'kick off');
      await finish(timerConv.id);

      const seenMakeUp: string[] = [];
      const origRun2 = runners.claude.run;
      let hitLimit = false;
      runners.claude.run = async (opts) => {
        if (!hitLimit) {
          hitLimit = true;
          throw new Error('You have hit your usage limit; resets soon');
        }
        seenMakeUp.push(opts.permission);
        opts.onEvent({ type: 'text', text: 'made up' });
        return { sessionId: 's-makeup' };
      };
      try {
        const liveTimerConv = limitStore.get(timerConv.id)!;
        const job = limitJobs.manager.start(
          { convId: liveTimerConv.id, agentId: 'a', agentName: 'Alice', messageId: firstReply(liveTimerConv).id, unattended: false },
          { name: 'train', command: 'x', timeoutMin: 5, wake: true },
          { cwd: liveTimerConv.settings.cwd, extraCwds: [], unsandboxed: true, protectedPaths: [], privateRoots: [] },
        );
        firstReply(liveTimerConv).parts.push(job.part);
        limitJobs.runs.at(-1)!.end({ code: 0 });
        await vi.waitFor(() => expect(limitStore.durable.liveTimers(liveTimerConv.id).some((t) => t.kind === 'usage_reset')).toBe(true));
        await finish(liveTimerConv.id);
        const timer = limitStore.durable.liveTimers(liveTimerConv.id).find((t) => t.kind === 'usage_reset')!;
        expect(timer.payload).toMatchObject({ autonomous: true, watchedJobWake: true });
        await new Scheduler(limitStore, limitOrch, () => timer.wakeAt + 1).durableTimersTick(timer.wakeAt + 1);
        await vi.waitFor(() => expect(seenMakeUp).toHaveLength(1));
        await finish(liveTimerConv.id);
        expect(seenMakeUp).toEqual(['full']);
        expect(limitStore.get(liveTimerConv.id)!.messages.findLast((m) => m.author.kind === 'agent')?.autonomous).toBe(true);
      } finally {
        runners.claude.run = origRun2;
      }

      // 3. startConfirmed() (`answerNext`) carrying watchedJobWake: true stays 'full' and budget-autonomous.
      const planConv = limitStore.get(solo('full').id)!;
      const seenConfirmed: string[] = [];
      fake.inTurn = async (_name, opts) => {
        seenConfirmed.push(opts.permission);
      };
      try {
        expect(limitOrch.startConfirmed(planConv, false, undefined, { autonomous: true, watchedJobWake: true })).toBe(true);
        await vi.waitFor(() => expect(seenConfirmed).toHaveLength(1));
        await finish(planConv.id);
        expect(seenConfirmed).toEqual(['full']);
        expect(limitStore.get(planConv.id)!.messages.findLast((m) => m.author.kind === 'agent')?.autonomous).toBe(true);
      } finally {
        fake.inTurn = undefined;
      }
    }));

  it('keeps background jobs started by scheduled automations (ask or deny) clamped and unattended when they wake, and persists mid-run deliverBefore unattended upgrades across server restarts', () =>
    withLang('en', async () => {
      const grants = fakeGateway();
      const { runs } = standInJobs();
      settings.setJobs(true);

      // 1. Scheduled run with approvals: 'ask' on a 'full' chat starts a background job:
      //    both the scheduled turn and the job wake MUST stay clamped to 'edit' and unattended: true!
      const schedConv = solo('full');
      schedConv.schedule = {
        text: 'Nightly benchmark',
        repeat: { kind: 'daily', time: '09:00' },
        timeZone: 'UTC',
        lang: 'en',
        enabled: true,
        approvals: 'ask',
        missed: 'skip',
        newChat: false,
        updatedAt: Date.now(),
      };
      store.saveSchedule(schedConv);
      const schedPerms: string[] = [];
      let schedTurn = 0;
      fake.inTurn = async (_name, opts) => {
        schedTurn++;
        schedPerms.push(opts.permission);
        if (schedTurn === 1) {
          const started = await grants.at(-1)!.ctx.jobs!.start({ name: 'bench', command: 'echo ok', timeoutMin: 5, wake: true });
          expect(started.sandboxed).toBe(true);
        }
      };
      const sent = await orchestrator.sendScheduled(schedConv.id);
      expect(sent.result).toBe('sent');
      await finish(schedConv.id);
      runs.at(-1)!.end({ code: 0 });
      await vi.waitFor(() => expect(schedPerms).toHaveLength(2));
      await finish(schedConv.id);
      expect(schedPerms).toEqual(['edit', 'edit']);
      expect(grants.at(-1)!.ctx).toMatchObject({ permission: 'edit', unattended: true });

      // 2. Roundtable full chat: a watched job wakes Alice (full); while Alice runs, an unattended job ends for Bob
      //    and joins via deliverBefore() -> Bob's turn upgrades to unattended ('edit') AND checkpoint.resume persists
      //    refuseApprovals: true (without watchedJobWake) so a server restart mid-Bob's turn NEVER fails open to 'full'!
      fake.inTurn = undefined;
      const rt = conversation({ mode: 'roundtable', permission: 'full' });
      rt.agents = [agents[0]!, agents[1]!];
      store.saveMeta(rt);
      await orchestrator.send(rt.id, 'seed');
      await finish(rt.id);
      const rtPerms: { name: string; permission: string; unattended: boolean }[] = [];
      let releaseAlice!: () => void;
      fake.gates = { Alice: new Promise((r) => (releaseAlice = r)), Bob: new Promise(() => undefined) };
      fake.inTurn = async (name, opts) => {
        rtPerms.push({ name, permission: opts.permission, unattended: Boolean(grants.at(-1)!.ctx.unattended) });
      };
      try {
        // Watched job owned by removed agent wakes whole team (Alice then Bob).
        jobIn(rt, firstReply(rt), { agentId: 'gone', agentName: 'Carol', unattended: false });
        runs.at(-1)!.end({ code: 0 });
        await vi.waitFor(() => expect(rtPerms).toHaveLength(1));
        expect(rtPerms[0]).toEqual({ name: 'Alice', permission: 'full', unattended: false });
        // While Alice is running, an unattended job for Bob ends and enters the queue.
        jobIn(rt, firstReply(rt), { agentId: 'b', agentName: 'Bob', unattended: true });
        runs.at(-1)!.end({ code: 0 });
        await vi.waitFor(() => expect(rt.queue?.some((m) => m.job?.unattended)).toBe(true));
        releaseAlice();
        await vi.waitFor(() => expect(rtPerms).toHaveLength(2));
        expect(rtPerms[1]).toEqual({ name: 'Bob', permission: 'edit', unattended: true });

        // Server restarts while Bob is running: carried-on turn MUST still run at 'edit' + unattended: true!
        orchestrator.stopAll();
        await orchestrator.settled(10_000);
        orchestrator.stoppedCleanly();
        fake.gates = {};
        const kept = new Store(db);
        const next = new Orchestrator(kept, new Hub(), new SettingsStore(db), {
          context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
        } as never);
        try {
          next.gateway = orchestrator.gateway;
          next.outbox = orchestrator.outbox;
          next.useJobs(standInJobs().manager);
          await next.resumeInterrupted();
          await vi.waitFor(() => expect(rtPerms).toHaveLength(3), { timeout: 20_000, interval: 50 });
          await vi.waitFor(() => expect(next.isRunning(rt.id)).toBe(false), { timeout: 20_000, interval: 50 });
          expect(rtPerms[2]).toEqual({ name: 'Bob', permission: 'edit', unattended: true });
        } finally {
          next.stopAll();
          await next.settled(10_000);
        }
      } finally {
        fake.gates = {};
        fake.inTurn = undefined;
      }
    }));
});

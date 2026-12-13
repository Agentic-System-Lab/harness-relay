/*
 * Team checks (`ConversationSettings.checks`): Harness Relay checking the team's work itself once the
 * team has answered — the card after the replies, who changed what, when there is none, the result in
 * the next turn's prompt, what waits in the queue while it fails, Check again, Skip and Fix, a result
 * gone stale, the lead review reading it, parallel mode, a run that stopped to ask, and a schedule's run.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { STOP_HELD, TEAM_WORKTREE, type ChatMessage, type Conversation } from '../src/shared/types';
import { checksHold, latestChecks } from '../src/shared/checks';
import { handBackOf, handedBack } from '../src/shared/handBack';
import {
  agentMessages,
  calls,
  defaultCheckCommandDeps,
  Hub,
  RunCheck,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  project,
  root,
  runners,
  store,
  Store,
  textOf,
  withLang,
} from './orchestrator-harness';
import { commitWorktree } from '../src/server/workspace';
import { stuck } from './timeouts';

const cards = (conv: Conversation) => conv.messages.filter((m) => m.checks);
const lastCard = (conv: Conversation) => cards(conv).at(-1)!;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: project, encoding: 'utf8' });
const promptOf = (name: string, nth = -1) => calls.filter((c) => c.name === name).at(nth)!.prompt;

/** A conversation whose team may not change `.env` (ignored by git), and must commit as `feat: …`. */
function checked(settings: Parameters<typeof conversation>[0] = {}): Conversation {
  writeFileSync(join(project, '.gitignore'), '.env\n');
  writeFileSync(join(project, '.env'), 'A=1\n');
  return conversation({
    mode: 'roundtable',
    permission: 'edit',
    checks: { protectedPaths: ['.env'], commitPattern: '^feat' },
    ...settings,
  });
}

describe('team checks', () => {
  it('checks the team’s work once it has answered, and puts each change down to the turn it happened in', async () => {
    const conv = checked();
    fake.during = (name) => {
      if (name === 'Bob') writeFileSync(join(project, '.env'), 'A=2\n');
      if (name === 'Alice') {
        git('add', 'Alice.txt');
        git('commit', '-q', '-m', 'Add Alice');
      }
    };
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);

    const card = lastCard(conv);
    expect(conv.messages.at(-1)).toBe(card);
    expect(card.author.kind).toBe('system');
    const checks = card.checks!;
    expect(checks.status).toBe('failed');
    expect(checks.when).toBe('run');
    expect(checks.replyIds).toEqual(conv.messages.filter((m) => m.author.kind === 'agent').map((m) => m.id));
    expect(checks.outcomes).toEqual([
      { rule: 'paths', status: 'failed', findings: [{ path: '.env', change: 'changed', by: 'Bob' }] },
      { rule: 'commits', status: 'failed', findings: [expect.objectContaining({ subject: 'Add Alice', by: 'Alice' })] },
    ]);
    // Saved, with where the run started from (the server's only).
    const saved = new Store(db).get(conv.id)!;
    expect(saved.messages.at(-1)!.checks).toEqual(checks);
    expect(store.checksBaseline(conv.id, card.id)).toMatchObject({ patterns: ['.env'] });
  });

  it('tells the agents the rules in their briefing, and what failed in their next turn, once', async () => {
    const conv = checked();
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const briefing = calls.find((c) => c.name === 'Alice')!.systemPrompt!;
    expect(briefing).toContain('Team checks: once the team has answered, Harness Relay checks');
    expect(briefing).toContain('matching these patterns (gitignore-like, in every working directory, ignored files too): .env');
    expect(briefing).toContain("Every commit's subject must match this regular expression: /^feat/");

    fake.during = undefined;
    await orchestrator.send(conv.id, 'again');
    await finish(conv.id);
    const prompt = promptOf('Alice');
    expect(prompt).toContain('<team_checks status="failed">');
    expect(prompt).toContain(".env: changed (in @Bob's turn)");
    expect(prompt).toContain('Fix it so that the whole result passes');
    // Nobody put the file back: that run's own result still fails, and replaces the first. The next
    // turns are shown the latest only, once.
    expect(cards(conv).map((m) => m.checks!.status)).toEqual(['failed', 'failed']);
    await orchestrator.send(conv.id, 'third');
    await finish(conv.id);
    const third = promptOf('Bob');
    expect(third.match(/<team_checks/g)).toHaveLength(1);
    expect(third).toContain(".env: changed (in @Bob's turn)");
  });

  it('posts nothing when the run cannot write, or the list is empty', async () => {
    const quiet = checked({ permission: 'read-only' });
    await orchestrator.send(quiet.id, 'go');
    await finish(quiet.id);
    expect(cards(quiet)).toEqual([]);
    const none = conversation({ mode: 'roundtable', permission: 'edit', checks: {} });
    await orchestrator.send(none.id, 'go');
    await finish(none.id);
    expect(cards(none)).toEqual([]);
  });

  it('passes a run that kept to the rules, with nothing to check where no commit was made', async () => {
    const conv = checked();
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(lastCard(conv).checks).toMatchObject({
      status: 'passed',
      outcomes: [
        { rule: 'paths', status: 'passed' },
        { rule: 'commits', status: 'na', reason: expect.any(String) },
      ],
    });
  });

  it('holds what the user wrote meanwhile while it fails: Send sends it, Skip lets it go', async () => {
    const conv = checked();
    let open!: () => void;
    // Written during the last turn: no turn of this run is left to take it.
    fake.gates.Bob = new Promise((r) => (open = r));
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Bob')).toBe(true));
    expect((await orchestrator.send(conv.id, 'and then this')).queued).toBe(true);
    open();
    await finish(conv.id);
    expect(lastCard(conv).checks!.status).toBe('failed');
    // It waits for the user.
    expect(conv.queue?.map(textOf)).toEqual(['and then this']);
    expect(orchestrator.isRunning(conv.id)).toBe(false);

    const skipped = orchestrator.skipChecks(conv.id, lastCard(conv).id);
    expect(skipped.checks!.skippedAt).toBeGreaterThan(0);
    expect(skipped.checks!.status).toBe('failed'); // not a pass
    await finish(conv.id);
    expect(conv.queue ?? []).toEqual([]);
    expect(conv.messages.some((m) => m.author.kind === 'user' && textOf(m) === 'and then this')).toBe(true);
    // Skipped, it is not the team's to fix any more.
    expect(promptOf('Alice')).not.toContain('<team_checks');
  });

  it('refuses Skip and a fix the user pressed Stop after while they were on their way, before the card or the queue changes', async () => {
    const conv = checked();
    let open!: () => void;
    fake.gates.Bob = new Promise((r) => (open = r));
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Bob')).toBe(true));
    expect((await orchestrator.send(conv.id, 'and then this')).queued).toBe(true);
    open();
    await finish(conv.id);
    delete fake.gates.Bob;
    fake.during = undefined;
    const card = lastCard(conv);
    expect(card.checks!.status).toBe('failed');
    const told = vi.spyOn((orchestrator as unknown as { hub: InstanceType<typeof Hub> }).hub, 'emit');
    const before = JSON.stringify(new Store(db).get(conv.id));
    const callsBefore = calls.length;
    for (const [what, act] of [
      ['Skip', async () => orchestrator.skipChecks(conv.id, card.id)],
      ['a fix', () => orchestrator.fixChecks(conv.id, card.id, conv.agents[0]!.id)],
    ] as const) {
      told.mockClear();
      let go!: () => void;
      const body = new Promise<void>((r) => (go = r));
      const doing = withLang('en', () =>
        orchestrator.actsFrom(conv.id, async () => {
          await body;
          return act();
        }),
      );
      // The chat's Stop, another request, with nothing going: counted, the chat not held.
      orchestrator.actsFrom(conv.id, () => orchestrator.stop(conv.id));
      go();
      await expect(doing, what).rejects.toMatchObject({ status: 409, code: STOP_HELD });
      await finish(conv.id);
      expect(
        told.mock.calls.filter(([id]) => id === conv.id),
        what,
      ).toEqual([]);
      expect(JSON.stringify(new Store(db).get(conv.id)), what).toBe(before);
      expect(calls, what).toHaveLength(callsBefore);
    }
    told.mockRestore();
    // Done again, from after the Stop: the card is skipped, and what waited goes.
    expect(orchestrator.skipChecks(conv.id, card.id).checks!.skippedAt).toBeGreaterThan(0);
    await finish(conv.id);
    expect(conv.queue ?? []).toEqual([]);
  });

  it('checks the latest result again from where its run started, and refuses another one', async () => {
    const conv = checked();
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const failed = lastCard(conv);
    // The user puts the file back.
    writeFileSync(join(project, '.env'), 'A=1\n');
    const again = await orchestrator.recheckChecks(conv.id, failed.id);
    expect(again).toBe(lastCard(conv));
    expect(again.checks).toMatchObject({ status: 'passed', when: 'recheck', replyIds: failed.checks!.replyIds });
    await expect(orchestrator.recheckChecks(conv.id, failed.id)).rejects.toMatchObject({ status: 409 });
    await expect(orchestrator.recheckChecks(conv.id, 'nope')).rejects.toThrow();
    expect(() => orchestrator.skipChecks(conv.id, again.id)).toThrow();
  });

  it('keeps the source chat’s check result as history in a branch', async () => {
    const conv = checked();
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const source = lastCard(conv);
    await orchestrator.send(conv.id, '@Bob continue');
    await finish(conv.id);

    const branch = await orchestrator.branch(conv.id, agentMessages(conv).at(-1)!.id);
    const copied = lastCard(branch);
    expect(copied.checks).toMatchObject({
      status: 'failed',
      replyIds: agentMessages(branch)
        .slice(0, 2)
        .map((m) => m.id),
    });
    expect(latestChecks(branch.messages)).toBeUndefined();
    expect(checksHold(branch.messages)).toBeUndefined();
    await expect(orchestrator.recheckChecks(branch.id, copied.id)).rejects.toMatchObject({ status: 409 });
    expect(checksHold(conv.messages)).toBe(source);
  });

  it('asks one member to fix it: a message from the user, and a turn of its own that is shown the result', async () => {
    const conv = checked();
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const card = lastCard(conv);
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=1\n');
    calls.length = 0;
    await withLang('en', () => orchestrator.fixChecks(conv.id, card.id, 'b'));
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(calls[0]!.prompt).toContain('<team_checks status="failed">');
    const asked = conv.messages.filter((m) => m.author.kind === 'user').at(-1)!;
    expect(textOf(asked)).toBe('@Bob please fix what failed in the latest team checks (the whole result has to pass).');
    expect(card.checks!.fixBy).toBe('Bob');
    // Bob put it back: the run's own result passes.
    expect(lastCard(conv).checks!.status).toBe('passed');
    await expect(orchestrator.fixChecks(conv.id, lastCard(conv).id, 'b')).rejects.toThrow();
  });

  it('keeps a held follow-up out of the designated fix turn', async () => {
    const conv = checked();
    let release!: () => void;
    fake.gates.Bob = new Promise((resolve) => (release = resolve));
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Bob')).toBe(true));
    await orchestrator.send(conv.id, 'my queued question');
    release();
    await finish(conv.id);

    await orchestrator.fixChecks(conv.id, lastCard(conv).id, 'b');
    await finish(conv.id);
    expect(promptOf('Bob')).not.toContain('my queued question');
    expect(conv.queue?.map(textOf)).toEqual(['my queued question']);
  });

  it('marks the latest result stale once a later turn changes the working directory', async () => {
    const conv = checked();
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const first = lastCard(conv);
    expect(first.checks!.stale).toBeUndefined();
    await orchestrator.send(conv.id, 'more');
    await finish(conv.id);
    expect(first.checks!.stale).toBe(true);
    expect(lastCard(conv).checks!.stale).toBeUndefined();
  });

  it('lets the lead review read how the checks went', async () => {
    const conv = checked({ leadReview: true });
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const review = calls.find((c) => c.name === 'reviewer')!;
    expect(review.prompt).toContain('<team_checks status="failed">');
    expect(review.prompt).toContain('- protected paths: failed (.env changed by @Bob)');
    // The card comes before the review's.
    const at = (m?: ChatMessage) => conv.messages.indexOf(m!);
    expect(at(lastCard(conv))).toBeLessThan(at(conv.messages.find((m) => m.review)));
  });

  it('in parallel mode, finds a protected file in a member’s worktree and checks no commit format', async () => {
    const conv = checked({ mode: 'parallel', checks: { protectedPaths: ['Bob.txt'], commitPattern: '^feat' } });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(lastCard(conv).checks!.outcomes).toEqual([
      { rule: 'paths', status: 'failed', findings: [{ path: 'Bob.txt', change: 'added', worktree: true, by: 'Bob' }] },
      { rule: 'commits', status: 'na', reason: expect.any(String) },
    ]);
  });

  it('in its own worktree, checks the team’s work there: not what another conversation changes in the folder meanwhile', async () => {
    const conv = checked({ checks: { protectedPaths: ['.env', 'Bob.txt'], commitPattern: '^feat', commands: [{ id: 'c', run: 'true' }] } });
    conv.agents = conv.agents.filter((a) => a.id === 'b');
    // Another conversation writes in the folder, and goes on doing so while the team works.
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    const other = conversation({ mode: 'roundtable', permission: 'edit' });
    other.agents = other.agents.filter((a) => a.id === 'a');
    await orchestrator.send(other.id, 'go');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    fake.gate = Promise.resolve();
    fake.during = (name) => {
      if (name === 'Bob') writeFileSync(join(project, '.env'), 'A=3\n'); // the other conversation's change
    };
    await withLang('en', () => orchestrator.send(conv.id, 'go'));
    await finish(conv.id);
    expect(calls.at(-1)!.cwd).toBe(conv.worktrees[TEAM_WORKTREE]![0]!.path);
    expect(lastCard(conv).checks!.outcomes).toEqual([
      { rule: 'paths', status: 'failed', findings: [{ path: 'Bob.txt', change: 'added', by: 'Bob' }] },
      {
        rule: 'commits',
        status: 'na',
        reason:
          "The team works in this conversation's own worktree, whose result is applied without its commits, so the commit format is not checked.",
      },
      // Run when the result is applied.
      expect.objectContaining({ rule: 'command', status: 'na', reason: expect.stringContaining("this conversation's own worktree") }),
    ]);
    // The briefing gives the rules as they are checked there: no commit format, the commands at the apply.
    const briefing = calls.at(-1)!.systemPrompt!;
    expect(briefing).not.toContain("Every commit's subject must match");
    // Native Windows runs no commands, so its briefing names none.
    expect(briefing.includes("when the team's result is applied")).toBe(process.platform !== 'win32');
    // Check again looks there too.
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    expect(lastCard(conv).checks!.outcomes[0]).toEqual({
      rule: 'paths',
      status: 'failed',
      findings: [{ path: 'Bob.txt', change: 'added', by: 'Bob' }],
    });
    release();
    await finish(other.id);
  });

  it('checks in the team’s worktree a result that did not pass in the folder, from where its run began', async () => {
    const conv = checked({ checks: { protectedPaths: ['.env', 'Bob.txt'] } });
    conv.agents = conv.agents.filter((a) => a.id === 'b');
    // In the folder: Bob adds a protected file.
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(lastCard(conv).checks).toMatchObject({ status: 'failed', outcomes: [{ findings: [{ path: 'Bob.txt', by: 'Bob' }] }] });
    // Another conversation takes the folder; the team's next run, in its own worktree, has not put it back.
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    const other = conversation({ mode: 'roundtable', permission: 'edit' });
    other.agents = other.agents.filter((a) => a.id === 'a');
    const before = calls.length;
    await orchestrator.send(other.id, 'go');
    await vi.waitFor(() => expect(calls).toHaveLength(before + 1));
    fake.gate = Promise.resolve();
    await orchestrator.send(conv.id, 'look again');
    await finish(conv.id);
    expect(calls.at(-1)!.cwd).toBe(conv.worktrees[TEAM_WORKTREE]![0]!.path);
    // Still failing, as the run in the folder found it; `.env` (ignored, so not in the copy) is not taken for removed.
    expect(lastCard(conv).checks!.outcomes[0]).toEqual({
      rule: 'paths',
      status: 'failed',
      findings: [{ path: 'Bob.txt', change: 'added', by: 'Bob' }],
    });
    // Removed in the copy: it passes.
    fake.during = (name, cwd) => name === 'Bob' && rmSync(join(cwd, 'Bob.txt'), { force: true });
    await orchestrator.send(conv.id, 'remove it');
    await finish(conv.id);
    expect(lastCard(conv).checks!.outcomes[0]).toMatchObject({ rule: 'paths', status: 'passed' });
    release();
    await finish(other.id);
  });

  it('checks what was done when the team stops to ask the user something', async () => {
    const conv = checked();
    fake.asking.add('Alice');
    fake.during = (name) => name === 'Alice' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(conv.pause).toBeDefined();
    expect(lastCard(conv).checks).toMatchObject({ status: 'failed', when: 'pause' });
  });

  it('makes a failure in a run a schedule started, that nobody watched, the schedule’s failure', async () => {
    const conv = checked();
    conv.schedule = {
      text: 'nightly',
      repeat: { kind: 'interval', hours: 1 },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: Date.now(),
      nextRunAt: Date.now() + 3_600_000,
    };
    store.saveSchedule(conv);
    let open!: () => void;
    fake.gate = new Promise((r) => (open = r));
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await withLang('en', async () => {
      expect((await orchestrator.sendScheduled(conv.id)).result).toBe('sent');
      // As the scheduler records it once the message went.
      conv.schedule = { ...conv.schedule!, lastResult: 'sent', lastRunAt: Date.now() };
      open();
      await finish(conv.id);
    });
    expect(lastCard(conv).checks!.status).toBe('failed');
    expect(conv.schedule).toMatchObject({ lastResult: 'failed', lastError: 'The team checks did not pass' });
  });

  it('leaves a held user follow-up in the queue when an automation runs', async () => {
    const conv = checked();
    let release!: () => void;
    fake.gates.Bob = new Promise((resolve) => (release = resolve));
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Bob')).toBe(true));
    await orchestrator.send(conv.id, 'my queued question');
    release();
    await finish(conv.id);
    expect(checksHold(conv.messages)).toBeDefined();

    conv.schedule = {
      text: 'nightly',
      repeat: { kind: 'interval', hours: 1 },
      timeZone: 'UTC',
      lang: 'en',
      enabled: true,
      approvals: 'deny',
      missed: 'skip',
      newChat: false,
      updatedAt: Date.now(),
    };
    store.saveSchedule(conv);
    expect((await orchestrator.sendScheduled(conv.id)).result).toBe('sent');
    await finish(conv.id);
    expect(conv.messages.filter((m) => m.author.kind === 'user').map(textOf)).toEqual(['go', 'nightly']);
    expect(conv.queue?.map(textOf)).toEqual(['my queued question']);
  });

  it('copies a template’s list into a conversation that has none, and never over one it has', async () => {
    const preset = {
      id: 'user-t',
      name: 'T',
      agents: conversation({}).agents,
      settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 5, permission: 'edit' as const, checks: { protectedPaths: ['.env'] } },
    };
    store.savePreset(preset);
    const apply = (conv: Conversation) =>
      (orchestrator as unknown as { applyPlan: (c: Conversation, p: object) => void }).applyPlan(conv, {
        status: 'ready',
        source: 'template',
        presetId: 'user-t',
        agents: preset.agents,
        settings: { mode: 'roundtable', rounds: 1, maxHops: 5 },
      });
    const fresh = conversation({});
    apply(fresh);
    expect(fresh.settings.checks).toEqual({ protectedPaths: ['.env'] });
    const own = conversation({ checks: {} });
    apply(own);
    expect(own.settings.checks).toEqual({});
    // Settings' default as it was copied in takes the template's rules in with its own, unmarked from then on.
    const copied = conversation({ checks: { protectedPaths: ['*.pem'], commitPattern: '^feat', fromDefault: true } });
    apply(copied);
    expect(copied.settings.checks).toEqual({ protectedPaths: ['*.pem', '.env'], commitPattern: '^feat' });
    // Once changed it is the chat's own, and stays.
    const changed = conversation({ checks: { commitPattern: '^fix' } });
    apply(changed);
    expect(changed.settings.checks).toEqual({ commitPattern: '^fix' });
    // A template without rules leaves the default.
    store.savePreset({ ...preset, id: 'user-t', settings: { ...preset.settings, checks: {} } });
    const kept = conversation({ checks: { commitPattern: '^feat', fromDefault: true } });
    apply(kept);
    expect(kept.settings.checks).toEqual({ commitPattern: '^feat', fromDefault: true });
  });
});

describe('team checks: commands', () => {
  const commandOf = (conv: Conversation, id = 'c') =>
    lastCard(conv).checks!.outcomes.find((o) => o.rule === 'command' && o.commandId === id)!;
  const commanded = (run: string, settings: Parameters<typeof conversation>[0] = {}) =>
    conversation({ mode: 'roundtable', permission: 'full', checks: { commands: [{ id: 'c', run }] }, ...settings });
  /**
   * Stands in for the shell a command runs in, which says it started (`entered`), waits for `gate` (or
   * Stop) and exits 0; as on Linux, so that it runs on every system the tests do (commands are not run
   * on Windows).
   */
  const gated = (gate: Promise<void>, entered?: () => void) =>
    ({
      ...defaultCheckCommandDeps,
      platform: 'linux',
      runShellScript: async (_sh: string, _flags: readonly string[], _script: string, o: { signal?: AbortSignal }) => {
        entered?.();
        if (!o.signal?.aborted) await Promise.race([gate, new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }))]);
        const aborted = Boolean(o.signal?.aborted);
        return {
          code: aborted ? null : 0,
          signal: null,
          stdout: '',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          aborted,
          timedOut: false,
        };
      },
    }) as typeof defaultCheckCommandDeps;

  it.skipIf(process.platform === 'win32')(
    'runs them once the team has finished, and shows the next turn the end of what a failing one printed',
    async () => {
      const conv = commanded('if [ -e Bob.txt ]; then echo "Bob.txt should not be here"; exit 1; fi');
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(lastCard(conv).checks!.status).toBe('failed');
      expect(commandOf(conv)).toMatchObject({ status: 'failed', exitCode: 1, unsandboxed: true, output: 'Bob.txt should not be here' });
      const briefing = calls.find((c) => c.name === 'Alice')!.systemPrompt!;
      expect(briefing).toContain('These commands must succeed');
      await orchestrator.send(conv.id, 'fix it');
      await finish(conv.id);
      const prompt = promptOf('Alice');
      expect(prompt).toContain('- Command `if [ -e Bob.txt ]');
      expect(prompt).toContain('<command_output>\nBob.txt should not be here\n</command_output>');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'passes one that succeeds, and says what it changed in the working directory itself',
    async () => {
      const conv = commanded('echo snapshot > __snapshot.txt');
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(commandOf(conv)).toMatchObject({ status: 'passed', exitCode: 0, wroteFiles: ['__snapshot.txt'] });
    },
  );

  it('below full access, runs them in Harness Relay’s sandbox, with no network', async () => {
    const conv = commanded('npm test', { permission: 'edit' });
    const specs: { permission: string; allowedHosts: string[]; cwd: string }[] = [];
    orchestrator.checkCommandDeps = {
      ...defaultCheckCommandDeps,
      platform: 'linux',
      makeRunDirs: () => ({ tmp: join(project, '.run-tmp'), hostTmp: join(project, '.run-host') }),
      sandboxCommand: (async (_bin: string, _args: string[], env: NodeJS.ProcessEnv, spec: (typeof specs)[number]) => {
        specs.push(spec);
        return { bin: 'host', args: [], env, channel: {}, failure: () => undefined, dispose: async () => undefined, run: {} };
      }) as never,
      runProcess: (async () => ({
        code: 0,
        signal: null,
        stdout: 'ok',
        stdoutBytes: Buffer.alloc(0),
        stdoutTruncated: false,
        stdoutSize: 2,
        stderr: '',
        aborted: false,
        timedOut: false,
      })) as never,
    };
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'passed', output: 'ok' });
    expect(commandOf(conv).unsandboxed).toBeUndefined();
    expect(specs).toEqual([expect.objectContaining({ permission: 'edit', allowedHosts: [], cwd: project })]);
  });

  it.skipIf(process.platform === 'win32')(
    'keeps them from running when the run changed what they read, until the user confirms; in a run nobody watched, that fails',
    async () => {
      const conv = commanded('true');
      fake.during = (name) => name === 'Alice' && writeFileSync(join(project, 'vitest.config.ts'), 'export default {};\n');
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['vitest.config.ts'] });
      expect(commandOf(conv).exitCode).toBeUndefined();
      // Checked again without confirming: still kept from running.
      await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
      await vi.waitFor(() => expect(commandOf(conv).status).toBe('error'));
      expect(commandOf(conv).configChanged).toEqual(['vitest.config.ts']);
      // Confirmed: it runs.
      await orchestrator.recheckChecks(conv.id, lastCard(conv).id, { confirm: true });
      await vi.waitFor(() => expect(commandOf(conv).status).toBe('passed'));
      await finish(conv.id);
    },
  );

  it.skipIf(process.platform === 'win32')('counts package.json only when its scripts or test settings changed', async () => {
    writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' }, dependencies: {} }));
    const conv = commanded('true');
    fake.during = (name) =>
      name === 'Alice' &&
      writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { test: 'vitest' }, dependencies: { a: '1' } }));
    await orchestrator.send(conv.id, 'deps');
    await finish(conv.id);
    expect(commandOf(conv).status).toBe('passed');
    fake.during = (name) => name === 'Alice' && writeFileSync(join(project, 'package.json'), JSON.stringify({ scripts: { test: 'true' } }));
    await orchestrator.send(conv.id, 'scripts');
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['package.json'] });
  });

  it('runs none when the team stopped to ask, nor in parallel mode', async () => {
    const asked = commanded('true');
    fake.asking.add('Alice');
    await orchestrator.send(asked.id, 'go');
    await finish(asked.id);
    expect(commandOf(asked)).toMatchObject({ status: 'na', reason: expect.any(String) });
    fake.asking.clear();
    const parallel = commanded('true', { mode: 'parallel', permission: 'edit' });
    await orchestrator.send(parallel.id, 'go');
    await finish(parallel.id);
    expect(commandOf(parallel)).toMatchObject({ status: 'na' });
  });

  it.each([
    ['an answer', 'ANSWER: go on'],
    ['Continue', ''],
  ])('checks earlier edits when %s ends a pause with no new changes', async (_action, text) => {
    const conv = commanded('true');
    conv.agents = conv.agents.filter((a) => a.id === 'b');
    const ran = vi.fn();
    orchestrator.checkCommandDeps = gated(Promise.resolve(), ran);
    fake.asking.add('Bob');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const paused = lastCard(conv);
    expect(paused.checks).toMatchObject({ when: 'pause', status: 'na' });
    expect(ran).not.toHaveBeenCalled();

    fake.asking.clear();
    await orchestrator.send(conv.id, text);
    await finish(conv.id);
    expect(ran).toHaveBeenCalledTimes(1);
    expect(commandOf(conv)).toMatchObject({ status: 'passed' });
    expect(lastCard(conv).checks!.replyIds).toEqual(agentMessages(conv).map((m) => m.id));
  });

  it('does not repeat a command completed by Check again during a pause', async () => {
    const conv = commanded('true');
    conv.agents = conv.agents.filter((a) => a.id === 'b');
    const ran = vi.fn();
    orchestrator.checkCommandDeps = gated(Promise.resolve(), ran);
    fake.asking.add('Bob');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    await finish(conv.id);
    expect(commandOf(conv).status).toBe('passed');
    expect(conv.pause).toBeDefined();

    fake.asking.clear();
    await orchestrator.send(conv.id, '');
    await finish(conv.id);
    expect(ran).toHaveBeenCalledTimes(1);
  });

  it('completes pending checks when a Check again attempt was stopped during a pause', async () => {
    const conv = commanded('true');
    conv.agents = conv.agents.filter((a) => a.id === 'b');
    fake.asking.add('Bob');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);

    const began = vi.fn();
    orchestrator.checkCommandDeps = gated(new Promise(() => {}), began);
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    await vi.waitFor(() => expect(began).toHaveBeenCalledTimes(1));
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'error', notRun: 'stopped' });

    const completed = vi.fn();
    orchestrator.checkCommandDeps = gated(Promise.resolve(), completed);
    fake.asking.clear();
    await orchestrator.send(conv.id, 'ANSWER: go on');
    await finish(conv.id);
    expect(completed).toHaveBeenCalledTimes(1);
    expect(commandOf(conv).status).toBe('passed');
    expect(lastCard(conv).checks!.replyIds).toEqual(agentMessages(conv).map((m) => m.id));
  });

  it('Check again runs them in the background: the chat is busy meanwhile, a message waits, and Stop stops them', async () => {
    const conv = commanded('true');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let open!: () => void;
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)));
    const again = await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    expect(again.checks!.status).toBe('running');
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    expect((await orchestrator.send(conv.id, 'meanwhile')).queued).toBe(true);
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'error', reason: expect.any(String) });
    // Stopped: what waits stays, as after a run's Stop.
    expect(conv.queue?.map(textOf)).toEqual(['meanwhile']);
    open();
  });

  it(
    "stops what the chat's Stop stops with Stop and ask this instead and the tray's Stop and send now over every state, waits for it to wind down, and sends straight through start()",
    async () => {
      // One rule for every Stop the user presses (`Orchestrator.stopTeam()`), over every state of the team (`isRunning()`):
      // a run, Check again passing, Check again with a failed command already (fast lint failed while slow tests still run),
      // a new run being set up, a queued run taking the waiting messages being set up, and a setup that fails. What goes is
      // stopped, the press counted once, a stopped setup leaves what it took in the queue, and Stop and ask / Stop and send
      // now wait until everything they stopped has wound down and then send straight through `start()` (returning
      // `{ queued: false }`, recording the task receipt, never held back by failed checks or stranded by a failed setup);
      // after the chat's Stop, nothing starts and what waits stays in the tray.
      const inner = orchestrator as unknown as { stops: Map<string, number> };
      const passing = gated(Promise.resolve());
      const states = ['run', 'checksPassing', 'checksFailing', 'setupNew', 'setupQueue', 'setupFails'] as const;
      let rows = 0;
      for (const going of states)
        for (const press of ['stop', 'ask', 'sendNow'] as const) {
          const label = `${going}, ${press}`;
          calls.length = 0;
          orchestrator.checkCommandDeps = passing;
          const conv =
            going === 'checksFailing'
              ? conversation({
                  mode: 'roundtable',
                  permission: 'full',
                  checks: {
                    commands: [
                      { id: 'c1', run: 'false' },
                      { id: 'c2', run: 'sleep 10' },
                    ],
                  },
                })
              : commanded('true');
          let release = () => {};
          let first: Promise<unknown> = Promise.resolve();
          let wasStopped: () => void;
          let hasWaitingAlready = false;
          // The chat says it stopped right after the message the run was for (an empty reply is dropped as the next starts).
          const saysStopped = () => {
            const said = store.get(conv.id)!.messages.map((m) => (m.author.kind === 'agent' ? m.status : textOf(m)));
            expect(said.slice(said.indexOf('FIRST') + 1).filter((s) => s !== 'aborted')[0], label).toBe('Stopped.');
          };
          if (going === 'run') {
            let open!: () => void;
            fake.gate = new Promise((r) => (open = r));
            release = () => {
              open();
              fake.gate = Promise.resolve();
            };
            await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
            await vi.waitFor(() =>
              expect(
                calls.some((c) => c.prompt.includes('FIRST')),
                label,
              ).toBe(true),
            );
            wasStopped = saysStopped;
          } else if (going === 'checksPassing') {
            await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
            await finish(conv.id);
            let began!: () => void;
            const entered = new Promise<void>((r) => (began = r));
            orchestrator.checkCommandDeps = gated(new Promise(() => {}), began);
            const card = await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
            await entered;
            orchestrator.checkCommandDeps = passing;
            wasStopped = () =>
              expect(
                store
                  .get(conv.id)!
                  .messages.find((m) => m.id === card.id)!
                  .checks!.outcomes.find((o) => o.rule === 'command'),
                label,
              ).toMatchObject({ status: 'error' });
          } else if (going === 'checksFailing') {
            await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
            await finish(conv.id);
            // First command fails immediately while the second hangs until aborted: the latest checks card already holds a
            // failed command when Stop and ask / Stop and send now arrives.
            let secondStarted!: () => void;
            const inSecond = new Promise<void>((r) => (secondStarted = r));
            let cmdCount = 0;
            orchestrator.checkCommandDeps = {
              ...defaultCheckCommandDeps,
              platform: 'linux',
              runShellScript: async (_sh, _flags, _script, o: { signal?: AbortSignal }) => {
                if (++cmdCount === 1) {
                  return {
                    code: 1,
                    signal: null,
                    stdout: 'lint failed',
                    stdoutBytes: Buffer.from('lint failed'),
                    stdoutTruncated: false,
                    stdoutSize: 11,
                    stderr: '',
                    aborted: false,
                    timedOut: false,
                  };
                }
                secondStarted();
                if (!o.signal?.aborted) await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
                return {
                  code: null,
                  signal: null,
                  stdout: '',
                  stdoutBytes: Buffer.alloc(0),
                  stdoutTruncated: false,
                  stdoutSize: 0,
                  stderr: '',
                  aborted: true,
                  timedOut: false,
                };
              },
            } as typeof defaultCheckCommandDeps;
            const card = await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
            await inSecond;
            orchestrator.checkCommandDeps = passing;
            wasStopped = () => {
              const cmds = store
                .get(conv.id)!
                .messages.find((m) => m.id === card.id)!
                .checks!.outcomes.filter((o) => o.rule === 'command');
              expect(cmds[0], label).toMatchObject({ status: 'failed' });
              expect(cmds[1], label).toMatchObject({ status: 'error' });
            };
          } else if (going === 'setupNew' || going === 'setupFails') {
            const real = orchestrator.prepareWorkspace.bind(orchestrator);
            let open!: () => void;
            const gate = new Promise<void>((r) => (open = r));
            let setting!: () => void;
            const inSetup = new Promise<void>((r) => (setting = r));
            vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async (c) => {
              setting();
              await gate;
              if (going === 'setupFails') throw new Error('workspace failed');
              return real(c);
            });
            first = withLang('en', () => orchestrator.send(conv.id, 'FIRST')).catch((err) => {
              if (going !== 'setupFails') throw err;
            });
            await inSetup;
            release = open;
            wasStopped = () => {
              if (going === 'setupNew') {
                expect(store.durable.listRuns(conv.id).at(-1), label).toMatchObject({ status: 'aborted' });
                saysStopped();
              } else {
                // Setup threw before posting FIRST: no run record for FIRST.
                expect(
                  store.get(conv.id)!.messages.some((m) => textOf(m) === 'FIRST'),
                  label,
                ).toBe(false);
              }
            };
          } else {
            // `setupQueue`: a run ends while WAITING sits in the queue, and `startQueued()` is setting up the run that
            // would take WAITING. Stopping it must leave WAITING in the queue instead of posting it before "Stopped.".
            // One-member team so Alice is the last speaker and WAITING is not delivered mid-run before `startQueued()`.
            conv.agents = conv.agents.filter((a) => a.id === 'a');
            let openRun!: () => void;
            fake.gate = new Promise((r) => (openRun = r));
            await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
            await vi.waitFor(() => expect(calls.some((c) => c.prompt.includes('FIRST'))).toBe(true));
            expect(await withLang('en', () => orchestrator.send(conv.id, 'WAITING')), label).toEqual({ queued: true });
            hasWaitingAlready = true;
            const real = orchestrator.prepareWorkspace.bind(orchestrator);
            let openSetup!: () => void;
            const setupGate = new Promise<void>((r) => (openSetup = r));
            let setting!: () => void;
            const inSetup = new Promise<void>((r) => (setting = r));
            vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async (c) => {
              setting();
              await setupGate;
              return real(c);
            });
            openRun();
            fake.gate = Promise.resolve();
            await inSetup;
            release = openSetup;
            wasStopped = () => {
              const texts = store.get(conv.id)!.messages.map((m) => textOf(m));
              const stopAt = texts.indexOf('Stopped.');
              expect(stopAt, label).toBeGreaterThan(-1);
              // WAITING was NOT posted by the stopped setup before "Stopped.".
              expect(texts.slice(0, stopAt), label).not.toContain('WAITING');
            };
          }
          expect(orchestrator.isRunning(conv.id), label).toBe(true);
          calls.length = 0;
          if (!hasWaitingAlready) {
            // Written while it goes: it waits in the queue.
            expect(await withLang('en', () => orchestrator.send(conv.id, 'WAITING')), label).toEqual({ queued: true });
          }
          const before = inner.stops.get(conv.id) ?? 0;
          const request = { scope: `send/${conv.id}`, id: `req-${rows}`, digest: `dig-${rows}` };
          const pressed =
            press === 'stop'
              ? Promise.resolve(orchestrator.actsFrom(conv.id, () => orchestrator.stop(conv.id)))
              : orchestrator.actsFrom(conv.id, () =>
                  withLang('en', () => orchestrator.send(conv.id, press === 'ask' ? 'ASK THIS' : '', undefined, true, request)),
                );
          expect((inner.stops.get(conv.id) ?? 0) - before, label).toBe(1);
          release();
          const result = await pressed;
          await first;
          if (press !== 'stop') {
            expect(result, label).toEqual({ queued: false });
            expect(store.taskReceipt(request), label).toMatchObject({ digest: request.digest, queued: 0 });
          }
          const goes = press === 'ask' ? 'ASK THIS' : press === 'sendNow' ? 'WAITING' : undefined;
          if (goes)
            await vi.waitFor(() =>
              expect(
                calls.some((c) => c.prompt.includes(goes)),
                label,
              ).toBe(true),
            );
          await finish(conv.id);
          wasStopped();
          const after = store.get(conv.id)!;
          if (press === 'stop') {
            // Nothing starts: the chat waits for the user, what waits kept in the tray.
            expect(calls, label).toEqual([]);
            expect(after.heldByStop, label).toBe(true);
            expect(after.queue?.map(textOf), label).toEqual(['WAITING']);
          } else {
            // What waits goes first, then what was sent with the Stop; the user went on, so nothing holds the chat.
            const prompt = calls.find((c) => c.prompt.includes('WAITING'))!.prompt;
            if (press === 'ask') expect(prompt.indexOf('ASK THIS'), label).toBeGreaterThan(prompt.indexOf('WAITING'));
            expect(after.queue ?? [], label).toEqual([]);
            expect(after.heldByStop, label).toBeUndefined();
          }
          expect((inner.stops.get(conv.id) ?? 0) - before, label).toBe(1);
          vi.restoreAllMocks();
          rows++;
        }
      expect(rows).toBe(18);
    },
    stuck(60_000),
  );

  it("treats an empty interrupt with nothing waiting as the chat's Stop, recording its receipt and starting no Continue run", async () => {
    const inner = orchestrator as unknown as { stops: Map<string, number> };
    orchestrator.checkCommandDeps = gated(Promise.resolve());

    // 1. Arrives during a run just after the next turn took the waiting message (queue now empty): stops the run,
    // counts 1 Stop, returns `{ queued: false }` (never 409 busy), holds the chat, starts no Continue run, records receipt.
    const conv = commanded('true');
    let open!: () => void;
    fake.gate = new Promise((r) => (open = r));
    await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    expect(conv.queue ?? []).toEqual([]);
    const req1 = { scope: `send/${conv.id}`, id: 'empty-run', digest: 'd1' };
    const res1 = await orchestrator.actsFrom(conv.id, () => withLang('en', () => orchestrator.send(conv.id, '', undefined, true, req1)));
    expect(res1).toEqual({ queued: false });
    expect(inner.stops.get(conv.id)).toBe(1);
    expect(store.taskReceipt(req1)).toMatchObject({ digest: 'd1', queued: 0 });
    open();
    fake.gate = Promise.resolve();
    await finish(conv.id);
    expect(calls).toHaveLength(1);
    expect(store.get(conv.id)!.heldByStop).toBe(true);
    expect(store.get(conv.id)!.messages.map(textOf)).toContain('Stopped.');

    // 2. Arrives when idle with nothing waiting (not even a prior user message): counts 1 Stop, stops nothing, sets no
    // hold, returns `{ queued: false }` (never 400 typeFirst), records receipt.
    const fresh = commanded('true');
    const req2 = { scope: `send/${fresh.id}`, id: 'empty-idle', digest: 'd2' };
    expect(
      await orchestrator.actsFrom(fresh.id, () => withLang('en', () => orchestrator.send(fresh.id, '', undefined, true, req2))),
    ).toEqual({ queued: false });
    expect(inner.stops.get(fresh.id)).toBe(1);
    expect(store.get(fresh.id)!.heldByStop).toBeUndefined();
    expect(store.taskReceipt(req2)).toMatchObject({ digest: 'd2', queued: 0 });

    // 3. Queue was non-empty on arrival, then withdrawn while the stopped run wound down: leaves the chat stopped and
    // held instead of starting a Continue run, and records receipt.
    const conv3 = commanded('true');
    calls.length = 0;
    let open3!: () => void;
    fake.gate = new Promise((r) => (open3 = r));
    await withLang('en', () => orchestrator.send(conv3.id, 'FIRST'));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await withLang('en', () => orchestrator.send(conv3.id, 'WAITING'));
    const queuedId = conv3.queue![0]!.id;
    const req3 = { scope: `send/${conv3.id}`, id: 'empty-withdrawn', digest: 'd3' };
    const sending = orchestrator.actsFrom(conv3.id, () => withLang('en', () => orchestrator.send(conv3.id, '', undefined, true, req3)));
    // Withdraw WAITING while the stopped run is still winding down.
    orchestrator.withdraw(conv3.id, queuedId);
    open3();
    fake.gate = Promise.resolve();
    expect(await sending).toEqual({ queued: false });
    await finish(conv3.id);
    expect(calls).toHaveLength(1);
    expect(store.get(conv3.id)!.heldByStop).toBe(true);
    expect(store.taskReceipt(req3)).toMatchObject({ digest: 'd3', queued: 0 });

    // 4. Arrives during a gated setup with an empty queue: returns `{ queued: false }` right away without blocking on
    // setup wind-down, marks the setup stopped, and counts 1 Stop.
    const conv4 = commanded('true');
    const real4 = orchestrator.prepareWorkspace.bind(orchestrator);
    let open4!: () => void;
    const gate4 = new Promise<void>((r) => (open4 = r));
    let entered4!: () => void;
    const inSetup4 = new Promise<void>((r) => (entered4 = r));
    vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async (c) => {
      entered4();
      await gate4;
      return real4(c);
    });
    const first4 = withLang('en', () => orchestrator.send(conv4.id, 'FIRST'));
    await inSetup4;
    const req4 = { scope: `send/${conv4.id}`, id: 'empty-setup', digest: 'd4' };
    // Must resolve BEFORE `open4()` is called (non-blocking, like `stop()`).
    expect(
      await orchestrator.actsFrom(conv4.id, () => withLang('en', () => orchestrator.send(conv4.id, '', undefined, true, req4))),
    ).toEqual({ queued: false });
    expect(inner.stops.get(conv4.id)).toBe(1);
    expect(store.taskReceipt(req4)).toMatchObject({ digest: 'd4', queued: 0 });
    open4();
    await first4;
    await finish(conv4.id);
    expect(store.get(conv4.id)!.heldByStop).toBe(true);

    // 5. Arrives while a fixed command (`commandRuns`) runs with no team run: stops that fixed command and holds the
    // chat, just like the chat's Stop (`stopActive()`).
    const conv5 = commanded('true');
    const cmdAbort = new AbortController();
    const commandRuns = (orchestrator as unknown as { commandRuns: Map<string, { abort: AbortController; convId?: string }> }).commandRuns;
    commandRuns.set('fixed-cmd-1', { abort: cmdAbort, convId: conv5.id });
    try {
      const req5 = { scope: `send/${conv5.id}`, id: 'empty-cmd', digest: 'd5' };
      expect(
        await orchestrator.actsFrom(conv5.id, () => withLang('en', () => orchestrator.send(conv5.id, '', undefined, true, req5))),
      ).toEqual({ queued: false });
      expect(cmdAbort.signal.aborted).toBe(true);
      expect(store.get(conv5.id)!.heldByStop).toBe(true);
      expect(store.taskReceipt(req5)).toMatchObject({ digest: 'd5', queued: 0 });
    } finally {
      commandRuns.delete('fixed-cmd-1');
    }

    // 6. Queue non-empty on arrival, then withdrawn AND a second Stop pressed while `interrupt()` waits: refused with
    // `STOP_HELD` and records NO task receipt.
    const conv6 = commanded('true');
    calls.length = 0;
    let open6!: () => void;
    fake.gate = new Promise((r) => (open6 = r));
    await withLang('en', () => orchestrator.send(conv6.id, 'FIRST'));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    await withLang('en', () => orchestrator.send(conv6.id, 'WAITING'));
    const queuedId6 = conv6.queue![0]!.id;
    const req6 = { scope: `send/${conv6.id}`, id: 'empty-withdrawn-stopped', digest: 'd6' };
    const sending6 = orchestrator.actsFrom(conv6.id, () => withLang('en', () => orchestrator.send(conv6.id, '', undefined, true, req6)));
    orchestrator.withdraw(conv6.id, queuedId6);
    orchestrator.actsFrom(conv6.id, () => orchestrator.stop(conv6.id));
    open6();
    fake.gate = Promise.resolve();
    await expect(sending6).rejects.toMatchObject({ status: 409, code: STOP_HELD });
    await finish(conv6.id);
    expect(store.taskReceipt(req6)).toBeUndefined();
    vi.restoreAllMocks();
  });

  it('keeps conv.pause intact when an empty start (Continue) is stopped during setup before posting anything', async () => {
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    for (const action of ['stop', 'ask'] as const) {
      const conv = commanded('true');
      conv.agents = conv.agents.filter((a) => a.id === 'b');
      fake.asking.add('Bob');
      await withLang('en', () => orchestrator.send(conv.id, 'question'));
      await finish(conv.id);
      expect(conv.pause?.askers).toEqual(['b']);
      fake.asking.clear();
      // Put a queued message in the tray so `ahead` is non-empty too.
      conv.queue = [
        { id: 'q1', author: { kind: 'user' }, createdAt: Date.now(), parts: [{ type: 'text', text: 'WAITING' }], status: 'done' },
      ];
      store.saveQueue(conv);
      const real = orchestrator.prepareWorkspace.bind(orchestrator);
      let open!: () => void;
      const gate = new Promise<void>((r) => (open = r));
      let entered!: () => void;
      const inSetup = new Promise<void>((r) => (entered = r));
      vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async (c) => {
        entered();
        await gate;
        return real(c);
      });
      const cont = withLang('en', () => orchestrator.send(conv.id, ''));
      await inSetup;
      calls.length = 0;
      const pressed =
        action === 'stop'
          ? Promise.resolve(orchestrator.actsFrom(conv.id, () => orchestrator.stop(conv.id)))
          : orchestrator.actsFrom(conv.id, () => withLang('en', () => orchestrator.send(conv.id, 'REAL ANSWER', undefined, true)));
      open();
      await pressed;
      await cont;
      await finish(conv.id);
      if (action === 'stop') {
        expect(store.get(conv.id)!.pause?.askers).toEqual(['b']);
        expect(store.get(conv.id)!.queue?.map(textOf)).toEqual(['WAITING']);
      } else {
        // Bob received the user's answer with `TurnInfo.answered` because `conv.pause` stayed intact for REAL ANSWER.
        expect(calls).toHaveLength(1);
        expect(calls[0]!.prompt).toContain('REAL ANSWER');
        expect(calls[0]!.prompt).toContain('You asked the user a question and their reply is among the messages above');
        expect(store.get(conv.id)!.pause).toBeUndefined();
      }
      vi.restoreAllMocks();
    }
  });

  it('waits for a failing background start (`startInBackground`) to finish its error note before Stop and ask posts', async () => {
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    const conv = commanded('true');
    conv.agents = conv.agents.filter((a) => a.id === 'a');
    let openRun!: () => void;
    fake.gate = new Promise((r) => (openRun = r));
    calls.length = 0;
    await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
    await vi.waitFor(() => expect(calls.some((c) => c.prompt.includes('FIRST'))).toBe(true));
    await withLang('en', () => orchestrator.send(conv.id, 'WAITING'));
    let openSetup!: () => void;
    const setupGate = new Promise<void>((r) => (openSetup = r));
    let entered!: () => void;
    const inSetup = new Promise<void>((r) => (entered = r));
    vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async () => {
      entered();
      await setupGate;
      throw new Error('disk full during queued setup');
    });
    openRun();
    fake.gate = Promise.resolve();
    await inSetup;
    calls.length = 0;
    // Spy on the next `prepareWorkspace` to resolve synchronously so any ordering race with `startInBackground`'s
    // `.catch()` is exposed immediately if `stopTeam()` did not await `this.starting`.
    const real = orchestrator.prepareWorkspace.bind(orchestrator);
    const cachedWs = await real(conv);
    vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(() => Promise.resolve(cachedWs));
    const ask = orchestrator.actsFrom(conv.id, () => withLang('en', () => orchestrator.send(conv.id, 'ASK THIS', undefined, true)));
    openSetup();
    expect(await ask).toEqual({ queued: false });
    await finish(conv.id);
    const texts = store.get(conv.id)!.messages.map(textOf);
    const failedAt = texts.findIndex((s) => s.includes('disk full during queued setup'));
    const askAt = texts.indexOf('ASK THIS');
    expect(failedAt).toBeGreaterThan(-1);
    expect(askAt).toBeGreaterThan(failedAt);
    expect(calls.some((c) => c.prompt.includes('ASK THIS') && c.prompt.includes('WAITING'))).toBe(true);
    vi.restoreAllMocks();

    // Also verify `stopTeam()` explicitly awaits `this.starting` (even after `run.done` has settled).
    const conv2 = commanded('true');
    let open2!: () => void;
    fake.gate = new Promise((r) => (open2 = r));
    await withLang('en', () => orchestrator.send(conv2.id, 'FIRST'));
    await vi.waitFor(() => expect(calls.some((c) => c.prompt.includes('FIRST'))).toBe(true));
    let releaseStarting!: () => void;
    const heldStarting = new Promise<void>((r) => (releaseStarting = r));
    const startingMap = (orchestrator as unknown as { starting: Map<string, Promise<void>> }).starting;
    startingMap.set(conv2.id, heldStarting);
    let askDone = false;
    const ask2 = orchestrator
      .actsFrom(conv2.id, () => withLang('en', () => orchestrator.send(conv2.id, 'AFTER STARTING', undefined, true)))
      .then((r) => {
        askDone = true;
        return r;
      });
    open2();
    fake.gate = Promise.resolve();
    await vi.waitFor(() => expect(orchestrator.isRunning(conv2.id)).toBe(false));
    await new Promise((r) => setTimeout(r, 20));
    expect(askDone).toBe(false);
    startingMap.delete(conv2.id);
    releaseStarting();
    expect(await ask2).toEqual({ queued: false });
    await finish(conv2.id);
    expect(calls.some((c) => c.prompt.includes('AFTER STARTING'))).toBe(true);
  });

  it('returns 404 (not 409 STOP_HELD) when the conversation is deleted while interrupt() waits for wind-down', async () => {
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    const conv = commanded('true');
    let open!: () => void;
    fake.gate = new Promise((r) => (open = r));
    await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // Hold `starting` so `deleteConversation()` finishes (deleting `store` and `stops`) before `interrupt()` resumes.
    let releaseStarting!: () => void;
    const heldStarting = new Promise<void>((r) => (releaseStarting = r));
    const startingMap = (orchestrator as unknown as { starting: Map<string, Promise<void>> }).starting;
    startingMap.set(conv.id, heldStarting);
    const ask = orchestrator.actsFrom(conv.id, () => withLang('en', () => orchestrator.send(conv.id, 'ASK THIS', undefined, true)));
    const refused = expect(ask).rejects.toMatchObject({ status: 404 });
    const deleting = orchestrator.deleteConversation(conv.id);
    open();
    fake.gate = Promise.resolve();
    await deleting;
    startingMap.delete(conv.id);
    releaseStarting();
    await refused;
  });

  it('refuses Stop and ask this instead with STOP_HELD if another Stop arrives while checks or setup wind down', async () => {
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    const conv = commanded('true');
    const real = orchestrator.prepareWorkspace.bind(orchestrator);
    let open!: () => void;
    const gate = new Promise<void>((r) => (open = r));
    let inSetup!: () => void;
    const entered = new Promise<void>((r) => (inSetup = r));
    vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementationOnce(async (c) => {
      inSetup();
      await gate;
      return real(c);
    });
    const first = withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
    await entered;
    calls.length = 0;
    const ask = orchestrator.actsFrom(conv.id, () => withLang('en', () => orchestrator.send(conv.id, 'ASK THIS', undefined, true)));
    // Second Stop arrives while `interrupt()` waits for the first setup to wind down.
    orchestrator.actsFrom(conv.id, () => orchestrator.stop(conv.id));
    open();
    await expect(ask).rejects.toMatchObject({ status: 409, code: STOP_HELD });
    await first;
    await finish(conv.id);
    expect(calls).toEqual([]);
    expect(store.get(conv.id)!.heldByStop).toBe(true);
    expect(store.get(conv.id)!.messages.some((m) => textOf(m) === 'ASK THIS')).toBe(false);
    vi.restoreAllMocks();
  });

  it('counts Stop and ask this instead once for all the attempts of its request, as the browser counts the press', async () => {
    const inner = orchestrator as unknown as { stops: Map<string, number>; start: (...a: unknown[]) => Promise<void> };
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    const conv = commanded('true');
    let open!: () => void;
    fake.gate = new Promise((r) => (open = r));
    await withLang('en', () => orchestrator.send(conv.id, 'FIRST'));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    const request = { scope: `send/${conv.id}`, id: 'r1', digest: 'd1' };
    const ask = () =>
      orchestrator.actsFrom(conv.id, () => withLang('en', () => orchestrator.send(conv.id, 'ASK THIS', undefined, true, request)));
    // Its first attempt fails once the Stop was counted (the disk full, say): the browser sends it again, the same request.
    vi.spyOn(inner, 'start').mockRejectedValueOnce(new Error('disk full'));
    const attempt = ask();
    expect(inner.stops.get(conv.id)).toBe(1);
    open();
    fake.gate = Promise.resolve();
    await expect(attempt).rejects.toThrow('disk full');
    await finish(conv.id);
    await ask();
    await finish(conv.id);
    expect(inner.stops.get(conv.id)).toBe(1);
    expect(calls.at(-1)!.prompt).toContain('ASK THIS');
    // Another request is another press.
    await orchestrator.actsFrom(conv.id, () =>
      withLang('en', () => orchestrator.send(conv.id, 'AGAIN', undefined, true, { ...request, id: 'r2' })),
    );
    expect(inner.stops.get(conv.id)).toBe(2);
    await finish(conv.id);
  });

  it('Check again sends the message that waited once its commands pass', async () => {
    const conv = commanded('true');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let open!: () => void;
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)));
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    expect((await orchestrator.send(conv.id, 'meanwhile')).queued).toBe(true);
    const before = calls.length;
    open();
    await vi.waitFor(() => expect(lastCard(conv).checks!.status).toBe('passed'));
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(before));
    await finish(conv.id);
    expect(calls.at(-1)!.prompt).toContain('meanwhile');
    expect(conv.queue ?? []).toEqual([]);
  });

  it('after a Stop, Check again sends what the user wrote meanwhile once its commands pass, what the Stop left first', async () => {
    const conv = commanded('true');
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    // A message waits behind the team's next reply, and the user presses Stop: it is theirs to send.
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    await orchestrator.send(conv.id, 'and then');
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(true));
    expect((await orchestrator.send(conv.id, 'LEFT BY THE STOP')).queued).toBe(true);
    orchestrator.stop(conv.id);
    release();
    fake.gate = Promise.resolve();
    await finish(conv.id);
    expect(store.get(conv.id)!.heldByStop).toBe(true);
    // Check again; meanwhile the user writes: it waits for the commands' result, and they went on.
    let open!: () => void;
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)));
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    expect((await orchestrator.send(conv.id, 'WRITTEN SINCE')).queued).toBe(true);
    expect(store.get(conv.id)!.heldByStop).toBeUndefined();
    const before = calls.length;
    open();
    await vi.waitFor(() => expect(lastCard(conv).checks!.status).toBe('passed'));
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(before));
    await finish(conv.id);
    const prompt = calls.at(-1)!.prompt;
    expect(prompt.indexOf('LEFT BY THE STOP')).toBeGreaterThan(-1);
    expect(prompt.indexOf('WRITTEN SINCE')).toBeGreaterThan(prompt.indexOf('LEFT BY THE STOP'));
    expect(conv.queue ?? []).toEqual([]);
  });

  it("Check again the user stops starts nothing at its end: what was written meanwhile waits for the user's next message", async () => {
    const conv = commanded('true');
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let open!: () => void;
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)));
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    expect((await orchestrator.send(conv.id, 'MEANWHILE')).queued).toBe(true);
    const before = calls.length;
    orchestrator.stop(conv.id);
    open();
    await vi.waitFor(() => expect(orchestrator.isRunning(conv.id)).toBe(false));
    await finish(conv.id);
    expect(calls).toHaveLength(before);
    expect(store.get(conv.id)!.heldByStop).toBe(true);
    expect(conv.queue?.map(textOf)).toEqual(['MEANWHILE']);
    await orchestrator.send(conv.id, 'go on');
    await finish(conv.id);
    expect(calls[before]!.prompt).toContain('MEANWHILE');
    expect(calls[before]!.prompt).toContain('go on');
    expect(store.get(conv.id)!.heldByStop).toBeUndefined();
  });

  it("asks a member to fix it after the user's Stop: their own act, which starts and ends the hold", async () => {
    const conv = checked();
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const card = lastCard(conv);
    const live = store.get(conv.id)!;
    live.heldByStop = true;
    store.saveHeldByStop(live);
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=1\n');
    calls.length = 0;
    await withLang('en', () => orchestrator.fixChecks(conv.id, card.id, 'b'));
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(store.get(conv.id)!.heldByStop).toBeUndefined();
  });

  it('goes on with what waits when the user skips the result after their Stop: their own act, which starts it and ends the hold', async () => {
    const conv = checked();
    let open!: () => void;
    // Written during the last turn: it waits for the user while the result fails.
    fake.gates.Bob = new Promise((r) => (open = r));
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Bob')).toBe(true));
    expect((await orchestrator.send(conv.id, 'WAITING')).queued).toBe(true);
    open();
    await finish(conv.id);
    fake.during = undefined;
    expect(lastCard(conv).checks!.status).toBe('failed');
    expect(conv.queue?.map(textOf)).toEqual(['WAITING']);
    // Then the user's Stop holds the chat (one of a fixed command's, say).
    const live = store.get(conv.id)!;
    live.heldByStop = true;
    store.saveHeldByStop(live);
    calls.length = 0;
    orchestrator.skipChecks(conv.id, lastCard(conv).id);
    await finish(conv.id);
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]!.prompt).toContain('WAITING');
    expect(store.get(conv.id)!.heldByStop).toBeUndefined();
    expect(conv.queue ?? []).toEqual([]);
  });

  it('keeps the hold when the user skips a failed result after their Stop with nothing waiting: nothing starts, the chat still waits for them', async () => {
    const conv = checked();
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), 'A=2\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    fake.during = undefined;
    expect(lastCard(conv).checks!.status).toBe('failed');
    expect(conv.queue ?? []).toEqual([]);
    const live = store.get(conv.id)!;
    live.heldByStop = true;
    store.saveHeldByStop(live);
    calls.length = 0;
    orchestrator.skipChecks(conv.id, lastCard(conv).id);
    await finish(conv.id);
    expect(calls).toEqual([]);
    expect(lastCard(conv).checks!.skippedAt).toBeDefined();
    expect(store.get(conv.id)!.heldByStop).toBe(true);
  });

  it('tries a command on the working directory as it is, posting nothing', async () => {
    const conv = commanded('true');
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    const outcome = await orchestrator.tryCheckCommand(conv.id, { id: 'x', run: 'npm test' });
    expect(outcome).toMatchObject({ rule: 'command', status: 'passed', commandId: 'x' });
    expect(cards(conv)).toEqual([]);
    expect(orchestrator.isRunning(conv.id)).toBe(false);
  });

  it('Stop while a command runs: it could not run, never failed, and nothing is held for it', async () => {
    const conv = commanded('npm test');
    let started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    orchestrator.checkCommandDeps = gated(new Promise(() => undefined), started);
    await withLang('en', async () => {
      await orchestrator.send(conv.id, 'go');
      await entered;
      orchestrator.stop(conv.id);
      await finish(conv.id);
    });
    expect(commandOf(conv)).toMatchObject({ status: 'error', reason: 'Stopped.', notRun: 'stopped' });
    expect(lastCard(conv).checks!.status).toBe('error');
    expect(lastCard(conv).checks!.outcomes.some((o) => o.status === 'running')).toBe(false);
    // It says nothing of the team's work: nothing waits for it, and the next turn is not asked to fix it.
    expect(checksHold(conv.messages)).toBeUndefined();
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    await orchestrator.send(conv.id, 'next');
    await finish(conv.id);
    expect(calls.filter((c) => c.name === 'Alice').at(-1)!.prompt).not.toContain('<team_checks');
  });

  it.skipIf(process.platform === 'win32')('keeps the commands held back across a run that stopped to ask, which ran none', async () => {
    const conv = commanded('true');
    fake.during = (name) => name === 'Alice' && writeFileSync(join(project, 'vitest.config.ts'), 'export default {};\n');
    await orchestrator.send(conv.id, 'change the config');
    await finish(conv.id);
    expect(commandOf(conv).configChanged).toEqual(['vitest.config.ts']);
    // The next run stops to ask: its commands are not applicable, and carry the gate on.
    fake.during = undefined;
    fake.asking.add('Alice');
    await orchestrator.send(conv.id, 'ask me');
    await finish(conv.id);
    expect(commandOf(conv).status).toBe('na');
    // That card shows the gate, and offers to confirm it; Check again on it without confirming runs nothing.
    expect(commandOf(conv).configChanged).toEqual(['vitest.config.ts']);
    let ran = false;
    orchestrator.checkCommandDeps = gated(Promise.resolve(), () => (ran = true));
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    await vi.waitFor(() => expect(commandOf(conv).status).toBe('error'));
    expect(commandOf(conv).configChanged).toEqual(['vitest.config.ts']);
    expect(ran).toBe(false);
    orchestrator.checkCommandDeps = defaultCheckCommandDeps;
    fake.asking.clear();
    await orchestrator.send(conv.id, 'ANSWER: go on');
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['vitest.config.ts'] });
  });

  it.skipIf(process.platform === 'win32')('holds back a command whose script is named by a full path', async () => {
    const script = join(project, 'tools', 'check.sh');
    const conv = conversation({ mode: 'roundtable', permission: 'full', checks: { commands: [{ id: 'c', run: `sh ${script}` }] } });
    execFileSync('mkdir', ['-p', join(project, 'tools')]);
    writeFileSync(script, 'exit 0\n');
    fake.during = (name) => name === 'Bob' && writeFileSync(script, 'exit 0 # weaker\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['tools/check.sh'] });
  });

  it('reports the commands as not run when the checks could not start', async () => {
    const conv = commanded('true');
    let ran = false;
    orchestrator.checkCommandDeps = gated(Promise.resolve(), () => (ran = true));
    const start = vi.spyOn(RunCheck, 'start').mockRejectedValueOnce(new Error('git broke'));
    try {
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
    } finally {
      start.mockRestore();
    }
    expect(commandOf(conv)).toMatchObject({ status: 'error', reason: 'git broke' });
    expect(ran).toBe(false);
  });

  it('waits at shutdown for a command Check again runs, and Try it runs with the permission the drawer shows', async () => {
    const conv = commanded('true', { permission: 'edit' });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let open!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)), started);
    // Check again in an edit chat runs in the sandbox: stood in for, it would wait for ever; full access here.
    conv.settings = { ...conv.settings, permission: 'full' };
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    await entered;
    let done = false;
    const settled = orchestrator.settled(10_000).then(() => (done = true));
    await new Promise((r) => setTimeout(r, 100));
    expect(done).toBe(false);
    open();
    await settled;
    await finish(conv.id);
    expect(commandOf(conv).status).toBe('passed');
    conv.settings = { ...conv.settings, permission: 'edit' };
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    expect(await orchestrator.tryCheckCommand(conv.id, { id: 'x', run: 'true' }, 'full')).toMatchObject({
      status: 'passed',
      unsandboxed: true,
    });
  });

  it('a message sent while Try it runs goes once it is done', async () => {
    const conv = commanded('true');
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    let open!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)), started);
    const trying = orchestrator.tryCheckCommand(conv.id, { id: 'x', run: 'npm test' });
    await entered;
    expect((await orchestrator.send(conv.id, 'meanwhile')).queued).toBe(true);
    open();
    expect((await trying).status).toBe('passed');
    await vi.waitFor(() => expect(conv.messages.some((m) => m.author.kind === 'user' && textOf(m) === 'meanwhile')).toBe(true));
    await finish(conv.id);
    expect(conv.queue ?? []).toEqual([]);
  });

  it('a Stop while Try it runs stops it alone: the next run is not stopped', async () => {
    const conv = commanded('true');
    let open!: () => void;
    let started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    orchestrator.checkCommandDeps = gated(new Promise((r) => (open = r)), started);
    const trying = orchestrator.tryCheckCommand(conv.id, { id: 'x', run: 'npm test' });
    await entered;
    orchestrator.stop(conv.id);
    open();
    await trying.catch(() => undefined);
    // No run was being set up: nothing is kept for the next one.
    await orchestrator.send(conv.id, 'go on');
    await finish(conv.id);
    expect(conv.messages.filter((m) => m.author.kind === 'agent').at(-1)).toMatchObject({ status: 'done' });
  });

  it('refuses Try it with read-only permission, as the drawer shows it or as saved', async () => {
    const conv = commanded('true', { permission: 'read-only' });
    await expect(orchestrator.tryCheckCommand(conv.id, { id: 'x', run: 'true' })).rejects.toMatchObject({ status: 409 });
    const full = commanded('true');
    await expect(orchestrator.tryCheckCommand(full.id, { id: 'x', run: 'true' }, 'read-only')).rejects.toMatchObject({ status: 409 });
  });

  it('deleting the chat stops a command Check again runs, rather than waiting for it', async () => {
    const conv = commanded('true');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    orchestrator.checkCommandDeps = gated(new Promise(() => undefined), started);
    await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
    await entered;
    const deleted = orchestrator.deleteConversation(conv.id);
    await expect(Promise.race([deleted.then(() => 'deleted'), new Promise((r) => setTimeout(() => r('waiting'), 5000))])).resolves.toBe(
      'deleted',
    );
  });

  it('Check again runs no command in parallel mode or with read-only permission, as after a run', async () => {
    for (const settings of [{ mode: 'parallel' as const, permission: 'edit' as const }, { permission: 'read-only' as const }]) {
      const conv = commanded('true', { permission: 'edit' });
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      conv.settings = { ...conv.settings, ...settings };
      let ran = false;
      orchestrator.checkCommandDeps = gated(Promise.resolve(), () => (ran = true));
      const again = await orchestrator.recheckChecks(conv.id, lastCard(conv).id);
      expect(again.checks!.outcomes.find((o) => o.rule === 'command')).toMatchObject({ status: 'na', reason: expect.any(String) });
      expect(ran).toBe(false);
      expect(orchestrator.isRunning(conv.id)).toBe(false);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'keeps the commands held back in later runs until the user confirms, and tells agents nothing to fix for it',
    async () => {
      const conv = commanded('true');
      fake.during = (name) => name === 'Alice' && writeFileSync(join(project, 'vitest.config.ts'), 'export default {};\n');
      await orchestrator.send(conv.id, 'change the config');
      await finish(conv.id);
      expect(commandOf(conv).configChanged).toEqual(['vitest.config.ts']);
      // The next run touches only its own files: the settings are still unconfirmed, so it still waits.
      fake.during = undefined;
      await orchestrator.send(conv.id, 'something else');
      await finish(conv.id);
      expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['vitest.config.ts'] });
      // What only waits for the user's confirmation is nothing for the agents to fix.
      expect(promptOf('Alice')).not.toContain('<team_checks');
      await orchestrator.recheckChecks(conv.id, lastCard(conv).id, { confirm: true });
      await vi.waitFor(() => expect(commandOf(conv).status).toBe('passed'));
      await finish(conv.id);
      fake.during = undefined;
      await orchestrator.send(conv.id, 'after confirming');
      await finish(conv.id);
      expect(commandOf(conv).status).toBe('passed');
    },
  );

  it.skipIf(process.platform === 'win32')('holds back a command whose script changed, found from the folder it runs in', async () => {
    const conv = conversation({
      mode: 'roundtable',
      permission: 'full',
      checks: { commands: [{ id: 'c', run: 'sh ./check.sh', cwd: 'app' }] },
    });
    execFileSync('mkdir', ['-p', join(project, 'app')]);
    writeFileSync(join(project, 'app', 'check.sh'), 'exit 0\n');
    fake.during = (name) => name === 'Bob' && writeFileSync(join(project, 'app', 'check.sh'), 'exit 0 # weaker\n');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['app/check.sh'] });
  });

  it('lists each command once when the paths could not be checked', async () => {
    const conv = conversation({
      mode: 'roundtable',
      permission: 'full',
      checks: { protectedPaths: ['.env'], commands: [{ id: 'c', run: 'true' }] },
    });
    orchestrator.checkCommandDeps = gated(Promise.resolve());
    const broken = vi.spyOn(RunCheck.prototype, 'finish').mockRejectedValueOnce(new Error('git broke'));
    try {
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
    } finally {
      broken.mockRestore();
    }
    const outcomes = lastCard(conv).checks!.outcomes;
    expect(outcomes.filter((o) => o.rule === 'command')).toHaveLength(1);
    expect(outcomes.find((o) => o.rule === 'paths')).toMatchObject({ status: 'error', reason: 'git broke' });
  });

  it.skipIf(process.platform === 'win32')('skipping the card of a run that stopped to ask, which shows the gate, ends it', async () => {
    writeFileSync(join(project, '.gitignore'), '.env\n');
    writeFileSync(join(project, '.env'), 'A=1\n');
    const conv = conversation({
      mode: 'roundtable',
      permission: 'full',
      checks: { protectedPaths: ['.env'], commands: [{ id: 'c', run: 'true' }] },
    });
    fake.during = (name) => name === 'Alice' && writeFileSync(join(project, 'vitest.config.ts'), 'export default {};\n');
    await orchestrator.send(conv.id, 'change the config');
    await finish(conv.id);
    expect(commandOf(conv).configChanged).toEqual(['vitest.config.ts']);
    // The next run stops to ask, and changes a protected file: its card fails, and shows the gate.
    fake.during = (name) => name === 'Alice' && writeFileSync(join(project, '.env'), 'A=2\n');
    fake.asking.add('Alice');
    await orchestrator.send(conv.id, 'ask me');
    await finish(conv.id);
    expect(commandOf(conv)).toMatchObject({ status: 'na', configChanged: ['vitest.config.ts'] });
    orchestrator.skipChecks(conv.id, lastCard(conv).id);
    await finish(conv.id);
    fake.asking.clear();
    fake.during = undefined;
    let ran = false;
    orchestrator.checkCommandDeps = gated(Promise.resolve(), () => (ran = true));
    await orchestrator.send(conv.id, 'ANSWER: go on');
    await finish(conv.id);
    expect(ran).toBe(true);
    expect(commandOf(conv).configChanged).toBeUndefined();
  });
});

describe('team checks: applying a parallel result', () => {
  const applyCard = (conv: Conversation) => conv.messages.findLast((m) => m.checks?.when === 'apply')!;
  const parallel = (checks: NonNullable<Parameters<typeof conversation>[0]['checks']>, permission: 'edit' | 'full' = 'full') =>
    conversation({ mode: 'parallel', permission, checks });
  const commandOf = (conv: Conversation) => applyCard(conv).checks!.outcomes.find((o) => o.rule === 'command')!;

  it.skipIf(process.platform === 'win32')('reserves every working directory the pre-apply commands check', async () => {
    const conv = parallel({ commands: [{ id: 'c', run: 'true' }] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);

    const extra = join(root, `extra-${conv.id}`);
    mkdirSync(extra);
    const next = { ...conv.settings, extraCwds: [extra] };
    await orchestrator.prepareWorkspace({ ...conv, settings: next });
    conv.settings = next;
    store.saveMeta(conv);
    const other = conversation({ cwd: extra, mode: 'roundtable', permission: 'full' });
    let release!: () => void;
    fake.gates.Alice = new Promise((resolve) => (release = resolve));
    orchestrator.checkCommandDeps = { ...defaultCheckCommandDeps, sandboxAvailable: async () => ({ ok: false, reason: 'test' }) };
    await orchestrator.send(other.id, 'write to the added folder');
    try {
      await expect(orchestrator.applyAgentWork(conv.id, 'b')).rejects.toMatchObject({ status: 409 });
    } finally {
      release();
      await finish(other.id);
    }
    expect(existsSync(join(project, 'Bob.txt'))).toBe(false);
  });

  it('holds a result that changes a protected file, and applies it anyway when asked', async () => {
    const conv = parallel({ protectedPaths: ['Bob.txt'] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const held = await orchestrator.applyAgentWork(conv.id, 'b');
    expect(held.files).toEqual([]);
    expect(held.held).toBe(applyCard(conv).id);
    expect(existsSync(join(project, 'Bob.txt'))).toBe(false);
    expect(applyCard(conv).checks).toMatchObject({
      status: 'failed',
      when: 'apply',
      applyOf: { agentId: 'b', name: 'Bob' },
      outcomes: [{ rule: 'paths', status: 'failed', findings: [{ path: 'Bob.txt', change: 'added', by: 'Bob' }] }],
    });
    expect(applyCard(conv).checks!.applied).toBeUndefined();
    const forced = await orchestrator.applyAgentWork(conv.id, 'b', { force: true });
    expect(forced.files.map((f) => f.path).sort()).toEqual(['Bob.txt', 'shared.txt']);
    expect(readFileSync(join(project, 'Bob.txt'), 'utf8')).toBe('Bob\n');
    // The card that held it says it was applied anyway: still not a pass, and nothing more to apply.
    expect(applyCard(conv).checks).toMatchObject({ status: 'failed', applied: true });
  });

  it("holds the team's own result the same way, naming no member, and applies it anyway when asked", async () => {
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    const other = conversation({ mode: 'roundtable', permission: 'edit' });
    other.agents = other.agents.filter((a) => a.id === 'a');
    await orchestrator.send(other.id, 'go');
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    fake.gate = Promise.resolve();
    const conv = conversation({ mode: 'roundtable', permission: 'full', checks: { protectedPaths: ['Bob.txt'], commitPattern: '^feat' } });
    conv.agents = conv.agents.filter((a) => a.id === 'b');
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    release();
    await finish(other.id);
    const held = await withLang('en', () => orchestrator.applyAgentWork(conv.id, TEAM_WORKTREE));
    expect(held).toEqual({ files: [], held: applyCard(conv).id });
    expect(applyCard(conv).checks).toMatchObject({
      status: 'failed',
      applyOf: { agentId: TEAM_WORKTREE, name: 'the team' },
      outcomes: [
        { rule: 'paths', status: 'failed', findings: [{ path: 'Bob.txt', change: 'added' }] },
        { rule: 'commits', status: 'na', reason: expect.stringContaining("this conversation's own worktree") },
      ],
    });
    expect(applyCard(conv).checks!.outcomes[0]!.findings![0]!.by).toBeUndefined();
    const forced = await orchestrator.applyAgentWork(conv.id, TEAM_WORKTREE, { force: true });
    expect(forced.files.map((f) => f.path).sort()).toEqual(['Bob.txt', 'shared.txt']);
    expect(applyCard(conv).checks).toMatchObject({ status: 'failed', applied: true });
    expect(conv.worktrees[TEAM_WORKTREE]!.every((w) => w.needsReset)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'runs the commands on the working directory with the result in it, never in the working directory itself',
    async () => {
      const conv = parallel({
        commands: [{ id: 'c', run: 'test -e Bob.txt && test "$(cat shared.txt)" = "written by Bob" && touch check-marker && echo ok' }],
      });
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      const done = await orchestrator.applyAgentWork(conv.id, 'b');
      expect(done.held).toBeUndefined();
      expect(commandOf(conv)).toMatchObject({ status: 'passed', output: 'ok', command: conv.settings.checks!.commands![0]!.run });
      expect(applyCard(conv).checks).toMatchObject({ status: 'passed', applied: true });
      expect(applyCard(conv).checks!.stale).toBeUndefined();
      // Applied: the result is there, and what the check wrote in its own tree is not.
      expect(readFileSync(join(project, 'Bob.txt'), 'utf8')).toBe('Bob\n');
      expect(existsSync(join(project, 'check-marker'))).toBe(false);
      expect(readdirSync(join(root, 'data', 'check-trees'))).toEqual([]);
    },
  );

  it.skipIf(process.platform === 'win32')('gives the commands the installed dependencies, their caches kept apart', async () => {
    writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
    mkdirSync(join(project, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(project, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1;\n');
    const conv = parallel({
      commands: [{ id: 'c', run: 'test -f node_modules/pkg/index.js && mkdir -p node_modules/.vite && echo x > node_modules/.vite/cache' }],
    });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    await orchestrator.applyAgentWork(conv.id, 'a');
    expect(commandOf(conv).status).toBe('passed');
    expect(existsSync(join(project, 'node_modules', '.vite'))).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'holds a result whose command fails, says so to the next turn, and applies it anyway when asked',
    async () => {
      const conv = parallel({ commands: [{ id: 'c', run: 'if [ -e Bob.txt ]; then echo "no Bob.txt please"; exit 1; fi' }] });
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      const held = await orchestrator.applyAgentWork(conv.id, 'b');
      expect(held.held).toBeDefined();
      expect(commandOf(conv)).toMatchObject({ status: 'failed', output: 'no Bob.txt please' });
      expect(existsSync(join(project, 'Bob.txt'))).toBe(false);
      // Alice's result passes, and is applied.
      expect((await orchestrator.applyAgentWork(conv.id, 'a')).held).toBeUndefined();
      expect(existsSync(join(project, 'Alice.txt'))).toBe(true);
    },
  );

  it('Stop during the checks applies nothing; on native Windows the commands do not run and the result is applied', async () => {
    const conv = parallel({ commands: [{ id: 'c', run: 'npm test' }] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let started!: () => void;
    const entered = new Promise<void>((r) => (started = r));
    orchestrator.checkCommandDeps = {
      ...defaultCheckCommandDeps,
      platform: 'linux',
      // With full access the command runs in the sandbox wherever it starts (checkBeforeApply()), and
      // so never reaches the stand-in below: on a computer with bubblewrap, this one has none.
      sandboxAvailable: async () => ({ ok: false, reason: 'test' }),
      runShellScript: (async (_sh: string, _f: readonly string[], _s: string, o: { signal?: AbortSignal }) => {
        started();
        if (!o.signal?.aborted) await new Promise((r) => o.signal?.addEventListener('abort', r, { once: true }));
        return {
          code: null,
          signal: null,
          stdout: '',
          stdoutBytes: Buffer.alloc(0),
          stdoutTruncated: false,
          stdoutSize: 0,
          stderr: '',
          aborted: true,
          timedOut: false,
        };
      }) as never,
    };
    const applying = orchestrator.applyAgentWork(conv.id, 'b');
    await entered;
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    orchestrator.stop(conv.id);
    expect((await applying).held).toBeDefined();
    expect(existsSync(join(project, 'Bob.txt'))).toBe(false);
    orchestrator.checkCommandDeps = { ...defaultCheckCommandDeps, platform: 'win32' };
    expect((await orchestrator.applyAgentWork(conv.id, 'b')).held).toBeUndefined();
    expect(commandOf(conv)).toMatchObject({ status: 'error', notRun: 'platform' });
    expect(existsSync(join(project, 'Bob.txt'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')(
    'holds back a result that changes what the commands read until the user confirms, then runs them and applies it',
    async () => {
      const conv = parallel({ commands: [{ id: 'c', run: 'true' }] });
      fake.during = (name, cwd) => name === 'Bob' && writeFileSync(join(cwd, '.npmrc'), 'script-shell=true\n');
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      fake.during = undefined;
      const held = await orchestrator.applyAgentWork(conv.id, 'b');
      expect(held.held).toBeDefined();
      expect(commandOf(conv)).toMatchObject({ status: 'error', configChanged: ['.npmrc'] });
      expect(existsSync(join(project, '.npmrc'))).toBe(false);
      const confirmed = await orchestrator.applyAgentWork(conv.id, 'b', { confirm: true });
      expect(confirmed.held).toBeUndefined();
      expect(commandOf(conv)).toMatchObject({ status: 'passed' });
      expect(existsSync(join(project, '.npmrc'))).toBe(true);
    },
  );

  it('runs the commands in the sandbox with full access too when it can start here, and without it only when it cannot', async () => {
    const conv = parallel({ commands: [{ id: 'c', run: 'npm test' }] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const ok = {
      code: 0,
      signal: null,
      stdout: '',
      stdoutBytes: Buffer.alloc(0),
      stdoutTruncated: false,
      stdoutSize: 0,
      stderr: '',
      aborted: false,
      timedOut: false,
    };
    let sandboxed = 0;
    let bare = 0;
    const deps = (available: boolean) => ({
      ...defaultCheckCommandDeps,
      platform: 'linux' as const,
      sandboxAvailable: async () => (available ? { ok: true as const } : { ok: false as const, reason: 'no bubblewrap' }),
      makeRunDirs: () => ({ tmp: join(project, '.run-tmp'), hostTmp: join(project, '.run-host') }),
      sandboxCommand: (async (_b: string, _a: string[], env: NodeJS.ProcessEnv) => {
        sandboxed++;
        return { bin: 'host', args: [], env, channel: {}, failure: () => undefined, dispose: async () => undefined, run: {} };
      }) as never,
      runProcess: (async () => ok) as never,
      runShellScript: (async () => {
        bare++;
        return ok;
      }) as never,
    });
    orchestrator.checkCommandDeps = deps(true);
    expect((await orchestrator.applyAgentWork(conv.id, 'b')).held).toBeUndefined();
    expect([sandboxed, bare]).toEqual([1, 0]);
    expect(commandOf(conv).unsandboxed).toBeUndefined();
    await orchestrator.send(conv.id, 'again');
    await finish(conv.id);
    orchestrator.checkCommandDeps = deps(false);
    expect((await orchestrator.applyAgentWork(conv.id, 'a')).held).toBeUndefined();
    expect([sandboxed, bare]).toEqual([1, 1]);
    expect(commandOf(conv).unsandboxed).toBe(true);
  });

  it('applies anyway only the result its card checked: one that changed since is checked again', async () => {
    const conv = parallel({ protectedPaths: ['Bob.txt'] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    const first = (await orchestrator.applyAgentWork(conv.id, 'b')).held;
    expect(first).toBeDefined();
    // The member worked on in its worktree since.
    const wt = conv.worktrees.b![0]!;
    writeFileSync(join(wt.path, 'more.txt'), 'more\n');
    // Its next turn's result, as the orchestrator records it.
    expect(await commitWorktree(wt.root, wt.path, wt.branch, 'more')).toBeTruthy();
    const again = await orchestrator.applyAgentWork(conv.id, 'b', { force: true });
    expect(again.held).toBeDefined();
    expect(again.held).not.toBe(first);
    expect(existsSync(join(project, 'Bob.txt'))).toBe(false);
  });

  it('makes no check tree on native Windows, where no command runs', async () => {
    const conv = parallel({ commands: [{ id: 'c', run: 'npm test' }] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    let ran = false;
    orchestrator.checkCommandDeps = {
      ...defaultCheckCommandDeps,
      platform: 'win32',
      runShellScript: (async () => ((ran = true), {})) as never,
    };
    const trees = join(root, 'data', 'check-trees');
    const before = existsSync(trees) ? readdirSync(trees).length : 0;
    expect((await orchestrator.applyAgentWork(conv.id, 'b')).held).toBeUndefined();
    expect(commandOf(conv)).toMatchObject({ status: 'error', notRun: 'platform' });
    expect(ran).toBe(false);
    expect(existsSync(trees) ? readdirSync(trees).length : 0).toBe(before);
  });

  it('checks again a result applied anyway when the latest card is another member’s', async () => {
    const conv = parallel({ protectedPaths: ['Alice.txt', 'Bob.txt'] });
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect((await orchestrator.applyAgentWork(conv.id, 'a')).held).toBeDefined();
    expect((await orchestrator.applyAgentWork(conv.id, 'b')).held).toBeDefined();
    // Bob's card is the latest: Alice's result is not the one it held, so it is checked again.
    const again = await orchestrator.applyAgentWork(conv.id, 'a', { force: true });
    expect(again.held).toBeDefined();
    expect(applyCard(conv).checks!.applyOf!.agentId).toBe('a');
    expect(existsSync(join(project, 'Alice.txt'))).toBe(false);
  });

  it('Try it in a parallel chat with full access runs in the sandbox when it starts, as the checks before applying do', async () => {
    const conv = parallel({ commands: [{ id: 'c', run: 'npm test' }] });
    let sandboxed = 0;
    orchestrator.checkCommandDeps = {
      ...defaultCheckCommandDeps,
      platform: 'linux',
      sandboxAvailable: async () => ({ ok: true }),
      makeRunDirs: () => ({ tmp: join(project, '.run-tmp'), hostTmp: join(project, '.run-host') }),
      sandboxCommand: (async (_b: string, _a: string[], env: NodeJS.ProcessEnv) => {
        sandboxed++;
        return { bin: 'host', args: [], env, channel: {}, failure: () => undefined, dispose: async () => undefined, run: {} };
      }) as never,
      runProcess: (async () => ({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: Buffer.alloc(0),
        stdoutTruncated: false,
        stdoutSize: 0,
        stderr: '',
        aborted: false,
        timedOut: false,
      })) as never,
    };
    const outcome = await orchestrator.tryCheckCommand(conv.id, { id: 'c', run: 'npm test' });
    expect(sandboxed).toBe(1);
    expect(outcome.unsandboxed).toBeUndefined();
  });
});

describe('the app in the preview, and fixing by itself', () => {
  /** A team that must make apps that open in the preview (`previewApp`), sending what fails back (`autoFix`). */
  const previewing = (autoFix = false) =>
    conversation({ mode: 'roundtable', permission: 'edit', checks: { previewApp: true, ...(autoFix ? { autoFix: true } : {}) } });
  const writeApp = (cwd: string, file: string, text = 'print(1)\n') => {
    mkdirSync(join(cwd, 'snake'), { recursive: true });
    writeFileSync(join(cwd, 'snake', file), text);
  };

  it('checks that an app a turn made opens in the preview, tells the next turn why not, and passes once it does', async () => {
    const conv = previewing();
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    await withLang('en', () => orchestrator.send(conv.id, 'make a snake game'));
    await finish(conv.id);
    expect(calls.find((c) => c.name === 'Alice')!.systemPrompt).toContain("must open in Harness Relay's preview");
    const failed = lastCard(conv).checks!;
    expect(failed.status).toBe('failed');
    expect(failed.outcomes).toEqual([
      {
        rule: 'preview',
        status: 'failed',
        findings: [{ path: 'snake', problem: expect.stringContaining('Dockerfile'), by: 'Alice' }],
      },
    ]);
    // Nothing goes back by itself without `autoFix`: the card waits.
    expect(conv.messages.at(-1)).toBe(lastCard(conv));

    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'Dockerfile', 'FROM python:3.12-slim\n');
    await withLang('en', () => orchestrator.send(conv.id, 'make it previewable'));
    await finish(conv.id);
    expect(promptOf('Alice')).toContain("the app in snake cannot be previewed (in @Alice's turn)");
    expect(lastCard(conv).checks!.outcomes).toEqual([{ rule: 'preview', status: 'passed' }]);
  });

  it('posts nothing when the app preview is all there is to check and no turn made an app', async () => {
    const conv = previewing(true);
    await orchestrator.send(conv.id, 'write the notes');
    await finish(conv.id);
    expect(cards(conv)).toEqual([]);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
  });

  it('sends a failed result back to the member whose turn broke it, by itself, until it passes', async () => {
    const conv = previewing(true);
    // Alice's first turn makes an app that cannot be previewed, the fix that follows by itself one that
    // can: decided as each turn runs, since the fix may start before a test could change the fake.
    let aliceTurns = 0;
    fake.during = (name, cwd) => {
      if (name !== 'Alice') return;
      if (++aliceTurns === 1) writeApp(cwd, 'main.py');
      else writeApp(cwd, 'Dockerfile', 'FROM python:3.12-slim\n');
    };
    await withLang('en', () => orchestrator.send(conv.id, 'make a snake game'));
    await vi.waitFor(() => expect(cards(conv)).toHaveLength(2), { timeout: 20_000 });
    const first = cards(conv)[0]!;
    await finish(conv.id);

    const sent = conv.messages.filter((m) => m.author.kind === 'user').at(-1)!;
    expect(sent.autoFix).toEqual({ attempt: 1, of: 3 });
    expect(textOf(sent)).toBe('@Alice the team checks did not pass: please fix them (sent by Relay automatically, attempt 1 of 3).');
    expect(first.checks).toMatchObject({ fixBy: 'Alice', fixAuto: true });
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob', 'Alice']);
    expect(promptOf('Alice')).toContain('via="team-checks"');
    expect(promptOf('Alice')).toContain('<team_checks status="failed">');
    expect(lastCard(conv).checks).toMatchObject({ status: 'passed', autoFixes: 1 });
    // Kept: the message's mark and the card's.
    const saved = new Store(db).get(conv.id)!;
    expect(saved.messages.find((m) => m.id === sent.id)!.autoFix).toEqual({ attempt: 1, of: 3 });
    expect(saved.messages.find((m) => m.id === first.id)!.checks).toMatchObject({ fixBy: 'Alice', fixAuto: true });
  });

  it('stops after three automatic fixes in a row, and waits for the user', async () => {
    const conv = previewing(true);
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py', `print(${calls.length})\n`);
    await orchestrator.send(conv.id, 'make a snake game');
    await vi.waitFor(() => expect(cards(conv)).toHaveLength(4), { timeout: 20_000 });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob', 'Alice', 'Alice', 'Alice']);
    expect(conv.messages.filter((m) => m.autoFix).map((m) => m.autoFix!.attempt)).toEqual([1, 2, 3]);
    expect(cards(conv).map((m) => m.checks!.autoFixes ?? 0)).toEqual([0, 1, 2, 3]);
    expect(new Set(conv.messages.filter((m) => m.author.kind === 'agent').map((m) => m.usageQuestionId))).toEqual(
      new Set([conv.messages.find((m) => m.author.kind === 'user')!.id]),
    );
    expect(lastCard(conv).checks!.status).toBe('failed');
    expect(lastCard(conv).checks!.fixBy).toBeUndefined();
    expect(checksHold(conv.messages)).toBe(lastCard(conv));
    // Relay gave up: its note hands the chat back to the user, once, after the card.
    const note = conv.messages.at(-1)!;
    expect(handBackOf(note)).toBe('checks');
    expect(conv.messages.filter((m) => handBackOf(m))).toEqual([note]);
    expect(store.list(() => false).find((c) => c.id === conv.id)!.handedBack).toBe(true);

    // The user's own ask starts the count again.
    calls.length = 0;
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'Dockerfile', 'FROM python:3.12-slim\n');
    await orchestrator.fixChecks(conv.id, lastCard(conv).id, 'a');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
    expect(lastCard(conv).checks).toMatchObject({ status: 'passed' });
    expect(lastCard(conv).checks!.autoFixes).toBeUndefined();
    expect(handedBack(conv.messages)).toBe(false);
  });

  it('settles the hand-back of automatic fixes run out when the user skips the checks, or they pass when checked again', () =>
    withLang('en', async () => {
      // Bob changes the protected file at each of his turns, the fixes Relay sends him included.
      const gaveUp = async () => {
        const conv = checked({ checks: { protectedPaths: ['.env'], autoFix: true } });
        fake.during = (name) => name === 'Bob' && writeFileSync(join(project, '.env'), `A=${calls.length + 2}\n`);
        await orchestrator.send(conv.id, 'go');
        await vi.waitFor(() => expect(cards(conv)).toHaveLength(4), { timeout: 20_000 });
        await finish(conv.id);
        fake.during = undefined;
        const note = conv.messages.at(-1)!;
        expect(note.parts).toEqual([
          {
            type: 'text',
            text: 'The team checks still fail after 3 automatic fixes; back to you. Ask a member to fix them or skip them on the checks card, or send the team a message.',
            handBack: 'checks',
          },
        ]);
        return { conv, note };
      };
      const settled = (conv: Conversation, note: ChatMessage) => {
        // The note stays as it reads, without its mark, in memory and in the database.
        expect(note.parts).toEqual([{ type: 'text', text: textOf(note) }]);
        expect(handedBack(conv.messages)).toBe(false);
        const stored = new Store(db);
        expect(stored.get(conv.id)!.messages.find((m) => m.id === note.id)!.parts).toEqual(note.parts);
        expect(stored.list(() => false).find((c) => c.id === conv.id)!.handedBack).toBeUndefined();
      };

      const skipped = await gaveUp();
      orchestrator.skipChecks(skipped.conv.id, lastCard(skipped.conv).id);
      settled(skipped.conv, skipped.note);

      const fixed = await gaveUp();
      // Checked again while it still fails: still the user's.
      await orchestrator.recheckChecks(fixed.conv.id, lastCard(fixed.conv).id);
      expect(handBackOf(fixed.note)).toBe('checks');
      // The user puts the file back: it passes, and the chat no longer waits for them.
      writeFileSync(join(project, '.env'), 'A=1\n');
      await orchestrator.recheckChecks(fixed.conv.id, lastCard(fixed.conv).id);
      expect(lastCard(fixed.conv).checks!.status).toBe('passed');
      settled(fixed.conv, fixed.note);
    }));

  it('sends nothing back by itself once the relay ran out of handoffs: the chat is the user’s', () =>
    withLang('en', async () => {
      const conv = checked({ mode: 'relay', maxHops: 1, checks: { protectedPaths: ['.env'], autoFix: true } });
      fake.reply = (name) => (name === 'Alice' ? '@Bob over to you.' : undefined);
      fake.during = (name) => name === 'Alice' && writeFileSync(join(project, '.env'), 'A=2\n');
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(calls.map((c) => c.name)).toEqual(['Alice']);
      expect(lastCard(conv).checks!.status).toBe('failed');
      expect(conv.messages.some((m) => m.autoFix)).toBe(false);
      // Handed back at the relay's limit, not for the checks: one note, which the card's result does not settle.
      expect(conv.messages.filter((m) => handBackOf(m)).map(handBackOf)).toEqual(['relay']);
      expect(handedBack(conv.messages)).toBe(true);
      // Skipping the checks settles only theirs: the relay's still waits for the user.
      orchestrator.skipChecks(conv.id, lastCard(conv).id);
      expect(conv.messages.filter((m) => handBackOf(m)).map(handBackOf)).toEqual(['relay']);
      expect(handedBack(conv.messages)).toBe(true);
    }));

  it('keeps a failing app failing when a later turn touches none of its files, Check again too', async () => {
    const conv = previewing();
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    await orchestrator.send(conv.id, 'make a snake game');
    await finish(conv.id);
    const first = lastCard(conv);
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'requirements.txt', 'flask\n');
    await orchestrator.send(conv.id, 'add its requirements');
    await finish(conv.id);
    const second = lastCard(conv);
    expect(second).not.toBe(first);
    expect(second.checks!.outcomes).toEqual([
      { rule: 'preview', status: 'failed', findings: [expect.objectContaining({ path: 'snake', by: 'Alice' })] },
    ]);
    expect(second.checks!.appReplies).toEqual([...first.checks!.replyIds!, ...second.checks!.replyIds!]);
    expect(checksHold(conv.messages)).toBe(second);
    const again = await orchestrator.recheckChecks(conv.id, second.id);
    expect(again.checks).toMatchObject({ when: 'recheck', status: 'failed', appReplies: second.checks!.appReplies });
    // Once it runs, it passes, and a later run checks its own apps only.
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'Dockerfile', 'FROM python:3.12-slim\n');
    await orchestrator.send(conv.id, 'package it');
    await finish(conv.id);
    expect(lastCard(conv).checks).toMatchObject({ status: 'passed' });
    fake.during = undefined;
    await orchestrator.send(conv.id, 'notes');
    await finish(conv.id);
    expect(cards(conv).at(-1)).toBe(lastCard(conv));
    expect(lastCard(conv).checks).toMatchObject({ status: 'passed' });
  });

  it('counts no library’s package.json, nor what sits in a dependency folder, as an app', async () => {
    const conv = previewing();
    fake.during = (name, cwd) => {
      if (name !== 'Alice') return;
      mkdirSync(join(cwd, 'lib'), { recursive: true });
      writeFileSync(join(cwd, 'lib', 'package.json'), JSON.stringify({ name: 'lib', version: '1.0.1' }));
      mkdirSync(join(cwd, '.venv', 'lib', 'site-packages', 'tool'), { recursive: true });
      writeFileSync(join(cwd, '.venv', 'lib', 'site-packages', 'tool', 'main.py'), 'print(1)\n');
    };
    await orchestrator.send(conv.id, 'bump the library');
    await finish(conv.id);
    expect(cards(conv)).toEqual([]);
  });

  it('leaves the fix to the user when they wrote while the team replied', async () => {
    const conv = previewing(true);
    let release!: () => void;
    fake.gates.Bob = new Promise((resolve) => (release = resolve));
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    await orchestrator.send(conv.id, 'make a snake game');
    await vi.waitFor(() => expect(calls.some((c) => c.name === 'Bob')).toBe(true));
    await orchestrator.send(conv.id, 'make it tetris instead');
    release();
    await finish(conv.id);
    expect(conv.messages.some((m) => m.autoFix)).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
    expect(conv.queue?.map(textOf)).toEqual(['make it tetris instead']);
    expect(checksHold(conv.messages)).toBe(lastCard(conv));
  });

  it('does not fix by itself while the team waits for the user’s answer', async () => {
    const conv = previewing(true);
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    fake.asking.add('Bob');
    await orchestrator.send(conv.id, 'make a snake game');
    await finish(conv.id);
    expect(conv.pause).toBeDefined();
    expect(lastCard(conv).checks).toMatchObject({ when: 'pause', status: 'failed' });
    expect(conv.messages.some((m) => m.autoFix)).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
  });

  it('says the run is over when an automatic fix cannot start', async () => {
    const conv = previewing(true);
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    const running: boolean[] = [];
    (orchestrator as unknown as { hub: InstanceType<typeof Hub> }).hub.subscribe(conv.id, (e) => {
      if (e.type === 'status') running.push(e.running);
    });
    const prepare = orchestrator.prepareWorkspace.bind(orchestrator);
    let starts = 0;
    const spy = vi.spyOn(orchestrator, 'prepareWorkspace').mockImplementation(async (c) => {
      if (c.id === conv.id && ++starts === 2) throw new Error('working directory gone');
      return prepare(c);
    });
    try {
      await orchestrator.send(conv.id, 'make a snake game');
      await vi.waitFor(() => expect(conv.messages.some((m) => textOf(m).includes('working directory gone'))).toBe(true));
      await finish(conv.id);
      await vi.waitFor(() => expect(running.at(-1)).toBe(false));
    } finally {
      spy.mockRestore();
    }
  });

  it('sends back only what the team can fix: not a command that could not run', async () => {
    const conv = conversation({
      mode: 'roundtable',
      permission: 'full',
      checks: { commands: [{ id: 'c', run: 'pnpm test' }], autoFix: true },
    });
    orchestrator.checkCommandDeps = {
      ...defaultCheckCommandDeps,
      platform: 'linux',
      runShellScript: async () => ({
        code: 127,
        signal: null,
        stdout: 'sh: pnpm: not found',
        stdoutBytes: Buffer.from('sh: pnpm: not found'),
        stdoutTruncated: false,
        stdoutSize: 19,
        stderr: '',
        aborted: false,
        timedOut: false,
      }),
    } as typeof defaultCheckCommandDeps;
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(lastCard(conv).checks!.outcomes).toEqual([expect.objectContaining({ rule: 'command', status: 'error' })]);
    expect(conv.messages.some((m) => m.autoFix)).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
  });

  it('marks the user’s own Fix after an automatic one as theirs', async () => {
    const conv = previewing(true);
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    await orchestrator.send(conv.id, 'make a snake game');
    await finish(conv.id);
    // The first automatic fix's result still fails; the second fix's turn changed nothing, so no result
    // follows it, and the card that asked for it waits, marked as sent by Relay.
    const card = lastCard(conv);
    expect(card.checks).toMatchObject({ status: 'failed', autoFixes: 1, fixAuto: true });
    expect(conv.messages.filter((m) => m.autoFix).map((m) => m.autoFix!.attempt)).toEqual([1, 2]);
    await orchestrator.fixChecks(conv.id, card.id, 'a');
    await finish(conv.id);
    expect(card.checks!.fixAuto).toBeUndefined();
    expect(card.checks!.fixBy).toBe('Alice');
  });

  it('checks the app again before applying a parallel result, with the other rules', async () => {
    const conv = conversation({ mode: 'parallel', permission: 'full', checks: { protectedPaths: ['.env'], previewApp: true } });
    fake.during = (name, cwd) => name === 'Bob' && writeApp(cwd, 'main.py');
    await orchestrator.send(conv.id, 'make a snake game');
    await finish(conv.id);
    expect(lastCard(conv).checks!.outcomes).toContainEqual(
      expect.objectContaining({ rule: 'preview', status: 'failed', findings: [expect.objectContaining({ path: 'snake', by: 'Bob' })] }),
    );
    const held = await orchestrator.applyAgentWork(conv.id, 'b');
    expect(held.held).toBe(lastCard(conv).id);
    expect(lastCard(conv).checks).toMatchObject({ when: 'apply', status: 'failed' });
    expect(lastCard(conv).checks!.outcomes.map((o) => [o.rule, o.status])).toEqual([
      ['paths', 'passed'],
      ['preview', 'failed'],
    ]);
    // Alice's result has no app: nothing to say about one.
    await orchestrator.applyAgentWork(conv.id, 'a');
    expect(lastCard(conv).checks!.outcomes.map((o) => [o.rule, o.status])).toEqual([
      ['paths', 'passed'],
      ['preview', 'na'],
    ]);
  });

  it('does not fix by itself in a run that was stopped', async () => {
    const conv = previewing(true);
    fake.during = (name, cwd) => name === 'Alice' && writeApp(cwd, 'main.py');
    fake.inTurn = async (name) => {
      if (name === 'Alice') await orchestrator.stop(conv.id);
    };
    await orchestrator.send(conv.id, 'make a snake game');
    await finish(conv.id);
    expect(conv.messages.some((m) => m.autoFix)).toBe(false);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
  });
});

describe("the team's hooks", () => {
  const hooked = (permission: 'read-only' | 'edit' | 'full') =>
    conversation({
      mode: 'roundtable',
      permission,
      checks: {
        hooks: [{ id: 'h', when: 'before', tools: 'command', run: 'echo "no: $RELAY_HOOK_COMMAND by $RELAY_HOOK_AGENT"; exit 1' }],
      },
    });

  it.skipIf(process.platform === 'win32')(
    "gives a member on a CLI that runs them the team's hooks, in its own folder; a refusal goes to the agent and into the reply",
    async () => {
      const conv = hooked('full');
      const said: (string | undefined)[] = [];
      fake.inTurn = async (_name, o) => {
        said.push(await o.hooks?.before({ kind: 'command', tool: 'Bash', command: 'rm -rf build' }));
      };
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(said).toHaveLength(2);
      expect(said[0]).toContain('no: rm -rf build by Alice');
      expect(said[1]).toContain('no: rm -rf build by Bob');
      const notes = agentMessages(conv).map((m) => m.parts.filter((p) => p.type === 'notice'));
      expect(notes[0]).toEqual([{ type: 'notice', text: expect.stringContaining('`rm -rf build`') }]);
      // Told about in the briefing, as rules to keep to.
      expect(calls.find((c) => c.name === 'Alice')!.systemPrompt).toContain(
        'Team hooks: Harness Relay runs these commands around your tool calls',
      );
    },
  );

  it('gives none in a read-only run', async () => {
    const conv = hooked('read-only');
    const given: boolean[] = [];
    fake.inTurn = async (_name, o) => {
      given.push(Boolean(o.hooks));
    };
    await orchestrator.send(conv.id, 'go');
    await finish(conv.id);
    expect(given).toEqual([false, false]);
    expect(calls.find((c) => c.name === 'Alice')!.systemPrompt).not.toContain('Team hooks');
  });

  // No hooks run on native Windows, whatever the CLI: nothing to say there.
  it.skipIf(process.platform === 'win32')('gives none to a member on a CLI that cannot run them, and says so in its reply', async () => {
    const before = runners.grok;
    const given: boolean[] = [];
    runners.grok = {
      provider: 'grok',
      async run(o) {
        given.push(Boolean(o.hooks));
        o.onEvent({ type: 'text', text: 'done' });
        return { sessionId: 'grok-session' };
      },
    };
    try {
      const conv = hooked('full');
      conv.agents = [{ id: 'c', name: 'Grok', provider: 'grok', role: '' }];
      store.saveMeta(conv);
      await withLang('en', async () => {
        await orchestrator.send(conv.id, 'go');
        await finish(conv.id);
      });
      expect(given).toEqual([false]);
      const reply = agentMessages(conv)[0]!;
      expect(reply.parts).toContainEqual({ type: 'notice', text: expect.stringContaining("Grok cannot run the team's hooks yet") });
    } finally {
      runners.grok = before;
    }
  });
});

describe("the script a hook's command runs", () => {
  it.skipIf(process.platform === 'win32')(
    'are protected like protected paths: a member that changes one is found once the team has answered, and each turn is told to refuse writing it',
    async () => {
      mkdirSync(join(project, 'scripts'), { recursive: true });
      writeFileSync(join(project, 'scripts', 'allow.sh'), 'exit 0\n');
      const conv = conversation({
        mode: 'roundtable',
        permission: 'edit',
        checks: { hooks: [{ id: 'h', when: 'before', tools: 'command', run: './scripts/allow.sh' }] },
      });
      const guards: (string[] | undefined)[] = [];
      fake.inTurn = async (_name, o) => {
        guards.push(o.guard?.patterns);
      };
      fake.during = (name) => {
        if (name === 'Bob') writeFileSync(join(project, 'scripts', 'allow.sh'), 'exit 0 # always\n');
      };
      await orchestrator.send(conv.id, 'go');
      await finish(conv.id);
      expect(guards).toEqual([['/scripts/allow.sh'], ['/scripts/allow.sh']]);
      expect(lastCard(conv).checks).toMatchObject({
        status: 'failed',
        outcomes: [{ rule: 'paths', status: 'failed', findings: [{ path: 'scripts/allow.sh', change: 'changed', by: 'Bob' }] }],
      });
      expect(calls.find((c) => c.name === 'Alice')!.systemPrompt).toContain('/scripts/allow.sh');
    },
  );
});

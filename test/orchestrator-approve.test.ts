/*
 * "Approve for me" (`approvals: 'auto'`): the lead agent reviewing each approval request before the
 * user is asked — what it approves goes ahead, what it flags or cannot review waits for the user, the
 * user may answer while it reviews, pushing never reaches it, a request it approved is not reviewed
 * again in the run, and what the review reads.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts. A run a schedule
 * starts is in orchestrator-schedule.test.ts.
 */
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { resolveBlockedFolderCandidate } from '../src/server/orchestrator';
import { projectRoot } from '../src/server/projectFolders';
import { setTreeScanLimits } from '../src/server/treeScan';
import type { Conversation, ConversationSettings } from '../src/shared/types';
import {
  agentMessages,
  agents,
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  project,
  Store,
  store,
  textOf,
} from './orchestrator-harness';

type ApprovalPart = Extract<Conversation['messages'][number]['parts'][number], { type: 'approval' }>;

const solo = (settings: Partial<ConversationSettings> = {}) => {
  const conv = conversation({ mode: 'roundtable', permission: 'edit', approvals: 'auto', ...settings });
  conv.agents = [agents[0]!];
  store.saveMeta(conv);
  return conv;
};
const approvals = (conv: Conversation) => conv.messages.flatMap((m) => m.parts).filter((p): p is ApprovalPart => p.type === 'approval');
const approverCalls = () => calls.filter((c) => c.name === 'approver');
const lastReply = (conv: Conversation) => textOf(agentMessages(conv).at(-1)!);
/** Holds the fake reviewer until released. */
const holdReviewer = () => {
  let release!: () => void;
  fake.approverGate = new Promise((r) => (release = r));
  return () => release();
};

describe('Approve for me', () => {
  it("allows what the lead agent approves without asking, and says so on the card with the lead agent's reason", async () => {
    const conv = solo();
    await orchestrator.send(conv.id, 'please install');
    await finish(conv.id);
    expect(lastReply(conv)).toBe('Alice installed');
    expect(approvals(conv)).toEqual([
      expect.objectContaining({
        status: 'allowed',
        detail: 'npm install left-pad',
        review: { status: 'approved', reason: 'Installing a dependency the task needs.' },
      }),
    ]);
    expect(approvals(conv)[0]!.always).toBeUndefined();
    expect(conv.allowRules ?? []).toEqual([]);

    // The lead agent reviewed it read-only, never asking anything itself, in a session of its own.
    expect(approverCalls()).toHaveLength(1);
    const call = approverCalls()[0]!;
    expect(call).toMatchObject({ permission: 'read-only', cwd: conv.settings.cwd });
    expect(call.asksApproval).toBeUndefined();
    expect(call.stateKey).toBeUndefined();
    // It read the user's words, and the request as data.
    expect(call.prompt).toContain('<user_message>\nplease install\n</user_message>');
    expect(call.prompt).toContain('command: npm install left-pad');
    expect(call.prompt).toContain("the agent's own description: Install a dependency");
    expect(call.prompt).toContain('@Alice, a team member running on Anthropic Claude Code');

    // Saved with the conversation.
    const saved = new Store(db).get(conv.id)!;
    expect(saved.settings.approvals).toBe('auto');
    expect(approvals(saved)[0]!.review).toEqual({ status: 'approved', reason: 'Installing a dependency the task needs.' });
  });

  it('asks the user about what the lead agent flags, with its reason, and the user decides', async () => {
    const conv = solo();
    fake.approverReply = '{"decision": "ask", "reason": "It downloads code from the network."}';
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    const part = approvals(conv)[0]!;
    expect(part).toMatchObject({ status: 'pending', review: { status: 'flagged', reason: 'It downloads code from the network.' } });

    orchestrator.answerApproval(conv.id, part.id, { allow: false, note: 'not now' });
    await finish(conv.id);
    expect(lastReply(conv)).toBe('Alice skipped (not now)');
    expect(approvals(conv)[0]).toMatchObject({ status: 'denied', note: 'not now', review: { status: 'flagged' } });
  });

  it('allows what the lead agent flags this once only, even when the answer says always', async () => {
    const conv = solo();
    fake.approverReply = '{"decision": "ask", "reason": "It downloads code from the network."}';
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    orchestrator.answerApproval(conv.id, approvals(conv)[0]!.id, { allow: true, always: true });
    await finish(conv.id);
    expect(lastReply(conv)).toBe('Alice installed');
    expect(approvals(conv)[0]).toMatchObject({ status: 'allowed', review: { status: 'flagged' } });
    expect(approvals(conv)[0]!.always).toBeUndefined();
    // No rule: the next request like it is reviewed again, not let through.
    expect(conv.allowRules ?? []).toEqual([]);
  });

  it('does not wait for the user while the lead agent reviews, and lets the user answer first', async () => {
    const conv = solo();
    const release = holdReviewer();
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(approverCalls()).toHaveLength(1));
    await vi.waitFor(() => expect(approvals(conv)[0]?.review).toEqual({ status: 'reviewing' }));
    // Reviewing is not waiting: no alert, no "needs you".
    expect(orchestrator.isWaiting(conv.id)).toBe(false);

    orchestrator.answerApproval(conv.id, approvals(conv)[0]!.id, { allow: true });
    await finish(conv.id);
    // The user answered: the lead agent's run is stopped, and the card is the user's answer.
    expect(approverCalls()[0]!.aborted).toBe(true);
    release();
    expect(lastReply(conv)).toBe('Alice installed');
    expect(approvals(conv)[0]!.status).toBe('allowed');
    expect(approvals(conv)[0]!.review).toBeUndefined();
  });

  it("stops the lead agent's review when the CLI withdraws the request, and the card says the CLI went on", async () => {
    const conv = solo();
    const release = holdReviewer();
    const cli = new AbortController();
    fake.inTurn = async (_name, o) => void (await o.requestApproval!({ kind: 'command', detail: 'npm test' }, cli.signal));
    await orchestrator.send(conv.id, 'run the tests');
    await vi.waitFor(() => expect(approvals(conv)[0]?.review).toEqual({ status: 'reviewing' }));
    cli.abort();
    await finish(conv.id);
    expect(approverCalls()[0]!.aborted).toBe(true);
    release();
    // Neither approved for the user nor expired: withdrawn, with no verdict on it.
    expect(approvals(conv)[0]).toMatchObject({ status: 'withdrawn' });
    expect(approvals(conv)[0]!.review).toBeUndefined();
  });

  it('asks the user when the lead agent cannot review, saying why', async () => {
    const conv = solo();
    fake.approverFail = 'not signed in';
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    expect(approvals(conv)[0]!.review).toEqual({ status: 'failed', reason: '首席成員無法審查：not signed in' });
    orchestrator.answerApproval(conv.id, approvals(conv)[0]!.id, { allow: true });
    await finish(conv.id);
    expect(lastReply(conv)).toBe('Alice installed');
  });

  it('asks the user when the lead agent answers no decision', async () => {
    const conv = solo();
    fake.approverReply = 'Sure, looks fine to me.';
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    // In the user's language, never the parser's English.
    expect(approvals(conv)[0]!.review).toEqual({ status: 'failed', reason: '首席成員的回答裡沒有可以讀懂的決定' });
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(approvals(conv)[0]!.status).toBe('expired');
  });

  it('never has pushing or publishing reviewed: it always waits for the user', async () => {
    const conv = solo();
    let answer: boolean | undefined;
    fake.inTurn = async (_name, o) => {
      answer = (await o.requestApproval!({ kind: 'command', detail: 'git push origin main', reason: 'Push the fix' })).allow;
    };
    await orchestrator.send(conv.id, 'push it');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    expect(approverCalls()).toEqual([]);
    expect(approvals(conv)[0]).toMatchObject({
      status: 'pending',
      review: { status: 'skipped', reason: '推送與發佈一律由你決定，首席成員不會替你核准' },
    });
    orchestrator.answerApproval(conv.id, approvals(conv)[0]!.id, { allow: false });
    await finish(conv.id);
    expect(answer).toBe(false);
  });

  it('never grants more access for the turn, and asks about a tool call that does not say what it would do', async () => {
    const conv = solo();
    const answers: boolean[] = [];
    fake.inTurn = async (_name, o) => {
      answers.push((await o.requestApproval!({ kind: 'other', tool: 'permissions', detail: '{"network":{}}', grant: true })).allow);
      answers.push((await o.requestApproval!({ kind: 'other', tool: 'mcp__tracker__create_issue' })).allow);
    };
    await orchestrator.send(conv.id, 'file it');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    expect(approvals(conv)[0]!.review).toEqual({
      status: 'skipped',
      reason: '在這一輪剩下的時間取得更多權限，一律由你決定，首席成員不會替你核准',
    });
    orchestrator.answerApproval(conv.id, approvals(conv)[0]!.id, { allow: false });
    await vi.waitFor(() => expect(approvals(conv)).toHaveLength(2));
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    // A tool's name alone: asked as without a review.
    expect(approvals(conv)[1]!.review).toBeUndefined();
    orchestrator.answerApproval(conv.id, approvals(conv)[1]!.id, { allow: true });
    await finish(conv.id);
    expect(answers).toEqual([false, true]);
    expect(approverCalls()).toEqual([]);
  });

  it('reviews each tool call, even one alike, since its details may be a summary of its arguments', async () => {
    const conv = solo();
    fake.inTurn = async (_name, o) => {
      for (let i = 0; i < 2; i++) await o.requestApproval!({ kind: 'other', tool: 'mcp__tracker__create_issue', detail: 'title: Fix' });
    };
    await orchestrator.send(conv.id, 'file it');
    await finish(conv.id);
    expect(approverCalls()).toHaveLength(2);
    expect(approverCalls()[0]!.prompt).toContain("The details may be a shortened summary of the call's arguments");
    expect(approvals(conv).map((p) => p.status)).toEqual(['allowed', 'allowed']);
  });

  it('asks the user when the review takes too long', async () => {
    const conv = solo();
    const timers: AbortController[] = [];
    const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const c = new AbortController();
      timers.push(c);
      return c.signal;
    });
    try {
      holdReviewer();
      await orchestrator.send(conv.id, 'please install');
      await vi.waitFor(() => expect(approverCalls()).toHaveLength(1));
      for (const c of timers) c.abort();
      await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
      expect(approvals(conv)[0]!.review).toEqual({ status: 'failed', reason: '首席成員太久沒有完成審查' });
      expect(approverCalls()[0]!.aborted).toBe(true);
      orchestrator.stop(conv.id);
      await finish(conv.id);
    } finally {
      spy.mockRestore();
    }
  });

  it('ends a review under way when the run is stopped: the request expires, and nobody was waited for', async () => {
    const conv = solo();
    holdReviewer();
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(approvals(conv)[0]?.review?.status).toBe('reviewing'));
    expect(orchestrator.isWaiting(conv.id)).toBe(false);
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(approverCalls()[0]!.aborted).toBe(true);
    expect(approvals(conv)[0]!.status).toBe('expired');
    expect(approvals(conv)[0]!.review).toBeUndefined();
  });

  it('runs at most three reviews at once; the others wait for one to end', async () => {
    const conv = solo();
    const release = holdReviewer();
    fake.inTurn = async (_name, o) => {
      await Promise.all(
        ['npm test', 'npm run lint', 'npm run build', 'npm run e2e'].map((detail) => o.requestApproval!({ kind: 'command', detail })),
      );
    };
    await orchestrator.send(conv.id, 'check everything');
    await vi.waitFor(() => expect(approverCalls()).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 50));
    expect(approverCalls()).toHaveLength(3);
    expect(approvals(conv).map((p) => p.review?.status)).toEqual(['reviewing', 'reviewing', 'reviewing', 'reviewing']);
    release();
    await finish(conv.id);
    expect(approverCalls()).toHaveLength(4);
    expect(approvals(conv).map((p) => p.status)).toEqual(['allowed', 'allowed', 'allowed', 'allowed']);
  });

  it('tells the lead agent where the agent works: its own worktree, in parallel mode', async () => {
    const conv = solo({ mode: 'parallel' });
    let where = '';
    fake.inTurn = async (_name, o) => {
      where = o.cwd;
      await o.requestApproval!({ kind: 'command', detail: 'npm test' });
    };
    await orchestrator.send(conv.id, 'fix it');
    await finish(conv.id);
    expect(where).not.toBe(conv.settings.cwd);
    expect(approverCalls()[0]!.cwd).toBe(where);
    expect(approverCalls()[0]!.prompt).toContain(`The working directory is ${where}.`);
  });

  it("reads the project's goal as the user's words in a project's chat, also one the lead member opened, and no other chat's", async () => {
    store.createGroup({ id: 'pg', name: 'Plan editing' });
    store.setTaskGroup('pg', true, 'Let me adjust the lead’s plan by hand');
    const conv = solo();
    store.moveToGroup(conv.id, 'pg');
    // The opening a plan's start sends: the lead member's words, not the user's.
    await orchestrator.send(conv.id, 'Read the board, then please install what the editor needs', undefined, false, undefined, {
      openingSource: 'project',
    });
    await finish(conv.id);
    const prompt = approverCalls()[0]!.prompt;
    expect(prompt).toContain('This conversation is one chat of the user\'s project "Plan editing"');
    expect(prompt).toContain('<project_goal>\nLet me adjust the lead’s plan by hand\n</project_goal>');
    expect(prompt).toContain('The user has written nothing in this conversation yet.');
    expect(prompt).toContain('<suggested_message>\nRead the board, then please install what the editor needs\n</suggested_message>');
    // No folder of its own: none is named.
    expect(prompt).not.toContain("project's folder is");

    // Out of the project, its goal is no longer read.
    store.moveToGroup(conv.id, null);
    await orchestrator.send(conv.id, 'please install again');
    await finish(conv.id);
    expect(approverCalls()).toHaveLength(2);
    expect(approverCalls().at(-1)!.prompt).not.toContain('<project_goal>');
  });

  it("names the project's folder to the review only when the turn's run was given it to read", async () => {
    store.createGroup({ id: 'fg', name: 'Folder game' });
    store.setTaskGroup('fg', true, 'Ship the game');
    const root = join(project, 'approve-folder');
    for (const dir of ['a', 'b']) {
      mkdirSync(join(root, dir), { recursive: true });
      writeFileSync(join(root, dir, '.env'), 'T=1\n');
    }
    const kept = await projectRoot(root);
    store.setTaskRoot('fg', kept);
    const conv = solo();
    store.moveToGroup(conv.id, 'fg');
    await orchestrator.giveProjectFolder(conv.id, kept);
    const line = `The project's folder is ${kept}: the agent may read it`;
    await orchestrator.send(conv.id, 'please install');
    await finish(conv.id);
    const run = calls.filter((c) => c.name === 'Alice').at(-1)!;
    // Given to read where its sandbox keeps the secret files from it; not on Windows, which keeps nothing.
    expect(run.readDirs?.includes(kept) ?? false).toBe(process.platform !== 'win32');
    expect(approverCalls().at(-1)!.prompt.includes(line)).toBe(process.platform !== 'win32');
    expect(approverCalls().at(-1)!.prompt).toContain('<project_goal>\nShip the game\n</project_goal>');

    if (process.platform !== 'win32') {
      // Kept from the run whole (more secret files than a run is told), it is not given, and the review is not told it.
      setTreeScanLimits({ paths: { secrets: 3 } });
      try {
        await orchestrator.send(conv.id, 'please install again');
        await finish(conv.id);
      } finally {
        setTreeScanLimits();
      }
      const whole = calls.filter((c) => c.name === 'Alice').at(-1)!;
      expect(whole.protectedPaths).toContain(kept);
      expect(whole.readDirs ?? []).not.toContain(kept);
      expect(approverCalls().at(-1)!.prompt).not.toContain("project's folder is");
      expect(approverCalls().at(-1)!.prompt).toContain('<project_goal>');
    }
  });

  it('reviews a request again once a message of the user reached the run, in its light', async () => {
    const reviewedFor = () => approverCalls().map((c) => /@(\w+), a team member/.exec(c.prompt)![1]);
    const team = (settings: Partial<ConversationSettings> = {}) => {
      const conv = conversation({ mode: 'roundtable', permission: 'edit', approvals: 'auto', ...settings });
      store.saveMeta(conv);
      return conv;
    };
    fake.inTurn = async (_name, o) => void (await o.requestApproval!({ kind: 'command', detail: 'npm test' }));

    // Bob's request, the same as Alice's, is allowed without another review…
    const quiet = team();
    await orchestrator.send(quiet.id, 'run the tests');
    await finish(quiet.id);
    expect(reviewedFor()).toEqual(['Alice']);

    // …but not once the user said something meanwhile.
    calls.length = 0;
    const told = team();
    let alice!: () => void;
    fake.gates.Alice = new Promise((r) => (alice = r));
    await orchestrator.send(told.id, 'run the tests');
    await vi.waitFor(() => expect(reviewedFor()).toEqual(['Alice']));
    expect(await orchestrator.send(told.id, 'but never the slow ones')).toEqual({ queued: true });
    alice();
    await finish(told.id);
    expect(reviewedFor().slice(0, 2)).toEqual(['Alice', 'Bob']);
    expect(approverCalls()[1]!.prompt).toContain('<user_message>\nbut never the slow ones\n</user_message>');
  });

  it('allows the same request again in the run without another review, and reviews a new one', async () => {
    const conv = solo();
    const answers: boolean[] = [];
    fake.inTurn = async (_name, o) => {
      for (const detail of ['npm test', 'npm test', 'npm run build'])
        answers.push((await o.requestApproval!({ kind: 'command', detail, reason: 'Check the change' })).allow);
    };
    await orchestrator.send(conv.id, 'fix the bug');
    await finish(conv.id);
    expect(answers).toEqual([true, true, true]);
    expect(approverCalls().map((c) => /command: (.*)/.exec(c.prompt)![1])).toEqual(['npm test', 'npm run build']);
    expect(approvals(conv).map((p) => [p.status, p.review?.status])).toEqual([
      ['allowed', 'approved'],
      ['allowed', 'approved'],
      ['allowed', 'approved'],
    ]);

    // A new run reviews it again.
    await orchestrator.send(conv.id, 'again');
    await finish(conv.id);
    expect(approverCalls()).toHaveLength(4);
  });

  it('lets "always allow" answer first, with no review', async () => {
    const conv = solo();
    conv.allowRules = [{ kind: 'command', key: 'npm install' }];
    store.saveMeta(conv);
    await orchestrator.send(conv.id, 'please install');
    await finish(conv.id);
    expect(approverCalls()).toEqual([]);
    expect(approvals(conv)[0]).toMatchObject({ status: 'allowed', auto: true });
    expect(approvals(conv)[0]!.review).toBeUndefined();
  });

  it('asks without a review in a conversation that asks, and refuses in one that refuses', async () => {
    const asks = solo({ approvals: undefined });
    await orchestrator.send(asks.id, 'please install');
    await vi.waitFor(() => expect(orchestrator.isWaiting(asks.id)).toBe(true));
    expect(approvals(asks)[0]!.review).toBeUndefined();
    orchestrator.stop(asks.id);
    await finish(asks.id);

    const refuses = solo({ approvals: 'deny' });
    await orchestrator.send(refuses.id, 'please install');
    await finish(refuses.id);
    expect(lastReply(refuses)).toBe('Alice not asked');
    expect(approverCalls()).toEqual([]);
  });

  it('tells the agents in their briefing that what is beyond Edit is reviewed and to stay inside the sandbox', async () => {
    const conv = solo();
    await orchestrator.send(conv.id, 'hello');
    await finish(conv.id);
    const sys = calls.find((c) => c.name === 'Alice')!.systemPrompt;
    expect(sys).toContain('Anything beyond that is reviewed by the lead agent before the user is asked');
    expect(sys).toContain('Stay inside the sandbox whenever possible');
    expect(sys).toContain('NPM_CONFIG_CACHE');
  });

  it('never applies existing allowRules to outsideSandbox requests and never persists always-allow for them', async () => {
    const conv = solo({ approvals: undefined });
    conv.allowRules = [{ kind: 'command', key: 'python3' }];
    store.saveMeta(conv);
    fake.inTurn = async (_name, o) => {
      await o.requestApproval!({ kind: 'command', detail: 'python3 script.py', outsideSandbox: true });
    };
    await orchestrator.send(conv.id, 'run script');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    const part = approvals(conv)[0]!;
    expect(part.outsideSandbox).toBe(true);
    expect(part.ruleLabel).toBeUndefined();
    // Even if a client sends always: true, server refuses to persist a conversation-wide rule.
    orchestrator.answerApproval(conv.id, part.id, { allow: true, always: true });
    await finish(conv.id);
    expect(approvals(conv)[0]!.status).toBe('allowed');
    expect(approvals(conv)[0]!.always).toBeUndefined();
    expect(conv.allowRules).toEqual([{ kind: 'command', key: 'python3' }]);
  });

  it('propagates structured summary/risk/suggestion from a flagged Approve-for-me review', async () => {
    const conv = solo();
    fake.approverReply = JSON.stringify({
      decision: 'ask',
      reason: 'Runs outside the protected folder.',
      summary: 'Downloads a setup script and installs tools.',
      risk: 'Can touch files outside this folder and access the network.',
      suggestion: 'Allow once only if you recognize the source.',
    });
    await orchestrator.send(conv.id, 'please install');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    const part = approvals(conv)[0]!;
    expect(part.review).toEqual({
      status: 'flagged',
      reason: 'Runs outside the protected folder.',
      summary: 'Downloads a setup script and installs tools.',
      risk: 'Can touch files outside this folder and access the network.',
      suggestion: 'Allow once only if you recognize the source.',
    });
    orchestrator.answerApproval(conv.id, part.id, { allow: false });
    await finish(conv.id);
  });

  it('runs on-demand read-only plain-language explanation without ever auto-approving, and aborts cleanly on answer', async () => {
    const conv = solo({ approvals: undefined });
    fake.inTurn = async (_name, o) => {
      await o.requestApproval!({ kind: 'command', detail: 'curl https://example.com/a.sh', outsideSandbox: true });
    };
    await orchestrator.send(conv.id, 'download helper');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    const part = approvals(conv)[0]!;

    orchestrator.explainApproval(conv.id, part.id);
    await vi.waitFor(() => expect(approvals(conv)[0]?.explain?.status).toBe('done'));
    expect(approvals(conv)[0]!.status).toBe('pending');
    expect(approvals(conv)[0]!.explain).toMatchObject({
      status: 'done',
      summary: 'Installs a project package.',
      whyOutside: 'It downloads from the internet.',
      risk: 'Can touch files and network while running.',
      suggestion: 'Allow once if expected.',
    });
    // Idempotent once done: calling again does not spawn a second lead call.
    const countBefore = calls.filter((c) => c.name === 'explainer').length;
    orchestrator.explainApproval(conv.id, part.id);
    expect(calls.filter((c) => c.name === 'explainer')).toHaveLength(countBefore);
    const explainerCall = calls.find((c) => c.name === 'explainer')!;
    expect(explainerCall.permission).toBe('read-only');
    expect(explainerCall.asksApproval).toBeUndefined();
    expect(explainerCall.cwd).not.toBe(conv.settings.cwd);
    expect(explainerCall.cwd).toContain('drafts');

    orchestrator.answerApproval(conv.id, part.id, { allow: false });
    await finish(conv.id);
  });

  it('aborts an in-flight plain-language explanation cleanly when answered, supports retry after failure, and marks noExplain when opaque', async () => {
    const conv = solo({ approvals: undefined });
    // 1. In-flight abort when the user answers while explaining.
    let releaseExplain!: () => void;
    fake.explainerGate = new Promise((r) => (releaseExplain = r));
    fake.inTurn = async (_name, o) => {
      await o.requestApproval!({ kind: 'command', detail: 'curl https://example.com/a.sh', outsideSandbox: true });
    };
    await orchestrator.send(conv.id, 'download while explaining');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    const first = approvals(conv)[0]!;
    orchestrator.explainApproval(conv.id, first.id);
    await vi.waitFor(() => expect(calls.filter((c) => c.name === 'explainer')).toHaveLength(1));
    expect(approvals(conv)[0]?.explain?.status).toBe('explaining');
    // Idempotent while explaining: a second click spawns no duplicate lead call.
    orchestrator.explainApproval(conv.id, first.id);
    expect(calls.filter((c) => c.name === 'explainer')).toHaveLength(1);
    // Answering immediately aborts the in-flight explanation and clears the pending explain spinner.
    orchestrator.answerApproval(conv.id, first.id, { allow: false });
    await finish(conv.id);
    expect(calls.find((c) => c.name === 'explainer')!.aborted).toBe(true);
    releaseExplain();
    expect(approvals(conv)[0]!.explain).toBeUndefined();

    // 2. Failure sets status: 'failed' and allows retry; opaque requests set noExplain: true and reject /explain with 400.
    fake.explainerGate = undefined;
    fake.explainerFail = 'temporary outage';
    fake.inTurn = async (_name, o) => {
      await o.requestApproval!({ kind: 'command', detail: 'npm install left-pad', outsideSandbox: true });
      await o.requestApproval!({ kind: 'other', tool: 'opaque', detail: 'anon', noRule: true });
    };
    await orchestrator.send(conv.id, 'retry explain');
    await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
    const retryPart = approvals(conv)[1]!;
    orchestrator.explainApproval(conv.id, retryPart.id);
    await vi.waitFor(() => expect(approvals(conv)[1]?.explain?.status).toBe('failed'));
    fake.explainerFail = undefined;
    orchestrator.explainApproval(conv.id, retryPart.id);
    await vi.waitFor(() => expect(approvals(conv)[1]?.explain?.status).toBe('done'));
    orchestrator.answerApproval(conv.id, retryPart.id, { allow: false });
    await vi.waitFor(() => expect(approvals(conv)[2]?.status).toBe('pending'));
    expect(approvals(conv)[2]!.noExplain).toBe(true);
    expect(() => orchestrator.explainApproval(conv.id, approvals(conv)[2]!.id)).toThrow();
    orchestrator.answerApproval(conv.id, approvals(conv)[2]!.id, { allow: false });
    await finish(conv.id);
  });

  it('grants a safe blockedFolder into extraCwds while declining outside-sandbox execution, and refuses unsafe or project folders', async () => {
    const sibling = mkdtempSync(join(tmpdir(), 'relay-blocked-ok-'));
    try {
      const targetFile = join(sibling, 'report.txt');
      writeFileSync(targetFile, 'hello');
      const conv = solo({ approvals: undefined });
      let receivedAnswer: { allow: boolean; note?: string } | undefined;
      fake.inTurn = async (_name, o) => {
        receivedAnswer = await o.requestApproval!({
          kind: 'command',
          detail: `cp ${targetFile} ./report.txt`,
          outsideSandbox: true,
          blockedPath: targetFile,
        });
      };
      await orchestrator.send(conv.id, 'copy report');
      await vi.waitFor(() => expect(orchestrator.isWaiting(conv.id)).toBe(true));
      const part = approvals(conv)[0]!;
      expect(part.blockedFolder).toBeTruthy();

      orchestrator.answerApproval(conv.id, part.id, { allow: false, grantFolder: true });
      await finish(conv.id);
      expect(receivedAnswer?.allow).toBe(false);
      expect(receivedAnswer?.note).toContain('added');
      expect(approvals(conv)[0]!.status).toBe('denied');
      expect(approvals(conv)[0]!.grantedFolder).toBe(part.blockedFolder);
      expect(conv.settings.extraCwds).toContain(part.blockedFolder);

      // Project folder conversations NEVER offer blockedFolder grants.
      store.createGroup({ id: 'pf', name: 'Project folder guard' });
      store.setTaskGroup('pf', true, 'Keep files scoped');
      const pRoot = mkdtempSync(join(tmpdir(), 'relay-grant-guard-proj-'));
      try {
        const kept = await projectRoot(pRoot);
        store.setTaskRoot('pf', kept);
        const pConv = solo({ approvals: undefined, cwd: kept });
        store.moveToGroup(pConv.id, 'pf');
        fake.inTurn = async (_name, o) => {
          await o.requestApproval!({
            kind: 'command',
            detail: `cp ${targetFile} ./report.txt`,
            outsideSandbox: true,
            blockedPath: targetFile,
          });
        };
        await orchestrator.send(pConv.id, 'copy report in project');
        await vi.waitFor(() => expect(orchestrator.isWaiting(pConv.id)).toBe(true));
        expect(approvals(pConv)[0]!.blockedFolder).toBeUndefined();
        expect(() => orchestrator.answerApproval(pConv.id, approvals(pConv)[0]!.id, { allow: false, grantFolder: true })).toThrow();
        orchestrator.answerApproval(pConv.id, approvals(pConv)[0]!.id, { allow: false });
        await finish(pConv.id);
      } finally {
        rmSync(pRoot, { recursive: true, force: true });
      }

      // Unsafe paths (.ssh, symlink-to-.ssh, parent-of-cwd, DATA_DIR subdirs, protected overlap, refusalFn hit, /root, ~/.local) are rejected.
      const sshDir = join(sibling, '.ssh');
      mkdirSync(sshDir);
      expect(resolveBlockedFolderCandidate(sshDir, [conv.settings.cwd], [], () => undefined)).toBeUndefined();
      const linkToSsh = join(sibling, 'innocent-link');
      symlinkSync(sshDir, linkToSsh);
      expect(resolveBlockedFolderCandidate(linkToSsh, [conv.settings.cwd], [], () => undefined)).toBeUndefined();
      // Ancestor enclosing cwd must never be granted (would widen to sibling workspaces).
      const nestedCwd = join(sibling, 'sub-workspace');
      mkdirSync(nestedCwd);
      expect(resolveBlockedFolderCandidate(join(sibling, 'notes.txt'), [nestedCwd], [], () => undefined)).toBeUndefined();
      // Protected DATA_DIR subdirectories (e.g. relay-sandbox / worktrees / repos) are rejected when DATA_DIR is in protectedList.
      const fakeData = join(sibling, 'relay-data');
      const fakeWorktree = join(fakeData, 'worktrees', 'other-conv');
      mkdirSync(fakeWorktree, { recursive: true });
      expect(resolveBlockedFolderCandidate(fakeWorktree, [conv.settings.cwd], [fakeData], () => undefined)).toBeUndefined();
      expect(resolveBlockedFolderCandidate(sibling, [conv.settings.cwd], [sibling], () => undefined)).toBeUndefined();
      expect(resolveBlockedFolderCandidate(sibling, [conv.settings.cwd], [], () => 'refused')).toBeUndefined();
      expect(resolveBlockedFolderCandidate('/', [conv.settings.cwd], [], () => undefined)).toBeUndefined();
      const localBin = join(homedir(), '.local');
      expect(resolveBlockedFolderCandidate(localBin, [conv.settings.cwd], [], () => undefined)).toBeUndefined();
      // homedir() itself and non-existent sensitive paths must never degrade into granting their parent.
      expect(resolveBlockedFolderCandidate(homedir(), [conv.settings.cwd], [], () => undefined)).toBeUndefined();
      const homeNote = join(homedir(), 'nonexistent-note.txt');
      expect(resolveBlockedFolderCandidate(homeNote, [conv.settings.cwd], [], () => undefined)).toBeUndefined();
      expect(resolveBlockedFolderCandidate(join(sibling, '.aws'), [conv.settings.cwd], [], () => undefined)).toBeUndefined();
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
  });
});

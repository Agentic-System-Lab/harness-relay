/*
 * Immediate safety gates:
 * 1. Project pre-share verification (`Orchestrator.shareWork()` runs Team Checks on an isolated candidate
 *    merged copy before writing to the project root, bound to `<rootTree>:<tip>`, with user-only overrides).
 * 2. Cross-thread wake authority ceiling (`wakePermissionCeiling()`, `Store.pendingTaskWake()`,
 *    `Orchestrator.wakeThread()` blocks lower-permission agent wakes across every wake entry point).
 * 3. Long-term memory `everywhere` scope governance (`memoryNeedsReview()`, `LongTermMemory`, `applyTidy()`).
 *
 * The fake CLI and temporary git project are in ./orchestrator-harness.ts.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  Hub,
  Orchestrator,
  SettingsStore,
  Store,
  calls,
  conversation,
  db,
  defaultCheckCommandDeps,
  fake,
  finish,
  orchestrator,
  project as projectDir,
  store,
  withLang,
} from './orchestrator-harness';
import { createApp } from '../src/server/app';
import { ProviderService } from '../src/server/providers';
import { sharePreCheckDecision, resolveShareOverrides } from '../src/shared/checks';
import { handBackReason, handedBack } from '../src/shared/handBack';
import { memoryNeedsReview } from '../src/shared/memory';
import { applyTidy } from '../src/server/memory';
import { wakePermissionCeiling } from '../src/server/taskGroups';
import type { CheckList, Conversation, MemoryNote, Permission } from '../src/shared/types';
import { TEAM_WORKTREE } from '../src/shared/types';

function makeProjectFolderChat(
  opts: {
    groupId?: string;
    title?: string;
    permission?: Permission;
    checks?: CheckList;
    review?: 'manual' | 'auto';
  } = {},
) {
  const groupId = opts.groupId ?? 'g-proj';
  if (!store.getGroup(groupId)) {
    store.createGroup({ id: groupId, name: 'Safety Project' });
    store.setTaskGroup(groupId, true, 'Ship safely', undefined, {
      root: projectDir,
      ...(opts.review ? { review: opts.review } : {}),
    });
  }
  const conv = conversation({
    mode: 'relay',
    permission: opts.permission ?? 'full',
    cwd: projectDir,
    ...(opts.checks ? { checks: opts.checks } : {}),
  });
  conv.title = opts.title ?? 'Worker';
  conv.agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
  store.saveMeta(conv);
  store.moveToGroup(conv.id, groupId);
  return conv;
}

function stubCheckCommands(handler: (cmd: string, cwd: string) => { code: number; stdout: string }) {
  const executed: { cmd: string; cwd: string }[] = [];
  orchestrator.checkCommandDeps = {
    ...defaultCheckCommandDeps,
    platform: 'darwin',
    sandboxAvailable: async () => ({ ok: false, reason: 'test-unsandboxed' }),
    runShellScript: async (_bin, _args, _script, opts) => {
      const cmd = opts.env?.RELAY_CHECK_COMMAND ?? '';
      const cwd = opts.cwd ?? '';
      executed.push({ cmd, cwd });
      const res = handler(cmd, cwd);
      const stdoutBytes = Buffer.from(res.stdout, 'utf8');
      return {
        code: res.code,
        signal: null,
        stdout: res.stdout,
        stdoutBytes,
        stdoutTruncated: false,
        stdoutSize: stdoutBytes.length,
        stderr: '',
        timedOut: false,
        aborted: false,
      };
    },
  };
  return executed;
}

describe('Item 1: Project pre-share verification (shareWork)', () => {
  it('runs check commands on an isolated candidate copy before writing to the project root, refusing on failure', async () => {
    const conv = makeProjectFolderChat({
      checks: { commands: [{ id: 'test', run: 'npm test' }] },
    });
    const executed = stubCheckCommands((_cmd, cwd) => {
      // Candidate copy MUST be separate from project root and already hold the proposed file.
      expect(cwd).not.toBe(projectDir);
      expect(existsSync(join(cwd, 'feature.ts'))).toBe(true);
      // Project root MUST NOT have the unverified file yet while checks run!
      expect(existsSync(join(projectDir, 'feature.ts'))).toBe(false);
      return { code: 1, stdout: 'FAIL feature.test.ts' };
    });

    fake.during = (_name, cwd) => writeFileSync(join(cwd, 'feature.ts'), 'export const bad = true;\n');
    fake.reply = (_name, prompt) =>
      prompt.startsWith('Harness Relay checked your reply')
        ? 'Understood, will fix first.'
        : 'Done.\n\n<task-share>Added feature.ts</task-share>';
    await withLang('en', () => orchestrator.send(conv.id, 'Build feature'));
    await finish(conv.id);

    expect(executed).toHaveLength(1);
    // Project root stays untouched after failed check.
    expect(existsSync(join(projectDir, 'feature.ts'))).toBe(false);
    // Share card records refusal with structured checks evidence.
    const latest = store.get(conv.id)!;
    const taskPart = latest.messages.flatMap((m) => m.parts).find((p) => p.type === 'task');
    const shareAction = taskPart?.type === 'task' ? taskPart.actions.find((a) => a.kind === 'share') : undefined;
    expect(shareAction).toMatchObject({
      kind: 'share',
      status: 'refused',
      reason: 'checks',
      files: expect.arrayContaining(['feature.ts']),
      checks: { status: 'failed' },
    });
    expect(shareAction?.kind === 'share' && shareAction.checkMessageId).toBeTruthy();
    // Pre-share check card is posted with when: 'share' and NOT shadowed by a when: 'run' card.
    const checkCards = latest.messages.filter((m) => m.checks);
    expect(checkCards.at(-1)?.checks).toMatchObject({ when: 'share', status: 'failed' });
    expect(checkCards.at(-1)?.checks?.applied).toBeUndefined();
  });

  it('allows share and writes to project root when candidate checks pass', async () => {
    const conv = makeProjectFolderChat({
      checks: { commands: [{ id: 'test', run: 'npm test' }] },
    });
    const executed = stubCheckCommands((_cmd, cwd) => {
      expect(cwd).not.toBe(projectDir);
      expect(readFileSync(join(cwd, 'ok.ts'), 'utf8')).toBe('export const ok = 1;\n');
      // Still untouched before checks pass.
      expect(existsSync(join(projectDir, 'ok.ts'))).toBe(false);
      return { code: 0, stdout: 'PASS' };
    });

    fake.during = (_name, cwd) => writeFileSync(join(cwd, 'ok.ts'), 'export const ok = 1;\n');
    fake.reply = () => 'Ready.\n\n<task-share>Added ok.ts</task-share>';
    await withLang('en', () => orchestrator.send(conv.id, 'Add ok.ts'));
    await finish(conv.id);

    expect(executed).toHaveLength(1);
    expect(readFileSync(join(projectDir, 'ok.ts'), 'utf8')).toBe('export const ok = 1;\n');
    const shareCard = store.get(conv.id)!.messages.findLast((m) => m.checks?.when === 'share');
    expect(shareCard?.checks).toMatchObject({ when: 'share', status: 'passed', applied: true });
  });

  it('refuses protected-path violations before touching the project root', async () => {
    const conv = makeProjectFolderChat({
      checks: { protectedPaths: ['config/**'] },
    });
    fake.during = (_name, cwd) => {
      writeFileSync(join(cwd, 'app.ts'), 'export const x = 1;\n');
      writeFileSync(join(cwd, 'config-ok.ts'), 'ok\n');
    };
    fake.reply = () => 'Wrote files.';
    await withLang('en', () => orchestrator.send(conv.id, 'Edit'));
    await finish(conv.id);

    // Edit a protected file inside the worktree directly and share as agent.
    const wt = store.get(conv.id)!.worktrees[TEAM_WORKTREE]![0]!;
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(wt.path, 'config'), { recursive: true });
    writeFileSync(join(wt.path, 'config', 'prod.yml'), 'changed: true\n');

    const agent = store.get(conv.id)!.agents[0]!;
    const res = await withLang('en', () => orchestrator.shareWork(conv.id, 'share config', agent, { skipChecks: true, force: true }));
    expect(res).toMatchObject({ status: 'refused', reason: 'checks' });
    expect(existsSync(join(projectDir, 'config', 'prod.yml'))).toBe(false);
    expect(existsSync(join(projectDir, 'app.ts'))).toBe(false);
  });

  it('refuses check-config drift without running commands, and allows user confirmChecks on exact version', async () => {
    const conv = makeProjectFolderChat({
      checks: { commands: [{ id: 'test', run: 'npm test' }] },
    });
    const executed = stubCheckCommands(() => ({ code: 0, stdout: 'PASS' }));

    fake.during = (_name, cwd) => writeFileSync(join(cwd, 'vitest.config.ts'), 'export default {};\n');
    fake.reply = () => 'Updated config.\n\n<task-share>Config change</task-share>';
    await withLang('en', () => orchestrator.send(conv.id, 'Update vitest config'));
    await finish(conv.id);

    // Commands MUST NOT have run when config drifted, and project root is untouched.
    expect(executed).toHaveLength(0);
    expect(existsSync(join(projectDir, 'vitest.config.ts'))).toBe(false);
    const taskPart = store
      .get(conv.id)!
      .messages.flatMap((m) => m.parts)
      .find((p) => p.type === 'task');
    const shareAction = taskPart?.type === 'task' ? taskPart.actions.find((a) => a.kind === 'share') : undefined;
    expect(shareAction).toMatchObject({ status: 'refused', reason: 'check-config', detail: 'vitest.config.ts' });

    // Agent trying confirmChecks is ignored; user confirmChecks runs the command and shares if passing!
    const agent = store.get(conv.id)!.agents[0]!;
    const agentRetry = await withLang('en', () => orchestrator.shareWork(conv.id, 'retry', agent, { confirmChecks: true }));
    expect(agentRetry).toMatchObject({ status: 'refused', reason: 'check-config' });
    expect(executed).toHaveLength(0);

    const userConfirm = await withLang('en', () => orchestrator.shareWork(conv.id, '', undefined, { confirmChecks: true }));
    expect(userConfirm).toMatchObject({ status: 'shared', files: expect.arrayContaining(['vitest.config.ts']) });
    expect(executed).toHaveLength(1);
    expect(existsSync(join(projectDir, 'vitest.config.ts'))).toBe(true);
  });

  it('binds user skipChecks override to exact candidate version (rootTree + tip) and refuses stale overrides', async () => {
    const conv = makeProjectFolderChat({
      checks: { commands: [{ id: 'test', run: 'npm test' }] },
    });
    stubCheckCommands(() => ({ code: 1, stdout: 'FAIL' }));

    fake.during = (_name, cwd) => writeFileSync(join(cwd, 'v1.ts'), 'export const v = 1;\n');
    fake.reply = () => 'Done.';
    await withLang('en', () => orchestrator.send(conv.id, 'Write v1'));
    await finish(conv.id);

    // Unchecked skipChecks is refused (no matching check card for this version yet).
    const unchecked = await withLang('en', () => orchestrator.shareWork(conv.id, '', undefined, { skipChecks: true }));
    expect(unchecked).toMatchObject({ status: 'refused', reason: 'checks' });
    expect(existsSync(join(projectDir, 'v1.ts'))).toBe(false);

    // Mutate the project root AFTER the failed check -> version (<rootTree>:<tip>) changes!
    writeFileSync(join(projectDir, 'other.txt'), 'concurrent change\n');
    const staleRoot = await withLang('en', () => orchestrator.shareWork(conv.id, '', undefined, { skipChecks: true }));
    expect(staleRoot).toMatchObject({ status: 'refused', reason: 'checks' });
    expect(existsSync(join(projectDir, 'v1.ts'))).toBe(false);

    // Now the latest check card matches the NEW <rootTree>:<tip>; mutating the worktree ALSO invalidates it.
    const wt = store.get(conv.id)!.worktrees[TEAM_WORKTREE]![0]!;
    writeFileSync(join(wt.path, 'v1.ts'), 'export const v = 2;\n');
    const staleTip = await withLang('en', () => orchestrator.shareWork(conv.id, '', undefined, { skipChecks: true }));
    expect(staleTip).toMatchObject({ status: 'refused', reason: 'checks' });
    expect(existsSync(join(projectDir, 'v1.ts'))).toBe(false);

    // With nothing changed since the latest check card, user's explicit skipChecks via HTTP endpoint succeeds!
    const settingsStore = new SettingsStore(db);
    const app = createApp({
      auth: null,
      store,
      settings: settingsStore,
      hub: new Hub(),
      orchestrator,
      providers: new ProviderService(settingsStore),
    });
    const res = await app.request(`/api/conversations/${conv.id}/task-share`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', 'x-relay-lang': 'en' },
      body: JSON.stringify({ skipChecks: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; files: string[] };
    expect(body).toMatchObject({ status: 'shared', files: expect.arrayContaining(['v1.ts']) });
    expect(readFileSync(join(projectDir, 'v1.ts'), 'utf8')).toBe('export const v = 2;\n');
  });

  it('keeps secret-scan force separate from team checks (force: true still runs checks)', async () => {
    const conv = makeProjectFolderChat({
      checks: { commands: [{ id: 'test', run: 'npm test' }] },
    });
    const executed = stubCheckCommands(() => ({ code: 1, stdout: 'FAIL' }));

    fake.during = (_name, cwd) => writeFileSync(join(cwd, 'notes.env'), 'TOKEN=1\n');
    fake.reply = () => 'Done.';
    await withLang('en', () => orchestrator.send(conv.id, 'Write file'));
    await finish(conv.id);

    // Put a secret-named file in worktree.
    const wt = store.get(conv.id)!.worktrees[TEAM_WORKTREE]![0]!;
    writeFileSync(join(wt.path, '.env.local'), 'SECRET=1\n');

    const first = await withLang('en', () => orchestrator.shareWork(conv.id, '', undefined, {}));
    expect(first).toMatchObject({ status: 'refused', reason: 'secret' });
    expect(executed).toHaveLength(0);

    // User passes force: true (secret override) -> MUST STILL run team checks and refuse on check failure!
    const second = await withLang('en', () => orchestrator.shareWork(conv.id, '', undefined, { force: true }));
    expect(second).toMatchObject({ status: 'refused', reason: 'checks' });
    expect(executed).toHaveLength(1);
    expect(existsSync(join(projectDir, '.env.local'))).toBe(false);
  });

  it('centralizes override & decision rules in resolveShareOverrides and sharePreCheckDecision', () => {
    // Agent NEVER gets any override even if versionMatches and flags are true.
    expect(resolveShareOverrides(false, { force: true, skipChecks: true, confirmChecks: true }, true)).toEqual({
      force: false,
      skipChecks: false,
      confirmChecks: false,
    });
    expect(
      sharePreCheckDecision({
        hasChecks: true,
        configChanged: false,
        checksBlocking: true,
        byUser: false,
        versionMatches: true,
        skipChecks: true,
        confirmChecks: true,
      }),
    ).toBe('refuse-checks');
  });
});

describe('Item 2: Cross-thread wake authority ceiling (all entry points)', () => {
  function setupThreads(
    specs: { title: string; permission: Permission }[],
    review?: 'manual',
  ): { groupId: string; threads: Conversation[] } {
    const groupId = 'g-wake';
    store.createGroup({ id: groupId, name: 'Isolation' });
    store.setTaskGroup(groupId, true, 'Keep authority isolated', undefined, review ? { review } : undefined);
    const threads = specs.map((spec) => {
      const conv = conversation({ mode: 'relay', permission: spec.permission });
      conv.title = spec.title;
      conv.agents = [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }];
      store.saveMeta(conv);
      store.moveToGroup(conv.id, groupId);
      return conv;
    });
    return { groupId, threads };
  }

  it.each([
    {
      name: 'direct agent <task-message> wake (read-only -> full)',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'direct' as const,
      shouldWake: false,
    },
    {
      name: 'direct agent <task-message> wake (read-only -> edit)',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'edit' as Permission,
      entry: 'direct' as const,
      shouldWake: false,
    },
    {
      name: 'direct agent <task-message> wake (edit -> full)',
      senderPerm: 'edit' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'direct' as const,
      shouldWake: false,
    },
    {
      name: 'direct agent <task-message> wake (full -> edit, downward allowed)',
      senderPerm: 'full' as Permission,
      receiverPerm: 'edit' as Permission,
      entry: 'direct' as const,
      shouldWake: true,
    },
    {
      name: 'direct agent <task-message> wake (edit -> edit, equal allowed)',
      senderPerm: 'edit' as Permission,
      receiverPerm: 'edit' as Permission,
      entry: 'direct' as const,
      shouldWake: true,
    },
    {
      name: 'batch release wake via holdSending/releaseSending (read-only -> full)',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'batch-release' as const,
      shouldWake: false,
    },
    {
      name: 'task-review approval wake via approveTask/goOn (read-only -> full)',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'approval-release' as const,
      shouldWake: false,
    },
    {
      name: 'startup recovery wake via wakePending (read-only -> full)',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'startup-recovery' as const,
      shouldWake: false,
    },
    {
      name: 'end-of-run next-turn wake when receiver finishes while lower-perm message waits',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'end-of-run' as const,
      shouldWake: false,
    },
    {
      name: 'user board named message wake (authorized regardless of receiver permission)',
      senderPerm: 'read-only' as Permission,
      receiverPerm: 'full' as Permission,
      entry: 'user-board' as const,
      shouldWake: true,
    },
  ])('enforces authority ceiling on $name', async ({ senderPerm, receiverPerm, entry, shouldWake }) => {
    const { groupId, threads } = setupThreads(
      [
        { title: 'Sender', permission: senderPerm },
        { title: 'Receiver', permission: receiverPerm },
      ],
      entry === 'approval-release' ? 'manual' : undefined,
    );
    const [sender, receiver] = threads as [Conversation, Conversation];
    const receiverCalls = () => calls.filter((c) => c.name === 'Alice' && c.prompt.includes('has new messages for this chat'));
    let activeStore: InstanceType<typeof Store> = store;
    let activeOrch: InstanceType<typeof Orchestrator> = orchestrator;

    if (entry === 'direct') {
      fake.reply = (_n, p) => (p.includes('Start sender') ? 'Hi.\n\n<task-message to="Receiver">Please run it</task-message>' : 'OK');
      await withLang('en', () => orchestrator.send(sender.id, 'Start sender'));
      await finish(sender.id);
    } else if (entry === 'batch-release') {
      const hold = store.holdSending(sender.id);
      store.addTaskMessage(groupId, {
        from: { threadId: sender.id, title: sender.title, name: 'Alice' },
        to: { threadId: receiver.id, title: receiver.title },
        text: 'Batched request',
      });
      const released = store.releaseSending(hold);
      expect(released).toEqual([receiver.id]);
      for (const id of released) withLang('en', () => orchestrator.wakeThread(id));
    } else if (entry === 'approval-release') {
      fake.reply = (_n, p) => (p.includes('Start sender') ? 'Hi.\n\n<task-message to="Receiver">Run after review</task-message>' : 'OK');
      await withLang('en', () => orchestrator.send(sender.id, 'Start sender'));
      await finish(sender.id);
      expect(handBackReason(store.get(sender.id)!.messages)).toBe('task-review');
      withLang('en', () => orchestrator.approveTask(sender.id));
    } else if (entry === 'startup-recovery') {
      store.addTaskMessage(groupId, {
        from: { threadId: sender.id, title: sender.title, name: 'Alice' },
        to: { threadId: receiver.id, title: receiver.title },
        text: 'Pending across restart',
      });
      activeStore = new Store(db);
      activeOrch = new Orchestrator(activeStore, new Hub(), new SettingsStore(db), {
        context: async () => ({ available: ['claude'], catalog: [], presets: [] }),
      });
      withLang('en', () => activeOrch.wakePending());
    } else if (entry === 'end-of-run') {
      let releaseReceiver!: () => void;
      const receiverBusy = new Promise<void>((r) => (releaseReceiver = r));
      fake.inTurn = async (_n, o) => {
        if (o.prompt.includes('Receiver working')) await receiverBusy;
      };
      await withLang('en', () => orchestrator.send(receiver.id, 'Receiver working'));
      await vi.waitFor(() => expect(calls.length).toBeGreaterThanOrEqual(1));
      store.addTaskMessage(groupId, {
        from: { threadId: sender.id, title: sender.title, name: 'Alice' },
        to: { threadId: receiver.id, title: receiver.title },
        text: 'Arrived while busy',
      });
      releaseReceiver();
      await finish(receiver.id);
    } else if (entry === 'user-board') {
      store.addTaskMessage(groupId, {
        to: { threadId: receiver.id, title: receiver.title },
        text: 'Read this from the user on the board',
      });
      withLang('en', () => orchestrator.wakeThread(receiver.id));
    }

    if (shouldWake) {
      await vi.waitFor(() => expect(activeStore.get(receiver.id)!.messages.some((m) => m.taskWake)).toBe(true));
      await finish(receiver.id);
      expect(handedBack(activeStore.get(receiver.id)!.messages)).toBe(false);
    } else {
      await finish(receiver.id);
      const recv = activeStore.get(receiver.id)!;
      // No auto-wake occurred: no taskWake message, no agent run triggered for the message!
      expect(recv.messages.some((m) => m.taskWake)).toBe(false);
      if (entry !== 'end-of-run') expect(receiverCalls()).toEqual([]);
      // Handed back cleanly ONCE with reason 'task-permission'.
      expect(handBackReason(recv.messages)).toBe('task-permission');
      const hbCount = recv.messages.filter((m) => m.parts.some((p) => p.type === 'text' && p.handBack === 'task-permission')).length;
      expect(hbCount).toBe(1);
      // Repeated wake attempts do not duplicate the hand-back or start a run.
      expect(withLang('en', () => activeOrch.wakeThread(receiver.id))).toBe(false);
      expect(
        activeStore.get(receiver.id)!.messages.filter((m) => m.parts.some((p) => p.type === 'text' && p.handBack === 'task-permission'))
          .length,
      ).toBe(1);

      // Once the user explicitly clicks "Read pending messages now", it proceeds normally!
      await withLang('en', () => activeOrch.readTaskMessages(groupId, receiver.id));
      await vi.waitFor(() => expect(activeOrch.isRunning(receiver.id)).toBe(false));
      expect(handBackReason(activeStore.get(receiver.id)!.messages)).toBe(entry === 'approval-release' ? 'task-review' : undefined);
    }
  });

  it('uses the lowest sender permission across multiple unread messages and snapshots sender permission at send time', () => {
    const { groupId, threads } = setupThreads([
      { title: 'High', permission: 'full' },
      { title: 'Low', permission: 'read-only' },
      { title: 'Target', permission: 'full' },
    ]);
    const [high, low, target] = threads as [Conversation, Conversation, Conversation];

    // Both high (full) and low (read-only) send named messages to Target (full).
    store.addTaskMessage(groupId, {
      from: { threadId: high.id, title: high.title, name: 'Alice' },
      to: { threadId: target.id, title: target.title },
      text: 'From full thread',
    });
    store.addTaskMessage(groupId, {
      from: { threadId: low.id, title: low.title, name: 'Alice' },
      to: { threadId: target.id, title: target.title },
      text: 'From read-only thread',
    });
    // Escalate Low AFTER sending: snapshotted permission MUST still block!
    low.settings.permission = 'full';
    store.saveMeta(low);

    const pending = store.pendingTaskWake(target.id)!;
    expect(pending.lowestSenderPermission).toBe('read-only');
    expect(pending.senderPermissions.sort()).toEqual(['full', 'read-only']);
    expect(wakePermissionCeiling('full', pending.senderPermissions, false)).toEqual({
      allowed: false,
      lowestSender: 'read-only',
    });
    expect(withLang('en', () => orchestrator.wakeThread(target.id))).toBe(false);
    expect(handBackReason(store.get(target.id)!.messages)).toBe('task-permission');
  });
});

describe('Item 3: Long-term memory everywhere scope defaults to pending review', () => {
  it('enforces pending review for every global agent/lead write while keeping user and folder-scoped semantics', () => {
    orchestrator.memory.updateSettings({ enabled: true, review: false });
    const conv = conversation({ mode: 'relay', permission: 'edit' });
    const msg = { id: 'r1', author: { kind: 'agent' as const, agentId: 'a' }, createdAt: 1, status: 'done' as const, parts: [] };
    const agent = { name: 'Alice', provider: 'claude' as const };

    // 1. User adds an everywhere note in Settings -> active immediately.
    const userNote = orchestrator.memory.add({ text: 'User global preference' });
    expect(userNote.state).toBe('active');
    expect(userNote.cwd).toBeUndefined();

    // 2. Agent adds folder note (review=false) -> active immediately; everywhere & omitted scope -> pending!
    const [proj, globalExplicit, globalImplicit] = orchestrator.memory.apply(conv, msg, agent, [
      { kind: 'remember', text: 'Folder fact', scope: 'project', basis: 'checked' },
      { kind: 'remember', text: 'Global explicit', scope: 'everywhere', basis: 'checked' },
      { kind: 'remember', text: 'Global implicit', basis: 'user' },
    ]);
    expect(proj).toMatchObject({ status: 'active', cwd: conv.settings.cwd });
    expect(globalExplicit).toMatchObject({ status: 'pending' });
    expect(globalImplicit).toMatchObject({ status: 'pending' });

    // 3. Agent promoting folder note to everywhere -> pending replacement, original folder note stays active!
    const [promoted] = orchestrator.memory.apply(conv, msg, agent, [
      { kind: 'remember', id: proj!.id, text: 'Promoted to global', scope: 'everywhere' },
    ]);
    expect(promoted).toMatchObject({ op: 'updated', status: 'pending' });
    expect(store.memoryNote(proj!.id!)?.state).toBe('active');

    // 4. User approves globalExplicit -> active; subsequent agent edit of it -> pending replacement!
    orchestrator.memory.edit(globalExplicit!.id!, { state: 'active' });
    expect(store.memoryNote(globalExplicit!.id!)?.state).toBe('active');
    const [editedGlobal] = orchestrator.memory.apply(conv, msg, agent, [
      { kind: 'remember', id: globalExplicit!.id, text: 'Global edited by agent' },
    ]);
    expect(editedGlobal).toMatchObject({ op: 'updated', status: 'pending' });
    expect(store.memoryNote(globalExplicit!.id!)?.text).toBe('Global explicit');

    // 5. Lead tidy updating/merging everywhere notes with review=false -> pending proposals!
    const g1: MemoryNote = {
      id: 'm_tg1',
      text: 'Global tidy 1',
      basis: 'checked',
      state: 'active',
      author: { kind: 'agent', name: 'Alice', provider: 'claude' },
      createdAt: 1,
      updatedAt: 1,
    };
    const g2: MemoryNote = {
      id: 'm_tg2',
      text: 'Global tidy 2',
      basis: 'checked',
      state: 'active',
      author: { kind: 'agent', name: 'Alice', provider: 'claude' },
      createdAt: 2,
      updatedAt: 2,
    };
    const tidy = applyTidy(
      [{ op: 'merge', ids: ['m_tg1', 'm_tg2'], text: 'Global tidy merged' }],
      new Map([
        ['m_tg1', g1],
        ['m_tg2', g2],
      ]),
      new Set(['m_tg1', 'm_tg2']),
      'claude',
      3,
      false,
    );
    expect(tidy.archived).toEqual([]);
    expect(tidy.saved).toHaveLength(1);
    expect(tidy.saved[0]).toMatchObject({ state: 'pending', text: 'Global tidy merged', replaces: ['m_tg1', 'm_tg2'] });

    // Pure rule sanity check
    expect(memoryNeedsReview({ actor: 'agent', cwd: undefined, review: false })).toBe(true);
    expect(memoryNeedsReview({ actor: 'lead', cwd: undefined, review: false })).toBe(true);
    expect(memoryNeedsReview({ actor: 'user', cwd: undefined, review: true })).toBe(false);
    expect(memoryNeedsReview({ actor: 'agent', cwd: '/proj', review: false })).toBe(false);
    expect(memoryNeedsReview({ actor: 'agent', cwd: '/proj', review: true })).toBe(true);
  });
});

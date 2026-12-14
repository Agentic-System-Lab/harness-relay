/*
 * Private projects in team runs (docs/architecture.md, "Private projects"): a private chat's member turn runs
 * only as an open agent on a model connection on this computer, in its own worktree of the project's folder,
 * with no tool of Harness Relay's, no API key, no lead member and nothing of other chats; a member that may not
 * work there, or a Harness Relay that is not ready, fails the turn before any CLI starts.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { projectRoot } from '../src/server/projectFolders';
import { TEAM_WORKTREE } from '../src/shared/types';
import { agentMessages, calls, conversation, fake, finish, orchestrator, project, runners, settings, store } from './orchestrator-harness';

const original = runners.opencode;

beforeEach(() => {
  // The fake CLI answers for OpenCode too (it names the member from its briefing).
  runners.opencode = runners.claude;
  // Ready on any system the tests run on: this computer alone, no model key in the server's environment.
  orchestrator.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'darwin' });
  settings.backends.putEndpoint('ollama', { name: 'Ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3'] });
  settings.backends.putEndpoint('lab', { name: 'Lab', baseUrl: 'https://models.example.com/v1', models: ['qwen3'] });
});

afterEach(() => {
  runners.opencode = original;
});

/** A private project with a folder of its own, and a chat of it working there, its team as given. */
async function privateChat(agents: { name: string; provider: 'opencode' | 'claude'; model?: string }[]) {
  const g = `private-${Math.random().toString(36).slice(2)}`;
  const root = join(project, 'secret-work');
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'notes.md'), 'private\n');
  store.createGroup({ id: g, name: 'Private' });
  store.setTaskGroup(g, true, 'Keep it here', Date.now(), { privacy: 'M1', root: await projectRoot(root) });
  const conv = conversation({ mode: 'roundtable', permission: 'edit', leadReview: false });
  conv.agents = agents.map((a, i) => ({ id: `m${i}`, role: '', ...a }));
  store.saveMeta(conv);
  store.moveToGroup(conv.id, g);
  expect(await orchestrator.giveProjectFolder(conv.id, store.getGroup(g)!.task!.root!)).toBe(true);
  return { conv, root: store.getGroup(g)!.task!.root!, group: g };
}

describe('a private project’s chat in team runs', () => {
  it('runs an open agent on a model on this computer in its own worktree, with nothing of Harness Relay’s beyond the chat', async () => {
    const { conv, root, group } = await privateChat([{ name: 'Builder', provider: 'opencode', model: 'ollama/qwen3' }]);
    await orchestrator.send(conv.id, '@Builder write the notes');
    await finish(conv.id);

    const turn = calls.find((c) => c.name === 'Builder')!;
    expect(turn).toBeDefined();
    const own = store.get(conv.id)!.worktrees[TEAM_WORKTREE]?.find((w) => w.root === root);
    expect(turn.cwd).toBe(own?.path);
    // No tool of Harness Relay's, nor the CLI's own MCP servers.
    expect(turn.mcpServers).toBeUndefined();
    // Told it works in a private project, and nothing of the lead member's memory.
    expect(turn.systemPrompt).toContain('private project');
    expect(turn.systemPrompt).not.toContain('# Long-term memory');
    // Below full access its run is told the private places of every other private project only.
    if (process.platform !== 'win32') expect(turn.protectedPaths ?? []).not.toContain(root);
    const [reply] = agentMessages(store.get(conv.id)!);
    expect(reply?.error).toBeUndefined();
    // No lead member ran for it: no team designed, no review, no title, no sorting.
    expect(calls.filter((c) => ['lead', 'reviewer', 'sorter', 'reviser'].includes(c.name))).toEqual([]);
    expect(store.groupOf(conv.id)).toBe(group);
  });

  it('fails the turn of a member that may not work there, before any CLI starts', async () => {
    for (const member of [
      { name: 'Claude', provider: 'claude' as const },
      { name: 'Remote', provider: 'opencode' as const, model: 'lab/qwen3' },
      { name: 'Unset', provider: 'opencode' as const },
    ]) {
      calls.length = 0;
      const { conv } = await privateChat([member]);
      await orchestrator.send(conv.id, `@${member.name} hello`);
      await finish(conv.id);
      expect(
        calls.filter((c) => c.name === member.name),
        member.name,
      ).toEqual([]);
      const [reply] = agentMessages(store.get(conv.id)!);
      expect(reply?.error, member.name).toMatch(/私有|private/i);
    }
  });

  it('fails every turn while this Harness Relay is reached from elsewhere', async () => {
    const { conv } = await privateChat([{ name: 'Builder', provider: 'opencode', model: 'ollama/qwen3' }]);
    orchestrator.privacy.configure({ host: '0.0.0.0', allowedHosts: [], env: {}, platform: 'darwin' });
    await orchestrator.send(conv.id, '@Builder hello');
    await finish(conv.id);
    expect(calls.filter((c) => c.name === 'Builder')).toEqual([]);
    expect(agentMessages(store.get(conv.id)!)[0]?.error).toMatch(/私有|private/i);
  });

  it('refuses a topic branch and moving the chat, and leaves it out of the lead member’s reading', async () => {
    const { conv } = await privateChat([{ name: 'Builder', provider: 'opencode', model: 'ollama/qwen3' }]);
    fake.reply = () => 'Done.';
    await orchestrator.send(conv.id, '@Builder hello');
    await finish(conv.id);
    expect(orchestrator.privacy.privateChats().has(conv.id)).toBe(true);
    expect(() => orchestrator.privacy.assert(conv.id, 'share')).toThrow();
    expect(() => orchestrator.privacy.assert(conv.id, 'branch')).toThrow();
    expect(() => store.moveToGroup(conv.id, null)).toThrow();
  });

  it('refuses pre-existing full-access or unsandboxed-CLI conversations at turn time when sealedDomain is active (H-1)', async () => {
    const origCursor = runners.cursor;
    const origAgy = runners.antigravity;
    runners.cursor = runners.claude;
    runners.antigravity = runners.claude;
    try {
      // Pre-existing non-private conversations stored in SQLite BEFORE sealedDomain was enabled.
      const fullConv = conversation({ mode: 'roundtable', permission: 'full', leadReview: false });
      fullConv.agents = [{ id: 'a1', name: 'Claude', provider: 'claude', role: '' }];
      store.saveMeta(fullConv);

      const cursorConv = conversation({ mode: 'roundtable', permission: 'edit', leadReview: false });
      cursorConv.agents = [{ id: 'a2', name: 'Cursor', provider: 'cursor', role: '' }];
      store.saveMeta(cursorConv);

      const agyConv = conversation({ mode: 'roundtable', permission: 'edit', leadReview: false });
      agyConv.agents = [{ id: 'a3', name: 'Antigravity', provider: 'antigravity', role: '' }];
      store.saveMeta(agyConv);

      // Now enable sealedDomain on the instance.
      orchestrator.privacy.configure({ host: '127.0.0.1', allowedHosts: [], env: {}, platform: 'linux', sealedDomain: true });

      for (const [label, conv, target] of [
        ['full access', fullConv, 'Claude'],
        ['cursor CLI', cursorConv, 'Cursor'],
        ['antigravity CLI', agyConv, 'Antigravity'],
      ] as const) {
        calls.length = 0;
        await orchestrator.send(conv.id, `@${target} hello`);
        await finish(conv.id);
        expect(calls, label).toEqual([]);
        const [reply] = agentMessages(store.get(conv.id)!);
        expect(reply?.error, label).toMatch(/sealed domain/i);
      }

      // Adopting a pending auto-team plan with an unsandboxed CLI is also refused under sealedDomain.
      const planConv = conversation({ mode: 'roundtable', permission: 'edit', leadReview: false });
      planConv.agents = [];
      const planMsg = {
        id: 'plan-1',
        author: { kind: 'system' as const },
        parts: [],
        createdAt: Date.now(),
        status: 'done' as const,
        plan: {
          status: 'ready' as const,
          awaitingConfirmation: true,
          lead: { provider: 'claude' as const, account: 'default' },
          agents: [{ id: 'p1', name: 'CursorDev', provider: 'cursor' as const, role: '' }],
          settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 4 },
        },
      };
      planConv.messages.push(planMsg);
      store.saveMeta(planConv);
      store.saveMessage(planConv.id, planMsg, true);
      expect(() => orchestrator.confirmPlan(planConv.id, planMsg.id)).toThrow(/sealed domain/i);
    } finally {
      runners.cursor = origCursor;
      runners.antigravity = origAgy;
    }
  });

  it('enforces private-project egress gates and sealed-domain constraints on side follow-up turns', async () => {
    const waitSide = async (convId: string, threadId: string, msgId: string) => {
      for (let i = 0; i < 100; i++) {
        const th = store.get(convId)?.sideFollowUps?.find((t) => t.id === threadId);
        const m = th?.messages.find((x) => x.id === msgId);
        if (m && m.status !== 'streaming') return m;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error('side follow-up did not finish');
    };

    const { conv } = await privateChat([{ name: 'Builder', provider: 'opencode', model: 'ollama/qwen3' }]);
    fake.reply = () => 'Initial local reply.';
    await orchestrator.send(conv.id, '@Builder write a summary');
    await finish(conv.id);
    const [reply] = agentMessages(store.get(conv.id)!);
    expect(reply).toBeDefined();

    // Local ready private chat: side follow-up succeeds on the local open agent.
    calls.length = 0;
    fake.reply = () => 'Private side explanation.';
    const first = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: reply!.id,
      text: 'Explain the second line.',
    });
    const sideReply1 = await waitSide(conv.id, first.threadId, first.agentMessageId);
    expect(calls.length).toBe(1);
    expect(sideReply1.status).toBe('done');
    expect(sideReply1.text).toContain('Private side explanation.');

    // If Harness Relay becomes reachable from elsewhere, side follow-up fails before any CLI starts.
    calls.length = 0;
    orchestrator.privacy.configure({ host: '0.0.0.0', allowedHosts: [], env: {}, platform: 'darwin' });
    const blocked = await orchestrator.sendSideFollowUp(conv.id, {
      messageId: reply!.id,
      threadId: first.threadId,
      text: 'Another question while unready.',
    });
    const sideReply2 = await waitSide(conv.id, first.threadId, blocked.agentMessageId);
    expect(calls).toEqual([]);
    expect(sideReply2.status).toBe('error');
    expect(sideReply2.error).toMatch(/私有|private/i);
  });
});

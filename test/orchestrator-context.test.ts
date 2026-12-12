/*
 * Context workspace in a conversation (the orchestrator's part of `src/server/contextWorkspace.ts`): its
 * tools granted while Settings → Advanced → Tool library has it on, `context_run` only where the chat may
 * edit files and the sandbox runs (asked once, never waited for by a turn); what the tools may not read
 * (as a background job's place); the team's command hooks given to `context_run`; the capture and
 * steering hooks given to the member's CLI; the briefing; and a deleted chat's sources removed.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GatewayGroup } from '../src/shared/types';
import { ContextWorkspaceStore } from '../src/server/contextWorkspace';
import { DATA_DIR } from '../src/server/settings';
import type { GatewayContext, GrantOptions, ToolGateway } from '../src/server/gateway';
import type { TurnHooks } from '../src/server/hooks';
import { Outbox } from '../src/server/outbox';
import { protectedReads } from '../src/server/protect';
import { agents, calls, conversation, db, fake, finish, orchestrator, settings, store } from './orchestrator-harness';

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
    toolNames: () => ['context_index', 'context_run'],
    tool: () => undefined,
    hookProgram: () => undefined,
  } as unknown as ToolGateway;
  orchestrator.outbox = new Outbox(db);
  return grants;
}

const solo = (permission: 'edit' | 'full' | 'read-only' = 'edit', more: Parameters<typeof conversation>[0] = {}) => {
  const conv = conversation({ mode: 'roundtable', permission, ...more });
  conv.agents = [agents[0]!];
  store.saveMeta(conv);
  return conv;
};

describe('Context workspace in a conversation', () => {
  let cw: ContextWorkspaceStore;
  let probes: number;
  let sandboxOk: boolean;
  let seenHooks: TurnHooks | undefined;

  beforeEach(() => {
    settings.setContextWorkspace(true);
    cw = new ContextWorkspaceStore(db, Date.now, async () => undefined);
    orchestrator.useContextWorkspace(cw);
    probes = 0;
    sandboxOk = true;
    orchestrator.contextSandboxCheck = async () => (probes++, sandboxOk ? { ok: true } : { ok: false, reason: 'no bwrap' });
    seenHooks = undefined;
    fake.inTurn = async (_name, o) => {
      seenHooks = o.hooks;
    };
  });
  afterEach(() => settings.setContextWorkspace(false));

  async function turn(conv: ReturnType<typeof solo>, text = 'hello') {
    await orchestrator.send(conv.id, text);
    await finish(conv.id);
  }

  it('grants its tools, context_run where the chat may edit files, with what a background job may not read either', async () => {
    const grants = fakeGateway();
    const conv = solo('edit');
    await turn(conv);
    expect(grants.at(-1)!.groups).toEqual(expect.arrayContaining(['context', 'contextRun']));
    const place = grants.at(-1)!.ctx.contextPlace!;
    expect(place.protectedPaths).toEqual(expect.arrayContaining(protectedReads()));
    expect(place.privateRoots).toContain(join(DATA_DIR, 'worktrees'));
    const briefing = calls.at(-1)!.systemPrompt!;
    expect(briefing).toContain('context_fetch (instead of curl or wget)');
    expect(briefing).toContain('context_run runs the command in Harness Relay');
    expect(briefing).toContain('has it indexed by Harness Relay');

    const ro = solo('read-only');
    await turn(ro);
    expect(grants.at(-1)!.groups).toContain('context');
    expect(grants.at(-1)!.groups).not.toContain('contextRun');
    expect(calls.at(-1)!.systemPrompt).not.toContain('context_run runs');
  });

  it('asks the sandbox in the background, never in a turn, and grants no context_run where it said no', async () => {
    const grants = fakeGateway();
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    sandboxOk = false;
    orchestrator.contextSandboxCheck = async () => (probes++, await slow, { ok: false, reason: 'no bwrap' });
    const conv = solo('edit');
    // The probe hangs: the turn goes on without it (and, not knowing yet, offers context_run, which itself refuses).
    await turn(conv);
    expect(grants.at(-1)!.groups).toContain('contextRun');
    expect(probes).toBeGreaterThan(0);
    release();
    await vi.waitFor(async () => expect((await orchestrator.contextRunStatus()).available).toBe(false));
    await turn(conv, 'again');
    expect(grants.at(-1)!.groups).toContain('context');
    expect(grants.at(-1)!.groups).not.toContain('contextRun');
    expect(calls.at(-1)!.systemPrompt).not.toContain('context_run runs');
  });

  it('gives the member’s CLI the capture hooks, which index a long output into this chat', async () => {
    fakeGateway();
    const conv = solo('edit');
    let replaced: string | undefined;
    fake.inTurn = async (_name, o) => {
      seenHooks = o.hooks;
      replaced = await o.hooks?.replaceOutput?.({ kind: 'command', tool: 'Bash', command: 'make', output: 'build log\n'.repeat(2_000) });
    };
    await turn(conv);
    expect([...seenHooks!.kinds('after')]).toEqual(['command']);
    expect(replaced).toMatch(/kept this output out of your context/);
    expect(cw.list(conv.id)).toMatchObject([{ kind: 'command', title: 'Bash: make' }]);
  });

  // The team's hooks run commands, which native Windows runs none of.
  it.skipIf(process.platform === 'win32')("gives context_run the team's hooks on commands", async () => {
    const grants = fakeGateway();
    const conv = solo('full', { checks: { hooks: [{ id: 'h', when: 'before', tools: 'command', run: 'exit 0' }] } });
    await turn(conv);
    expect(grants.at(-1)!.ctx.commandHooks).toBeDefined();
    const none = solo('full', { checks: { hooks: [{ id: 'h', when: 'before', tools: 'edit', run: 'exit 0' }] } });
    await turn(none);
    expect(grants.at(-1)!.ctx.commandHooks).toBeUndefined();
  });

  it('grants nothing, hooks nothing and briefs nothing of it while the tool library has it off', async () => {
    const grants = fakeGateway();
    settings.setContextWorkspace(false);
    const conv = solo('edit');
    await turn(conv);
    for (const g of grants) expect(g.groups.filter((x) => x === 'context' || x === 'contextRun')).toEqual([]);
    expect(seenHooks).toBeUndefined();
    expect(calls.at(-1)!.systemPrompt).not.toContain('Context workspace');
  });

  it('removes what a deleted conversation indexed', async () => {
    const conv = solo('edit');
    await cw.index({ conversationId: conv.id, kind: 'text', title: 'notes', content: 'remember_this_marker\n'.repeat(500) });
    expect(cw.list(conv.id)).toHaveLength(1);
    await orchestrator.deleteConversation(conv.id);
    const left = db.prepare('SELECT count(*) AS n FROM context_chunks').get() as { n: number };
    expect(Number(left.n)).toBe(0);
    db.exec("INSERT INTO context_chunks_fts(context_chunks_fts) VALUES('integrity-check')");
  });
});

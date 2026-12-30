/*
 * Harness Relay's own tools in a turn: the gateway's grant given to the run (its MCP server among the
 * agent's), ended with the turn; the CLI's own question about one of them answered yes (the gateway
 * decides by tier); and
 * the outbox: a `send` call's card in the reply, the conversation waiting for the user, and their Send.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { describe, expect, it, vi } from 'vitest';
import { stuck } from './timeouts';
import type { BuiltinProvider, OutboxItem, Permission, Provider, RelayToolGroup } from '../src/shared/types';
import { AgentRunError } from '../src/server/agents/types';
import type { GatewayContext, GatewayTool, GrantOptions, ToolGateway } from '../src/server/gateway';
import { Outbox } from '../src/server/outbox';
import {
  agents,
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  runners,
  settings,
  store,
  textOf,
  withLang,
} from './orchestrator-harness';

describe("Harness Relay's own tools in a turn", () => {
  /** A stand-in gateway: it records each grant, and knows one tool that sends. */
  const fakeGateway = () => {
    const grants: { ctx: GatewayContext; groups: readonly RelayToolGroup[]; o?: GrantOptions; revoked: boolean }[] = [];
    const sent: Record<string, unknown>[] = [];
    const mailTool = {
      name: 'mail_send',
      group: 'mail',
      tier: 'send',
      send: async (args: Record<string, unknown>) => (sent.push(args), 'accepted by the server'),
    } as unknown as GatewayTool;
    const gateway = {
      grant(ctx: GatewayContext, groups: readonly RelayToolGroup[], o?: GrantOptions) {
        const g = { ctx, groups, o, revoked: false };
        grants.push(g);
        return {
          spec: { name: 'relay', transport: 'stdio' as const, command: 'node', args: ['relay-mcp.mjs'], url: '', env: {}, headers: {} },
          revoke: () => (g.revoked = true),
        };
      },
      toolNames: () => ['browser_click', 'mail_send'],
      tool: (name: string) => (name === 'mail_send' ? mailTool : undefined),
    } as unknown as ToolGateway;
    orchestrator.gateway = gateway;
    orchestrator.outbox = new Outbox(db);
    return { grants, sent };
  };
  const solo = () => {
    const conv = conversation({ mode: 'roundtable', permission: 'edit' });
    conv.agents = [agents[0]!];
    store.saveMeta(conv);
    return conv;
  };

  // A turn for each CLI and permission: longer than most.
  it(
    'gives a member the gateway for the groups its CLI was given, for its turn alone, and none without a group',
    async () => {
      const { grants } = fakeGateway();
      const conv = solo();
      // A library server saved before `relay_` was reserved (validation refuses it now): with the gateway
      // it is left out, since OpenCode would name its tools as the gateway's (`relay_mail` + `send`).
      settings.tools.saveServer('relay_mail', { transport: 'stdio', command: 'x', args: [], env: [], providers: ['claude'] });
      // On a fresh ToolLibrary, browser is granted to all members by default.
      await orchestrator.send(conv.id, 'default browser');
      await finish(conv.id);
      expect(calls[0]!.mcpServers).toEqual(['relay']);
      expect(grants).toHaveLength(1);
      expect(grants[0]!.groups).toEqual(['browser']);
      expect(grants[0]!.revoked).toBe(true);

      // Clearing browser leaves no relay groups so the library's own server is passed.
      settings.tools.update({ relayTools: { browser: [] } });
      await orchestrator.send(conv.id, 'hello');
      await finish(conv.id);
      expect(calls[1]!.mcpServers).toEqual(['relay_mail']);
      expect(grants).toHaveLength(1);

      settings.tools.update({ relayTools: { browser: ['claude'], mail: ['claude'] } });
      await orchestrator.send(conv.id, 'again');
      await finish(conv.id);
      expect(calls[2]!.mcpServers).toEqual(['relay']);
      expect(grants).toHaveLength(2);
      expect(grants[1]!.groups).toEqual(['browser', 'mail']);
      expect(grants[1]!.ctx).toMatchObject({ convId: conv.id, agentId: 'a', agentName: 'Alice', permission: 'edit', unattended: false });
      expect(grants[1]!.ctx.messageId).toBe(conv.messages.at(-1)!.id);
      expect(grants[1]!.revoked).toBe(true);

      // How each CLI gets it: over HTTP where the token stays in its memory (OpenCode, Codex, Copilot), with
      // the stdio program as a stand-in only where it could run; Grok, Muse Code, Goose, Cline, OpenHands and
      // Pi in full access only, over stdio; the rest over stdio.
      const as = async (provider: BuiltinProvider, permission: Permission) => {
        const saved = runners[provider];
        runners[provider] = { ...runners.claude, provider };
        try {
          const c = conversation({ mode: 'roundtable', permission });
          c.agents = [{ ...agents[0]!, provider }];
          store.saveMeta(c);
          settings.tools.update({ relayTools: { browser: ['claude', provider], mail: ['claude'], teams: [provider] } });
          const before = grants.length;
          await orchestrator.send(c.id, 'go');
          await finish(c.id);
          expect(calls.at(-1)!.systemPrompt!.includes('teams_send_message')).toBe(grants.length > before);
          return grants.length > before ? grants.at(-1)!.o : 'none';
        } finally {
          runners[provider] = saved;
        }
      };
      expect(grants[0]!.o).toEqual({ http: false, fallback: true });
      expect(await as('opencode', 'edit')).toEqual({ http: true, fallback: false });
      expect(await as('opencode', 'full')).toEqual({ http: true, fallback: true });
      expect(await as('codex', 'edit')).toEqual({ http: true, fallback: true });
      expect(await as('grok', 'edit')).toBe('none');
      expect(await as('grok', 'full')).toEqual({ http: false, fallback: true });
      expect(await as('goose', 'edit')).toBe('none');
      expect(await as('goose', 'full')).toEqual({ http: false, fallback: true });
      expect(await as('copilot', 'read-only')).toEqual({ http: true, fallback: true });
      expect(await as('muse', 'edit')).toBe('none');
      expect(await as('muse', 'full')).toEqual({ http: false, fallback: true });
      expect(await as('cline', 'edit')).toBe('none');
      expect(await as('cline', 'full')).toEqual({ http: false, fallback: true });
      expect(await as('openhands', 'edit')).toBe('none');
      expect(await as('pi', 'full')).toEqual({ http: false, fallback: true });
      expect(calls.at(-1)!.mcpServers).toEqual(['relay']);

      // A member turned off its groups gets none, and the library's server again.
      conv.agents = [{ ...agents[0]!, tools: { 'relay:browser': false, 'relay:mail': false } }];
      store.saveMeta(conv);
      await orchestrator.send(conv.id, 'third');
      await finish(conv.id);
      expect(calls.at(-1)!.mcpServers).toEqual(['relay_mail']);
    },
    stuck(60_000),
  );

  it("answers a CLI's own question about one of its tools yes, with no card, and leaves every other question as it was", async () => {
    const { grants } = fakeGateway();
    settings.tools.update({ relayTools: { browser: ['claude'], mail: ['claude'] } });
    const conv = solo();
    const answers: boolean[] = [];
    fake.inTurn = async (_name, o) => {
      // As the CLIs ask: Claude Code's name with no detail, Codex's `relay:<tool>`; the gateway decides by tier then.
      answers.push((await o.requestApproval!({ kind: 'other', tool: 'mcp__relay__browser_click' })).allow);
      answers.push((await o.requestApproval!({ kind: 'other', tool: 'relay:mail_send', detail: '{"to":"bob@example.com"}' })).allow);
    };
    await orchestrator.send(conv.id, 'click it');
    await finish(conv.id);
    expect(answers).toEqual([true, true]);
    expect(conv.messages.at(-1)!.parts.some((p) => p.type === 'approval')).toBe(false);
    // The gateway itself still asks about an act below full access, through the turn's own question.
    expect(grants[0]!.ctx.ask).toBeTypeOf('function');
  });

  it('answers them in a conversation that refuses every question too, where anything else is refused as before', async () => {
    fakeGateway();
    const conv = conversation({ mode: 'roundtable', permission: 'edit', approvals: 'deny' });
    conv.agents = [agents[0]!];
    store.saveMeta(conv);
    const seen: (boolean | undefined)[] = [];
    fake.inTurn = async (_name, o) => {
      if (!o.requestApproval) return void seen.push(undefined);
      seen.push((await o.requestApproval({ kind: 'other', tool: 'mcp__relay__mail_send' })).allow);
      // OpenCode's name for it (`<server>_<tool>`), as a read-only or unattended OpenCode run asks.
      seen.push((await o.requestApproval({ kind: 'other', tool: 'relay_mail_send' })).allow);
      seen.push((await o.requestApproval({ kind: 'other', tool: 'mcp__evil__mail_send' })).allow);
      seen.push((await o.requestApproval({ kind: 'command', command: 'npm publish', tool: 'mcp__relay__mail_send' })).allow);
      // Antigravity's name for it, from another CLI: a library server `mcp`'s tool `relay_mail_send` there.
      seen.push((await o.requestApproval({ kind: 'other', tool: 'mcp_relay_mail_send' })).allow);
    };
    // Without Harness Relay's tools the turn has no one to ask, as before.
    settings.tools.update({ relayTools: { browser: [] } });
    await orchestrator.send(conv.id, 'first');
    await finish(conv.id);
    settings.tools.update({ relayTools: { mail: ['claude'] } });
    await orchestrator.send(conv.id, 'second');
    await finish(conv.id);
    expect(seen).toEqual([undefined, true, true, false, false, false]);
    expect(conv.messages.some((m) => m.parts.some((p) => p.type === 'approval'))).toBe(false);

    // From Antigravity, that name is the gateway's tool: answered.
    const saved = runners.antigravity;
    runners.antigravity = { ...runners.claude, provider: 'antigravity' };
    try {
      conv.agents = [{ ...agents[0]!, provider: 'antigravity' }];
      store.saveMeta(conv);
      settings.tools.update({ relayTools: { mail: ['antigravity'] } });
      const asked: boolean[] = [];
      fake.inTurn = async (_name, o) => void asked.push((await o.requestApproval!({ kind: 'other', tool: 'mcp_relay_mail_send' })).allow);
      await orchestrator.send(conv.id, 'third');
      await finish(conv.id);
      expect(asked).toEqual([true]);
    } finally {
      runners.antigravity = saved;
    }
  });

  it("puts a send call's card in the reply, keeps the chat waiting for the user, and sends it on their Send", () =>
    withLang('en', async () => {
      const { grants, sent } = fakeGateway();
      settings.tools.update({ relayTools: { mail: ['claude'] } });
      const conv = solo();
      const items: OutboxItem[] = [];
      fake.inTurn = async () => {
        const ctx = grants.at(-1)!.ctx;
        const preview = { fields: [{ label: 'To', value: 'bob@example.com' }], body: 'Hi Bob' };
        items.push(
          ctx.toOutbox!({ tool: 'mail_send', title: 'Mail to bob@example.com', preview, args: { to: 'bob@example.com', body: 'Hi Bob' } }),
        );
        // The same call again (a run tried again, say) is the item already waiting, with no second card.
        items.push(
          ctx.toOutbox!({ tool: 'mail_send', title: 'Mail to bob@example.com', preview, args: { body: 'Hi Bob', to: 'bob@example.com' } }),
        );
      };
      await orchestrator.send(conv.id, 'mail Bob');
      await finish(conv.id);
      expect(items[0]!.id).toBe(items[1]!.id);
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      expect(reply.parts.filter((p) => p.type === 'outbox')).toEqual([
        {
          type: 'outbox',
          id: items[0]!.id,
          tool: 'mail_send',
          title: 'Mail to bob@example.com',
          preview: { fields: [{ label: 'To', value: 'bob@example.com' }], body: 'Hi Bob' },
          status: 'pending',
        },
      ]);
      expect(orchestrator.isWaiting(conv.id)).toBe(true);
      expect(sent).toEqual([]);

      const done = await orchestrator.answerOutbox(conv.id, items[0]!.id, 'send');
      expect(done).toMatchObject({ status: 'sent', result: 'accepted by the server' });
      expect(sent).toEqual([{ to: 'bob@example.com', body: 'Hi Bob' }]);
      expect(reply.parts.find((p) => p.type === 'outbox')).toMatchObject({ status: 'sent', result: 'accepted by the server' });
      expect(textOf(conv.messages.at(-1)!)).toBe('Sent "Mail to bob@example.com": accepted by the server');
      expect(orchestrator.isWaiting(conv.id)).toBe(false);
      await expect(orchestrator.answerOutbox(conv.id, items[0]!.id, 'send')).rejects.toMatchObject({ status: 409 });
      await expect(orchestrator.answerOutbox('missing', items[0]!.id, 'send')).rejects.toMatchObject({ status: 404 });
    }));

  it("shows a hand-over's card in the reply, keeps the chat waiting while the user has the browser, and ends it with the turn", () =>
    withLang('en', async () => {
      const { grants } = fakeGateway();
      settings.tools.update({ relayTools: { browser: ['claude'] } });
      const conv = solo();
      const waiting: boolean[] = [];
      fake.inTurn = async () => {
        const ctx = grants.at(-1)!.ctx;
        const card = ctx.handoverCard!({
          type: 'handover',
          id: 'h1',
          reason: 'Sign in to the dashboard',
          modes: ['screencast'],
          status: 'pending',
          deadline: 1000,
        });
        waiting.push(orchestrator.isWaiting(conv.id));
        card.update({ status: 'active', mode: 'screencast', deadline: 2000 });
        waiting.push(orchestrator.isWaiting(conv.id));
        card.update({ status: 'done', note: 'Signed in', deadline: undefined });
        waiting.push(orchestrator.isWaiting(conv.id));
        // A second one, which the turn ends before the user takes it.
        ctx.handoverCard!({ type: 'handover', id: 'h2', reason: 'Again', modes: ['screencast'], status: 'pending', deadline: 3000 });
        waiting.push(orchestrator.isWaiting(conv.id));
      };
      await orchestrator.send(conv.id, 'sign me in');
      await finish(conv.id);
      expect(waiting).toEqual([true, true, false, true]);
      expect(orchestrator.isWaiting(conv.id)).toBe(false);
      const reply = conv.messages.find((m) => m.author.kind === 'agent')!;
      expect(reply.parts.filter((p) => p.type === 'handover')).toEqual([
        {
          type: 'handover',
          id: 'h1',
          reason: 'Sign in to the dashboard',
          modes: ['screencast'],
          status: 'done',
          mode: 'screencast',
          note: 'Signed in',
        },
        { type: 'handover', id: 'h2', reason: 'Again', modes: ['screencast'], status: 'expired', ended: 'turn' },
      ]);
      expect(
        store
          .get(conv.id)!
          .messages.find((m) => m.id === reply.id)!
          .parts.filter((p) => p.type === 'handover'),
      ).toHaveLength(2);

      // A run a schedule started, nobody watching: no card can be shown (the tool refuses).
      conv.schedule = {
        text: 'check the dashboard',
        repeat: { kind: 'interval', hours: 1 },
        timeZone: 'UTC',
        lang: 'en',
        enabled: true,
        approvals: 'deny',
        missed: 'skip',
        newChat: false,
        updatedAt: 0,
      };
      store.saveSchedule(conv);
      fake.inTurn = async () => undefined;
      await orchestrator.sendScheduled(conv.id);
      await finish(conv.id);
      expect(grants.at(-1)!.ctx).toMatchObject({ unattended: true });
      expect(grants.at(-1)!.ctx.handoverCard).toBeUndefined();
    }));

  /** A conversation whose reply left a mail waiting in the outbox. */
  const waitingMail = async () => {
    const { grants, sent } = fakeGateway();
    settings.tools.update({ relayTools: { mail: ['claude'] } });
    const conv = solo();
    const items: OutboxItem[] = [];
    fake.inTurn = async () => {
      const preview = { fields: [{ label: 'To', value: 'bob@example.com' }] };
      items.push(grants.at(-1)!.ctx.toOutbox!({ tool: 'mail_send', title: 'Mail to Bob', preview, args: { to: 'bob@example.com' } }));
    };
    await orchestrator.send(conv.id, 'mail Bob');
    await finish(conv.id);
    return { conv, items, sent, reply: conv.messages.find((m) => m.author.kind === 'agent')! };
  };

  it('discards what a reply had waiting when the reply is taken back, so the reply that comes again asks anew', () =>
    withLang('en', async () => {
      const { conv, items, reply } = await waitingMail();
      expect(orchestrator.outbox!.waiting(conv.id)).toBe(1);
      await orchestrator.retry(conv.id, reply.id);
      await finish(conv.id);
      expect(orchestrator.outbox!.get(items[0]!.id)).toMatchObject({
        status: 'discarded',
        result: 'The reply that asked for it was taken back, so it was not sent.',
      });
      // The same call from the reply that came again: a new item, with its card.
      expect(items[1]!.id).not.toBe(items[0]!.id);
      const again = conv.messages.find((m) => m.author.kind === 'agent')!;
      expect(again.id).not.toBe(reply.id);
      expect(again.parts.filter((p) => p.type === 'outbox')).toMatchObject([{ id: items[1]!.id, status: 'pending' }]);
      expect(orchestrator.outbox!.waiting(conv.id)).toBe(1);
    }));

  it('copies no waiting card into a branch, whose item stays with the conversation it came from', async () => {
    const { conv, items, reply } = await waitingMail();
    const branch = await orchestrator.branch(conv.id, reply.id);
    const copied = branch.messages.find((m) => m.author.kind === 'agent')!;
    expect(copied.parts.some((p) => p.type === 'outbox')).toBe(false);
    expect(orchestrator.isWaiting(branch.id)).toBe(false);
    expect(reply.parts.find((p) => p.type === 'outbox')).toMatchObject({ id: items[0]!.id, status: 'pending' });
    expect(orchestrator.isWaiting(conv.id)).toBe(true);
  });

  it('brings the card of an item a stop of the server cut off while sending up to date at the next start', () =>
    withLang('en', async () => {
      const { conv, items, reply, sent } = await waitingMail();
      db.prepare("UPDATE outbox SET status = 'sending' WHERE id = ?").run(items[0]!.id);
      // The next start: the item is marked failed, and its card says so.
      orchestrator.outbox = new Outbox(db);
      orchestrator.reconcileOutbox();
      expect(reply.parts.find((p) => p.type === 'outbox')).toMatchObject({ status: 'failed', result: expect.stringMatching(/not known/) });
      expect(
        store
          .get(conv.id)!
          .messages.find((m) => m.id === reply.id)!
          .parts.find((p) => p.type === 'outbox'),
      ).toMatchObject({ status: 'failed' });
      await expect(orchestrator.answerOutbox(conv.id, items[0]!.id, 'send')).rejects.toMatchObject({ status: 409 });
      expect(sent).toEqual([]);
    }));

  it("ends a turn's calls with its turn, however the turn ends, while the run goes on", async () => {
    const { grants } = fakeGateway();
    settings.tools.update({ relayTools: { browser: ['claude'] } });
    const conv = conversation({ mode: 'roundtable', permission: 'edit' }); // Alice, then Bob
    // Alice's CLI times out, which stops nothing: the run goes on with Bob.
    fake.fail = (name) => (name === 'Alice' ? new AgentRunError('Timed out') : undefined);
    let bob!: () => void;
    fake.gates.Bob = new Promise((r) => (bob = r));
    await orchestrator.send(conv.id, 'look it up');
    await vi.waitFor(() => expect(grants.map((g) => g.ctx.agentName)).toEqual(['Alice', 'Bob']));
    expect(orchestrator.isRunning(conv.id)).toBe(true);
    // A page Alice's call was still opening lets go of the browser, for Bob's calls.
    expect(grants[0]!.ctx.signal.aborted).toBe(true);
    expect(grants[1]!.ctx.signal.aborted).toBe(false);
    bob();
    await finish(conv.id);
    expect(grants[1]!.ctx.signal.aborted).toBe(true); // a turn that ends well too
    expect(conv.messages.find((m) => m.agentName === 'Alice')!.error).toMatch(/Timed out/);
  });

  it("adds what RLM's sub-model spent through a CLI to the reply's tokens and cost, where the member's CLI reports its own", async () => {
    const { grants } = fakeGateway();
    settings.tools.update({ relayTools: { browser: ['claude'] } });
    const conv = solo();
    // Two questions of the member's `llm_query()` through Claude Code, each with its cost.
    fake.inTurn = async () => {
      grants.at(-1)!.ctx.usage?.({ inputTokens: 700, outputTokens: 20, costUsd: 0.0002 });
      grants.at(-1)!.ctx.usage?.({ inputTokens: 300, outputTokens: 5, costUsd: 0.0001 });
    };
    fake.runUsage = { costUsd: 0.5, inputTokens: 1000, outputTokens: 100 };
    await orchestrator.send(conv.id, 'read it in parts');
    await finish(conv.id);
    const reply = conv.messages.at(-1)!;
    expect(reply.meta).toMatchObject({ inputTokens: 2000, outputTokens: 125 });
    expect(reply.meta!.costUsd).toBeCloseTo(0.5003, 6);
    // A member's CLI that reports no cost of its own: none shown, the sub-model's alone would read as the turn's.
    fake.runUsage = { inputTokens: 1000, outputTokens: 100 };
    await orchestrator.send(conv.id, 'again');
    await finish(conv.id);
    expect(conv.messages.at(-1)!.meta!.costUsd).toBeUndefined();
  });
});

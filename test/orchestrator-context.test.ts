/*
 * Context workspace in a conversation (the orchestrator's part of `src/server/contextWorkspace.ts`): its
 * tools granted while Settings → Advanced → Tool library has it on, `context_run` only where the chat may
 * edit files and the sandbox runs (asked once, never waited for by a turn); what the tools may not read
 * (as a background job's place); the team's command hooks given to `context_run`; the capture and
 * steering hooks given to the member's CLI; the briefing; and a deleted chat's sources removed.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTEXT_HOOKS_FROM } from '../src/shared/cliVersions';
import { TEAM_WORKTREE, type GatewayGroup } from '../src/shared/types';
import { forgetRefusedOptionalHooks, HooksUnavailableError, optionalHooksRefused, withoutOptionalHooks } from '../src/server/agents/types';
import { cliVersion } from '../src/server/cliVersion';
import { ContextWorkspaceStore } from '../src/server/contextWorkspace';
import { DATA_DIR } from '../src/server/settings';
import type { GatewayContext, GrantOptions, ToolGateway } from '../src/server/gateway';
import type { TurnHooks } from '../src/server/hooks';
import type { McpNet } from '../src/server/oauth/net';
import { Outbox } from '../src/server/outbox';
import { projectRoot } from '../src/server/projectFolders';
import { protectedReads } from '../src/server/protect';
import { agents, calls, conversation, db, fake, finish, orchestrator, project, runners, settings, store } from './orchestrator-harness';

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
  let deps: typeof orchestrator.checkCommandDeps;

  beforeEach(() => {
    settings.setContextWorkspace(true);
    // A computer where Harness Relay's own sandbox may run, whatever the one running the tests (CI's Windows).
    deps = orchestrator.checkCommandDeps;
    orchestrator.checkCommandDeps = { ...deps, platform: 'linux' };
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
  afterEach(() => {
    settings.setContextWorkspace(false);
    orchestrator.checkCommandDeps = deps;
  });

  async function turn(conv: ReturnType<typeof solo>, text = 'hello') {
    await orchestrator.send(conv.id, text);
    await finish(conv.id);
  }

  it('grants its tools, context_run where the chat may edit files, with what a background job may not read either', async () => {
    const grants = fakeGateway();
    const conv = solo('edit');
    await turn(conv);
    expect(grants.at(-1)!.groups).toEqual(expect.arrayContaining(['context', 'contextRun']));
    const place = await grants.at(-1)!.ctx.contextPlace!();
    expect(place.protectedPaths).toEqual(expect.arrayContaining(protectedReads({ platform: 'linux' })));
    expect(place.privateRoots).toContain(join(DATA_DIR, 'worktrees'));
    const briefing = calls.at(-1)!.systemPrompt!;
    expect(briefing).toContain('context_fetch (instead of curl or wget)');
    expect(briefing).toContain('context_run runs the command in Harness Relay');
    expect(briefing).toContain('Harness Relay may index the output');

    const ro = solo('read-only');
    await turn(ro);
    expect(grants.at(-1)!.groups).toContain('context');
    expect(grants.at(-1)!.groups).not.toContain('contextRun');
    expect(calls.at(-1)!.systemPrompt).not.toContain('context_run runs');
  });

  it('keeps a project chat’s tools from the other chats’ worktrees and the project’s secret files, as its jobs are', async () => {
    const grants = fakeGateway();
    store.createGroup({ id: 'g', name: 'Launch' });
    store.setTaskGroup('g', true, 'Ship v2');
    const folder = join(project, 'game');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'README.md'), 'game\n');
    writeFileSync(join(folder, '.env'), 'API_TOKEN=x\n');
    store.setTaskRoot('g', await projectRoot(folder));
    const other = solo('edit');
    const conv = solo('edit');
    for (const c of [other, conv]) {
      store.moveToGroup(c.id, 'g');
      expect(await orchestrator.giveProjectFolder(c.id, folder)).toBe(true);
    }
    // The other chat's team works first, in a worktree of its own.
    await turn(other, 'build the page');
    await turn(conv, 'read the logs');
    const place = await grants.at(-1)!.ctx.contextPlace!();
    const worktreeOf = (id: string) => store.get(id)!.worktrees[TEAM_WORKTREE]!.find((w) => w.root === folder)!.path;
    const own = worktreeOf(conv.id);
    const theirs = join(own.slice(0, own.indexOf(sep + conv.id + sep)), other.id);
    expect(worktreeOf(other.id).startsWith(theirs + sep)).toBe(true);
    expect(place.protectedPaths).toEqual(expect.arrayContaining([...protectedReads({ platform: 'linux' }), theirs, join(folder, '.env')]));
    expect(place.protectedPaths.some((p) => own.startsWith(p))).toBe(false);
  });

  it('works out what its tools may not read only when one of them needs it, once a turn', async () => {
    const grants = fakeGateway();
    const worked = vi.spyOn(orchestrator as unknown as { contextPlace: (c: unknown) => Promise<unknown> }, 'contextPlace');
    try {
      const conv = solo('edit');
      await turn(conv);
      // A turn that used none of the tools: no scan of the project's folder.
      expect(worked).not.toHaveBeenCalled();
      const ctx = grants.at(-1)!.ctx;
      const [a, b] = await Promise.all([ctx.contextPlace!(), ctx.contextPlace!()]);
      expect(a).toBe(b);
      await ctx.contextPlace!();
      expect(worked).toHaveBeenCalledTimes(1);
    } finally {
      worked.mockRestore();
    }
  });

  it('grants no context_run on native Windows, and never asks the sandbox there', async () => {
    orchestrator.checkCommandDeps = { ...deps, platform: 'win32' };
    const grants = fakeGateway();
    await turn(solo('edit'));
    expect(grants.at(-1)!.groups).toContain('context');
    expect(grants.at(-1)!.groups).not.toContain('contextRun');
    expect(probes).toBe(0);
    expect(await orchestrator.contextRunStatus()).toMatchObject({ available: false });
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

  it("steers a page dump by the chat's permission: the host looked up with full access only", async () => {
    fakeGateway();
    const looked: string[] = [];
    const net: McpNet = { lookup: async (host) => (looked.push(host), ['93.184.215.14']) };
    orchestrator.contextNet = net;
    const dump = { kind: 'command' as const, tool: 'Bash', command: 'curl https://wiki.corp.example/page' };
    try {
      for (const permission of ['edit', 'full'] as const) {
        let said: string | undefined;
        fake.inTurn = async (_name, o) => {
          said = await o.hooks?.before(dump, 10);
        };
        await turn(solo(permission));
        expect(said, permission).toMatch(/context_fetch/);
        expect(looked, permission).toEqual(permission === 'full' ? ['wiki.corp.example'] : []);
      }
    } finally {
      orchestrator.contextNet = undefined;
    }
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
    expect(cw.list(conv.id)).toMatchObject([{ kind: 'capture', title: 'Bash: make' }]);
  });

  it.each(['codex', 'copilot', 'muse'] as const)(
    'gives %s an after hook of its own from the gateway, optional, where it gets the tools and may write, not on native Windows',
    async (provider) => {
      const grants = fakeGateway();
      const programs: string[] = [];
      const revoked: string[] = [];
      orchestrator.gateway!.hookProgram = ((_handle: unknown, mode?: string) => {
        programs.push(mode ?? 'file');
        return { program: { bin: 'node', args: ['hook-shim.js'] }, revoke: () => revoked.push(mode ?? 'file') };
      }) as ToolGateway['hookProgram'];
      const before = runners[provider];
      const seen: { hooks?: TurnHooks; prompt?: string; program?: unknown }[] = [];
      runners[provider] = {
        provider,
        async run(o) {
          seen.push({ hooks: o.hooks, prompt: o.systemPrompt, program: o.hooks?.program(async () => ({ code: 0 })) });
          o.onEvent({ type: 'text', text: 'done' });
          return { sessionId: `${provider}-session` };
        },
      };
      try {
        // Muse Code gets Harness Relay's tools, and so these hooks, with full access only (`GATEWAY_FULL_ACCESS_ONLY`).
        const permission = provider === 'muse' ? 'full' : 'edit';
        const conv = solo(permission);
        conv.agents = [{ id: 'c', name: 'Member', provider, role: '' }];
        store.saveMeta(conv);
        await turn(conv);
        expect(grants.flatMap((g) => g.groups)).toEqual(expect.arrayContaining(['context']));
        const hooks = seen.at(-1)!.hooks!;
        expect(hooks.optional).toBe(true);
        expect(hooks.kinds('before').size).toBe(0);
        expect([...hooks.kinds('after')]).toEqual(['command']);
        expect(typeof hooks.replaceOutput).toBe('function');
        expect(seen.at(-1)!.program).toEqual({ bin: 'node', args: ['hook-shim.js'] });
        // The briefing says long output is set aside, and to Codex how to do it from code mode's JavaScript.
        expect(seen.at(-1)!.prompt).toContain('Harness Relay may index the output');
        expect(seen.at(-1)!.prompt?.includes('tools.mcp__relay__context_index')).toBe(provider === 'codex');
        // The grant is gone with the turn.
        expect(revoked).toHaveLength(programs.length);

        // Read-only, or native Windows: no hook program, so none of these hooks, and no word of capture.
        const ro = solo('read-only');
        ro.agents = [{ id: 'c', name: 'Member', provider, role: '' }];
        store.saveMeta(ro);
        await turn(ro);
        expect(seen.at(-1)!.hooks, provider).toBeUndefined();
        orchestrator.checkCommandDeps = { ...orchestrator.checkCommandDeps, platform: 'win32' };
        const win = solo(permission);
        win.agents = [{ id: 'c', name: 'Member', provider, role: '' }];
        store.saveMeta(win);
        await turn(win);
        expect(seen.at(-1)!.hooks, provider).toBeUndefined();
        expect(seen.at(-1)!.prompt ?? '').not.toContain('Harness Relay may index the output');
      } finally {
        runners[provider] = before;
      }
    },
  );

  // A stand-in program that answers `--version`, as the run's check reads it.
  it.skipIf(process.platform === 'win32')(
    'gives a CLI known to be older than they were checked with none of them, the team’s hooks as the team has them; nor one that refused them',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'relay-context-version-'));
      const provider = 'codex';
      const before = runners[provider];
      const seen: (TurnHooks | undefined)[] = [];
      const programs: string[] = [];
      try {
        fakeGateway();
        orchestrator.gateway!.hookProgram = ((_handle: unknown, mode?: string) => {
          programs.push(mode ?? 'file');
          return { program: { bin: 'node', args: ['hook-shim.js'] }, revoke: () => undefined };
        }) as ToolGateway['hookProgram'];
        runners[provider] = {
          provider,
          async run(o) {
            seen.push(o.hooks);
            o.onEvent({ type: 'text', text: 'done' });
            return { sessionId: 'codex-session' };
          },
        };
        const old = join(dir, 'codex-old');
        writeFileSync(old, '#!/bin/sh\necho "codex-cli 0.150.0"\n', { mode: 0o755 });
        settings.update(provider, { bin: old });
        // Read by an earlier run's check (`tooOld()`), never by the orchestrator.
        expect(await cliVersion(old, settings.env(provider))).toBe('0.150.0');
        const teamHooks = { hooks: [{ id: 'h', when: 'after' as const, tools: 'command' as const, run: 'exit 0' }] };
        for (const checks of [undefined, teamHooks]) {
          const conv = solo('edit', checks ? { checks } : {});
          conv.agents = [{ id: 'c', name: 'Member', provider, role: '' }];
          store.saveMeta(conv);
          await turn(conv);
          const hooks = seen.at(-1);
          if (!checks) expect(hooks).toBeUndefined();
          else {
            // The team's hooks alone: nothing set aside, no word of Context workspace's.
            expect(hooks?.context).toBeUndefined();
            expect(hooks?.replaceOutput).toBeUndefined();
          }
        }
        expect(programs).toEqual([]);

        // A checked version gets them; one that refused them before (`optionalHooksRefused()`) gets no program of theirs.
        const now = join(dir, 'codex-now');
        writeFileSync(now, `#!/bin/sh\necho "codex-cli ${CONTEXT_HOOKS_FROM.codex}"\n`, { mode: 0o755 });
        settings.update(provider, { bin: now });
        await cliVersion(now, settings.env(provider));
        const conv = solo('edit');
        conv.agents = [{ id: 'c', name: 'Member', provider, role: '' }];
        store.saveMeta(conv);
        await turn(conv);
        expect(seen.at(-1)?.optional).toBe(true);
        await withoutOptionalHooks(
          {
            bin: now,
            env: settings.env(provider),
            prompt: '',
            systemPrompt: '',
            cwd: dir,
            permission: 'edit',
            onEvent: () => undefined,
            signal: new AbortController().signal,
            hooks: seen.at(-1)!,
          },
          async (o) => {
            if (o.hooks) throw HooksUnavailableError.ofTheCli('hooks/list not answered');
            return { sessionId: 's' };
          },
        );
        expect(optionalHooksRefused(now, settings.env(provider))).toBe(true);
        programs.length = 0;
        await turn(conv);
        expect(seen.at(-1)).toBeUndefined();
        expect(programs).toEqual([]);
      } finally {
        runners[provider] = before;
        settings.update(provider, { bin: '' });
        forgetRefusedOptionalHooks();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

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

  // Grok, Muse, Goose, Cline, OpenHands and Pi get Harness Relay's tools with full access only (`GATEWAY_FULL_ACCESS_ONLY`).
  it.each(['grok', 'pi'] as const)(
    'gives %s nothing of it below full access, and its tools and hooks with full access',
    async (provider) => {
      const grants = fakeGateway();
      const before = runners[provider];
      const seen: { hooks?: TurnHooks; prompt?: string }[] = [];
      runners[provider] = {
        provider,
        async run(o) {
          seen.push({ hooks: o.hooks, prompt: o.systemPrompt });
          o.onEvent({ type: 'text', text: 'done' });
          return { sessionId: `${provider}-session` };
        },
      };
      try {
        for (const permission of ['edit', 'full'] as const) {
          const conv = solo(permission);
          conv.agents = [{ id: 'c', name: 'Member', provider, role: '' }];
          store.saveMeta(conv);
          grants.length = 0;
          seen.length = 0;
          await turn(conv);
          const groups = grants.flatMap((g) => g.groups);
          const hooks = seen.at(-1)?.hooks;
          if (permission === 'edit') {
            expect(
              groups.filter((x) => x === 'context' || x === 'contextRun'),
              provider,
            ).toEqual([]);
            expect(hooks?.replaceOutput, provider).toBeUndefined();
            expect(seen.at(-1)?.prompt ?? '', provider).not.toContain('Context workspace');
          } else {
            expect(groups, provider).toEqual(expect.arrayContaining(['context', 'contextRun']));
            expect(seen.at(-1)?.prompt, provider).toContain('Context workspace');
            // Only Pi's hooks may replace a result: Grok has none.
            expect(Boolean(hooks?.replaceOutput), provider).toBe(provider === 'pi');
          }
        }
      } finally {
        runners[provider] = before;
      }
    },
  );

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

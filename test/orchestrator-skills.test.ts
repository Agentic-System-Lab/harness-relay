import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NativeProbe } from '../src/server/native';
import { branchPause } from '../src/server/orchestrator';
import { DOCTOR_SKILL } from '../src/shared/types';
import {
  Hub,
  Orchestrator,
  agentMessages,
  calls,
  conversation,
  fake,
  finish,
  orchestrator,
  project,
  root,
  setOrchestrator,
  settings,
  store,
} from './orchestrator-harness';

/** What the fake claude CLI says it loads by itself: two skills, one left out of Harness Relay's runs. */
function probe(over: Partial<NativeProbe> = {}): NativeProbe {
  return {
    provider: 'claude',
    cwd: project,
    skills: [
      { name: 'pdf', description: 'Read and fill in PDF forms.' },
      { name: 'secret-skill', description: 'Left out.', leftOut: true },
    ],
    mcpServers: [{ name: 'github', status: 'connected', tools: [{ name: 'create_issue' }, { name: 'list_prs' }] }],
    memory: [{ path: join(project, 'CLAUDE.md'), kind: 'instructions' }],
    hooks: [{ event: 'PreToolUse', matcher: 'Bash', source: 'user' }],
    memoryFromFiles: true,
    nativeOff: [],
    nativeItems: {},
    asRun: false,
    problems: [],
    checkedAt: 0,
    ...over,
  };
}

/** The folders the planner's context was asked with: none, so that it asks no CLI what it loads there. */
const contextAsked: unknown[][] = [];

/** An orchestrator whose planner also says what the fake CLI loads by itself (`PlannerSource.native`). */
function withNative(answer: () => NativeProbe = () => probe()) {
  contextAsked.length = 0;
  setOrchestrator(
    new Orchestrator(store, new Hub(), settings, {
      context: async (...args) => {
        contextAsked.push(args);
        return { available: ['claude'], catalog: [], presets: store.listPresets() };
      },
      native: async () => answer(),
    }),
  );
}

/** Sends `/harness-relay-doctor …` with the doctor picked for the member `agentId`. */
const sendDoctor = (convId: string, agentId: string, text = `/${DOCTOR_SKILL}`) =>
  orchestrator.send(convId, text, undefined, false, undefined, { skill: { name: DOCTOR_SKILL, source: 'builtin', agentId } });

describe('skills picked with /', () => {
  it("lists each member's skills, the built-in doctor first, then the library's, then the CLI's own as runs leave them", async () => {
    withNative();
    const skillDir = join(root, `skills-${Math.random().toString(36).slice(2)}`, 'release-notes');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes.\n---\nSteps.');
    settings.tools.update({ skills: [{ path: skillDir, providers: ['claude'] }] });
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'edit' });
    const menu = await orchestrator.skillMenu(conv.id);
    expect(menu.groups.map((g) => g.name)).toEqual(['Alice', 'Bob']);
    expect(menu.groups[0]!.skills.map((s) => [s.name, s.source])).toEqual([
      [DOCTOR_SKILL, 'builtin'],
      ['release-notes', 'library'],
      ['pdf', 'cli'],
    ]);
    expect(menu.groups[0]!.skills[0]!.description).toMatch(/token/);
  });

  it('lists none of the CLI’s own when its runs leave out its skills, and says when it could not be asked', async () => {
    withNative(() => probe({ nativeOff: ['skills'] }));
    const conv = conversation({ mode: 'roundtable', rounds: 1 });
    expect((await orchestrator.skillMenu(conv.id)).groups[0]!.skills.map((s) => s.name)).toEqual([DOCTOR_SKILL]);
    withNative(() => probe({ skills: [], mcpServers: [], problems: [{ kind: 'timeout' }] }));
    expect((await orchestrator.skillMenu(conv.id)).groups[0]!.unknown).toBe('late');
  });

  it('sends the doctor to the member picked alone, with the instructions and report in its turn only', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    await orchestrator.send(conv.id, `/${DOCTOR_SKILL} 幫我瘦身`, undefined, false, undefined, {
      skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: 'b' },
    });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    const prompt = calls[0]!.prompt;
    expect(prompt).toContain(`built-in skill "${DOCTOR_SKILL}"`);
    expect(prompt).toContain('<doctor_report>');
    expect(prompt).toContain('#/settings/claude');
    expect(prompt).toMatch(/Its own MCP servers \(1, 2 tools/);
    expect(prompt).toContain('<steps>');
    expect(prompt).toContain(`skill="${DOCTOR_SKILL}" for="@Bob"`);
    const question = conv.messages.find((m) => m.author.kind === 'user')!;
    expect(question.parts[0]).toMatchObject({
      type: 'text',
      skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: 'b', agentName: 'Bob' },
    });
    // Kept with the message.
    expect(store.get(conv.id)!.messages[0]!.parts[0]).toMatchObject({ skill: { name: DOCTOR_SKILL, agentName: 'Bob' } });

    // The next question goes to the team as usual: Alice reads it as Bob's, and is told nothing of the skill.
    calls.length = 0;
    await orchestrator.send(conv.id, 'Thanks, both of you.');
    await finish(conv.id);
    const alice = calls.find((c) => c.name === 'Alice')!;
    expect(alice.prompt).toContain(`skill="${DOCTOR_SKILL}" for="@Bob"`);
    expect(alice.prompt).not.toContain('<doctor_report>');
  });

  it('in relay mode, keeps the member picked alone: no handoff, also once it has had the user’s answer', async () => {
    withNative();
    const conv = conversation({ mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only' });
    let turns = 0;
    fake.reply = (name) =>
      name === 'Alice' ? (++turns === 1 ? '@Bob could check this. Which area first?\n\n[ASK_USER]' : '@Bob, over to you.') : undefined;
    await orchestrator.send(conv.id, `/${DOCTOR_SKILL}`, undefined, false, undefined, {
      skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: 'a' },
    });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
    expect(calls[0]!.prompt).toContain('The user asked you alone');
    expect(calls[0]!.prompt).not.toContain('Mention a teammate to hand off');
    // It asked: the team waits for that member alone, Bob left out of the rest.
    expect(conv.pause).toMatchObject({ direct: true, askers: ['a'], rest: [] });
    expect(store.get(conv.id)!.pause).toMatchObject({ direct: true });

    // The answer's run is the same member's alone: it hands off to nobody.
    await orchestrator.send(conv.id, 'Start with the MCP servers.');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Alice']);
    expect(calls[1]!.prompt).toContain('The user asked you alone');
    expect(calls[1]!.prompt).toContain('You asked the user a question');
    expect(agentMessages(conv).map((m) => (m.author.kind === 'agent' ? m.author.agentId : ''))).toEqual(['a', 'a']);
    expect(conv.pause).toBeUndefined();
    // A branch from the reply that asked waits for that member alone too.
    const asked = conv.messages.findIndex((m) => m.author.kind === 'agent');
    expect(branchPause(conv, asked)).toMatchObject({ direct: true, askers: ['a'], rest: [], participants: ['a'] });

    // The next question, with no skill, goes to the relay as usual: Alice hands off to Bob.
    await orchestrator.send(conv.id, '@Alice what next?');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Alice', 'Alice', 'Bob']);
  });

  it("points the member at a library skill's SKILL.md, and at its own CLI's skill by name", async () => {
    withNative();
    const skillDir = join(root, `skills-${Math.random().toString(36).slice(2)}`, 'release-notes');
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: release-notes\ndescription: Write release notes.\n---\nSteps.');
    settings.tools.update({ skills: [{ path: skillDir, providers: ['claude'] }] });
    const conv = conversation({ mode: 'parallel', rounds: 1, permission: 'read-only' });
    await orchestrator.send(conv.id, '/release-notes v2', undefined, false, undefined, {
      skill: { name: 'release-notes', source: 'library', agentId: 'a' },
    });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
    expect(calls[0]!.prompt).toContain(
      `The user picked the skill "release-notes" for this message: read its SKILL.md (${join(skillDir, 'SKILL.md')})`,
    );
    calls.length = 0;
    await orchestrator.send(conv.id, '/pdf form.pdf', undefined, false, undefined, { skill: { name: 'pdf', source: 'cli', agentId: 'b' } });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(calls[0]!.prompt).toContain('The user picked your own skill "pdf" for this message');
  });

  it('refuses a skill the member does not have now, and one sent while the team replies, queueing nothing', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    await expect(
      orchestrator.send(conv.id, '/secret-skill', undefined, false, undefined, {
        skill: { name: 'secret-skill', source: 'cli', agentId: 'a' },
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      orchestrator.send(conv.id, '/x', undefined, false, undefined, {
        skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: 'nobody' },
      }),
    ).rejects.toMatchObject({ status: 409 });
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    try {
      await orchestrator.send(conv.id, 'Start.');
      await expect(
        orchestrator.send(conv.id, '/doctor', undefined, false, undefined, {
          skill: { name: DOCTOR_SKILL, source: 'builtin', agentId: 'a' },
        }),
      ).rejects.toMatchObject({ status: 409 });
      expect(conv.queue ?? []).toHaveLength(0);
    } finally {
      release();
      await finish(conv.id);
    }
  });

  it('in a chat with no team yet, makes the CLI its member and designs no team', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoTeam: true });
    conv.agents = [];
    store.saveMeta(conv);
    const menu = await orchestrator.skillMenu(conv.id);
    // The member a skill there would get, with its CLI's own skills as its runs leave them: what the server
    // accepts once picked (`resolveSkill()`), never a skill it would refuse.
    expect(menu.groups).toEqual([
      expect.objectContaining({
        provider: 'claude',
        name: 'Claude Code',
        skills: [expect.objectContaining({ name: DOCTOR_SKILL }), expect.objectContaining({ name: 'pdf', source: 'cli' })],
      }),
    ]);
    expect(menu.groups[0]!.agentId).toBeUndefined();
    // Which CLIs the lead agent could choose: the planner asked without a folder, so no CLI is asked what it loads.
    expect(contextAsked.length).toBeGreaterThan(0);
    expect(contextAsked.every((args) => args.length === 0)).toBe(true);
    await orchestrator.send(conv.id, `/${DOCTOR_SKILL}`, undefined, false, undefined, {
      skill: { name: DOCTOR_SKILL, source: 'builtin', provider: 'claude' },
    });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).not.toContain('lead');
    expect(conv.agents).toHaveLength(1);
    expect(conv.agents[0]).toMatchObject({
      provider: 'claude',
      name: 'Claude',
      role: '你是這個對話唯一的成員，負責回答使用者在這裡提出的要求。',
    });
    expect(agentMessages(conv)).toHaveLength(1);
    expect(calls.at(-1)!.prompt).toContain('<doctor_report>');
    expect(contextAsked.every((args) => args.length === 0)).toBe(true);
  });

  it('in a chat with no team yet, takes a skill of the CLI the menu listed', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoTeam: true });
    conv.agents = [];
    store.saveMeta(conv);
    await orchestrator.send(conv.id, '/pdf form.pdf', undefined, false, undefined, {
      skill: { name: 'pdf', source: 'cli', provider: 'claude' },
    });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Claude']);
    expect(calls[0]!.prompt).toContain('The user picked your own skill "pdf" for this message');
  });

  it('refuses a skill while the team waits for an answer, messages wait, or with another recipient, an answer or an interrupt', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    const skill = { name: DOCTOR_SKILL, source: 'builtin' as const, agentId: 'a' };
    const refused = (opts: Parameters<typeof orchestrator.send>[5], interrupt = false) =>
      expect(orchestrator.send(conv.id, `/${DOCTOR_SKILL}`, undefined, interrupt, undefined, { ...opts, skill })).rejects.toMatchObject({
        status: 409,
      });
    await refused({ followUp: 'team' });
    await refused({ answers: 'a' });
    await refused({ only: [conv.agents[1]!] });
    await refused({}, true);
    // A member waits for the user's answer.
    conv.pause = { mode: 'roundtable', askers: ['a'], rest: [], participants: ['a', 'b'], round: 1, rounds: 1 };
    await refused({});
    conv.pause = undefined;
    // Messages wait in the queue.
    conv.queue = [
      { id: 'q', author: { kind: 'user' }, createdAt: 0, status: 'done', queued: true, parts: [{ type: 'text', text: 'later' }] },
    ];
    await refused({});
    conv.queue = undefined;
    // Nothing was sent, queued or posted by any of them.
    expect(conv.messages).toHaveLength(0);
    expect(calls).toHaveLength(0);
    // Without any of those, it goes.
    await sendDoctor(conv.id, 'a');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
  });

  it('answers once, whatever the rounds and the mode', async () => {
    withNative();
    for (const mode of ['roundtable', 'parallel', 'relay'] as const) {
      calls.length = 0;
      const conv = conversation({ mode, rounds: 3, maxHops: 5, permission: 'read-only' });
      fake.reply = () => '@Bob, your turn.';
      await sendDoctor(conv.id, 'a');
      await finish(conv.id);
      expect(calls.map((c) => c.name)).toEqual(['Alice']);
      expect(agentMessages(conv)).toHaveLength(1);
    }
  });

  it('edited, keeps the skill while its /name stays: to its member alone again; taken out, an ordinary message', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 2, permission: 'read-only' });
    await sendDoctor(conv.id, 'b', `/${DOCTOR_SKILL} trim`);
    await finish(conv.id);
    const sent = conv.messages.find((m) => m.author.kind === 'user')!;
    calls.length = 0;
    await orchestrator.resend(conv.id, sent.id, `/${DOCTOR_SKILL} trim the MCP servers first`);
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(calls[0]!.prompt).toContain('<doctor_report>');
    const edited = conv.messages.find((m) => m.author.kind === 'user')!;
    expect(edited.parts[0]).toMatchObject({
      text: `/${DOCTOR_SKILL} trim the MCP servers first`,
      skill: { name: DOCTOR_SKILL, agentId: 'b' },
    });

    calls.length = 0;
    await orchestrator.resend(conv.id, edited.id, 'What do you both think?');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob', 'Alice', 'Bob']);
    expect(conv.messages.find((m) => m.author.kind === 'user')!.parts[0]).not.toHaveProperty('skill');
    expect(calls.every((c) => !c.prompt.includes('<doctor_report>'))).toBe(true);
  });

  it('retried, a reply to a skill is its member’s alone again, with the skill, and hands off to nobody', async () => {
    withNative();
    const conv = conversation({ mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only' });
    fake.reply = (name) => (name === 'Alice' ? '@Bob, over to you.' : undefined);
    await sendDoctor(conv.id, 'a');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
    calls.length = 0;
    await orchestrator.retry(conv.id, agentMessages(conv)[0]!.id);
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
    expect(calls[0]!.prompt).toContain('The user asked you alone');
    expect(calls[0]!.prompt).toContain('<doctor_report>');
    expect(calls[0]!.prompt).not.toContain('Mention a teammate to hand off');
  });

  it('skipped while its member waits for an answer, the member goes on alone rather than the whole team', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 2, permission: 'read-only' });
    let turns = 0;
    fake.reply = (name) => (name === 'Alice' && ++turns === 1 ? 'Which area first?\n\n[ASK_USER]' : undefined);
    await sendDoctor(conv.id, 'a');
    await finish(conv.id);
    expect(conv.pause).toMatchObject({ direct: true, askers: ['a'] });
    calls.length = 0;
    await orchestrator.send(conv.id, '');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
    expect(calls[0]!.prompt).toContain('The user asked you alone');
    expect(calls[0]!.prompt).not.toContain('You asked the user a question');
  });

  it('tells a fresh session of a later run nothing of a skill picked before', async () => {
    withNative();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    await sendDoctor(conv.id, 'a');
    await finish(conv.id);
    // Alice's session is gone (another CLI or account): the next run gives her the history again.
    conv.agentState = {};
    calls.length = 0;
    await orchestrator.send(conv.id, '');
    await finish(conv.id);
    const alice = calls.find((c) => c.name === 'Alice')!;
    expect(alice.prompt).toContain(`skill="${DOCTOR_SKILL}" for="@Alice"`);
    expect(alice.prompt).not.toContain('<doctor_report>');
  });
});

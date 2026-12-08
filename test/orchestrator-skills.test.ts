import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { NativeProbe } from '../src/server/native';
import { branchPause, type ScheduledSend } from '../src/server/orchestrator';
import { DOCTOR_SKILL, type Conversation, type SkillUse } from '../src/shared/types';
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

/** Two skills in the tool library, `alpha` and `beta`, for Claude Code (or these CLIs): a message can pick both. */
function librarySkills(providers: ('claude' | 'codex')[] = ['claude']): void {
  const dir = join(root, `skills-${Math.random().toString(36).slice(2)}`);
  for (const name of ['alpha', 'beta']) {
    mkdirSync(join(dir, name), { recursive: true });
    writeFileSync(join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: The ${name} steps.\n---\nDo ${name}.`);
  }
  settings.tools.update({ skills: [{ path: dir, providers }] });
}

const told = (prompt: string, name: string) => prompt.includes(`The user picked the skill "${name}"`);

/** An automation of the chat that sends `text` with these skills, by hand only. */
function automation(conv: Conversation, text: string, skills: SkillUse[]): void {
  conv.schedule = {
    text,
    repeat: { kind: 'manual' },
    timeZone: 'UTC',
    lang: 'en',
    enabled: true,
    approvals: 'deny',
    missed: 'skip',
    newChat: false,
    updatedAt: 0,
    skills,
  };
  store.saveSchedule(conv);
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

  it('several skills for a team set by hand have the lead member design the team too; declined, each goes to the member it was picked for', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 2, permission: 'read-only' });
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    await orchestrator.send(conv.id, '/alpha /beta go', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', agentId: 'a' },
        { name: 'beta', source: 'library', agentId: 'b' },
      ],
    });
    await finish(conv.id);
    // The lead member alone so far: told the skills, each with the member it was picked from.
    expect(calls.map((c) => c.name)).toEqual(['lead']);
    expect(calls[0]!.prompt).toContain(
      "<skills>\n- alpha (claude) picked from @Alice's skills\n- beta (claude) picked from @Bob's skills\n</skills>",
    );
    const plan = conv.messages.find((m) => m.plan)!;
    expect(plan.plan).toMatchObject({ status: 'ready', awaitingConfirmation: true });
    // Its design waits for the user: declined, the team set by hand answers, each skill with its member.
    calls.length = 0;
    orchestrator.declinePlan(conv.id, plan.id);
    await finish(conv.id);
    expect(conv.agents.map((a) => a.id)).toEqual(['a', 'b']);
    expect(conv.settings.autoTeam).toBeFalsy();
    const alice = calls.filter((c) => c.name === 'Alice');
    const bob = calls.filter((c) => c.name === 'Bob');
    expect(alice).toHaveLength(2);
    expect(told(alice[0]!.prompt, 'alpha') && !told(alice[0]!.prompt, 'beta')).toBe(true);
    expect(told(bob[0]!.prompt, 'beta') && !told(bob[0]!.prompt, 'alpha')).toBe(true);
    // Told once, not again in the next round; the others see who uses which in the message itself.
    expect([alice[1]!, bob[1]!].some((c) => told(c.prompt, 'alpha') || told(c.prompt, 'beta'))).toBe(false);
    expect(bob[0]!.prompt).toContain('skills="alpha for @Alice, beta for @Bob"');
    const sent = conv.messages.find((m) => m.author.kind === 'user')!;
    expect(sent.parts[0]).toMatchObject({
      skills: [
        { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
        { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
      ],
    });
    expect(sent.parts[0]).not.toHaveProperty('skill');

    // Confirmed, each goes to the member the design named, though the user picked both from Alice's.
    calls.length = 0;
    await orchestrator.send(conv.id, '/alpha /beta again', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', agentId: 'a' },
        { name: 'beta', source: 'library', agentId: 'a' },
      ],
    });
    await finish(conv.id);
    const again = conv.messages.findLast((m) => m.plan)!;
    expect(again.id).not.toBe(plan.id);
    calls.length = 0;
    orchestrator.confirmPlan(conv.id, again.id);
    await finish(conv.id);
    expect(conv.settings.autoTeam).toBeFalsy();
    expect(told(calls.find((c) => c.name === 'Bob')!.prompt, 'alpha')).toBe(true);
    expect(told(calls.find((c) => c.name === 'Alice')!.prompt, 'beta')).toBe(true);
    expect(conv.messages.findLast((m) => m.author.kind === 'user')!.parts[0]).toMatchObject({
      skills: [
        { name: 'alpha', agentId: conv.agents.find((a) => a.name === 'Bob')!.id, agentName: 'Bob' },
        { name: 'beta', agentId: conv.agents.find((a) => a.name === 'Alice')!.id, agentName: 'Alice' },
      ],
    });
  });

  it('edited, a message of several skills: two still typed have the team designed again, one goes to the member that used it, none is an ordinary message', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoConfirm: true });
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    await orchestrator.send(conv.id, '/alpha /beta go', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', agentId: 'a' },
        { name: 'beta', source: 'library', agentId: 'b' },
      ],
    });
    await finish(conv.id);
    const member = (name: string) => conv.agents.find((a) => a.name === name)!;
    const sent = () => conv.messages.find((m) => m.author.kind === 'user')!;

    // Both still typed: several again, so the lead member designs the team again, each skill told to its member.
    calls.length = 0;
    await orchestrator.resend(conv.id, sent().id, '/alpha /beta go further');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['lead', 'Alice', 'Bob']);
    expect(told(calls[1]!.prompt, 'beta') && !told(calls[1]!.prompt, 'alpha')).toBe(true);
    expect(told(calls[2]!.prompt, 'alpha') && !told(calls[2]!.prompt, 'beta')).toBe(true);
    expect(sent().parts[0]).toMatchObject({
      text: '/alpha /beta go further',
      skills: [
        { name: 'alpha', agentId: member('Bob').id },
        { name: 'beta', agentId: member('Alice').id },
      ],
    });

    // One left: to the member that used it alone, with no design.
    calls.length = 0;
    await orchestrator.resend(conv.id, sent().id, '/alpha only this');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(told(calls[0]!.prompt, 'alpha')).toBe(true);
    expect(calls[0]!.prompt).toContain('The user asked you alone');
    expect(sent().parts[0]).toMatchObject({ skill: { name: 'alpha', agentId: member('Bob').id } });
    expect(sent().parts[0]).not.toHaveProperty('skills');

    // None left: an ordinary message to the whole team.
    calls.length = 0;
    await orchestrator.resend(conv.id, sent().id, 'no skill now');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
    expect(calls.some((c) => told(c.prompt, 'alpha') || told(c.prompt, 'beta'))).toBe(false);
    expect(sent().parts[0]).not.toHaveProperty('skill');
    expect(sent().parts[0]).not.toHaveProperty('skills');
    expect(conv.messages.filter((m) => m.plan)).toHaveLength(0);
  });

  it('edited, a skill of several whose member left is refused, changing nothing', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoConfirm: true });
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    await orchestrator.send(conv.id, '/alpha /beta go', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', agentId: 'a' },
        { name: 'beta', source: 'library', agentId: 'b' },
      ],
    });
    await finish(conv.id);
    conv.agents = conv.agents.filter((a) => a.name !== 'Bob');
    store.saveMeta(conv);
    const before = conv.messages.length;
    const sent = conv.messages.find((m) => m.author.kind === 'user')!;
    calls.length = 0;
    await expect(orchestrator.resend(conv.id, sent.id, '/alpha only this')).rejects.toMatchObject({ status: 409 });
    expect(calls).toHaveLength(0);
    expect(conv.messages).toHaveLength(before);
    expect(sent.parts[0]).toMatchObject({ text: '/alpha /beta go' });
  });

  it('retried, a reply in a run of several skills is told its member’s skill again, and the round’s others answer again too', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoConfirm: true });
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    await orchestrator.send(conv.id, '/alpha /beta go', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', agentId: 'a' },
        { name: 'beta', source: 'library', agentId: 'b' },
      ],
    });
    await finish(conv.id);
    calls.length = 0;
    await orchestrator.retry(conv.id, agentMessages(conv)[0]!.id);
    await finish(conv.id);
    // No design again: the same team, each told its own skill again in its fresh session.
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
    expect(told(calls[0]!.prompt, 'beta') && !told(calls[0]!.prompt, 'alpha')).toBe(true);
    expect(told(calls[1]!.prompt, 'alpha') && !told(calls[1]!.prompt, 'beta')).toBe(true);
    expect(calls[0]!.prompt).not.toContain('The user asked you alone');
    expect(conv.messages.filter((m) => m.plan)).toHaveLength(1);
  });

  it("in relay mode, an automation's several skills for a team set by hand start each of their members, as @mentions would", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only' });
    conv.agents = [...conv.agents, { id: 'c', name: 'Carol', provider: 'claude', role: '' }];
    store.saveMeta(conv);
    automation(conv, '/alpha /beta daily', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
    ]);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    // No design (the chat keeps its team); both start, though neither was @mentioned nor handed the floor;
    // Carol, who has no skill here, does not.
    expect(calls.map((c) => c.name).sort()).toEqual(['Alice', 'Bob']);
    expect(told(calls.find((c) => c.name === 'Bob')!.prompt, 'beta')).toBe(true);
  });

  it('refuses the same skill twice, more than a message takes, and one a member does not have', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    await expect(
      orchestrator.send(conv.id, '/alpha /secret-skill', undefined, false, undefined, {
        skills: [
          { name: 'alpha', source: 'library', agentId: 'a' },
          { name: 'secret-skill', source: 'cli', agentId: 'b' },
        ],
      }),
    ).rejects.toMatchObject({ status: 409 });
    // The same name twice, and more than a message takes.
    await expect(
      orchestrator.send(conv.id, '/alpha /alpha', undefined, false, undefined, {
        skills: [
          { name: 'alpha', source: 'library', agentId: 'a' },
          { name: 'alpha', source: 'library', agentId: 'b' },
        ],
      }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      orchestrator.send(conv.id, 'six', undefined, false, undefined, {
        skills: ['alpha', 'beta', 'c', 'd', 'e', 'f'].map((name) => ({ name, source: 'library' as const, agentId: 'a' })),
      }),
    ).rejects.toMatchObject({ status: 409 });
    expect(calls).toHaveLength(0);
    expect(conv.messages).toHaveLength(0);
  });

  it('several skills in an auto-team chat have the lead member design the team, and go to the members it names', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoTeam: true, autoConfirm: true });
    conv.agents = [];
    store.saveMeta(conv);
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      mode: 'roundtable',
      rounds: 2,
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    await orchestrator.send(conv.id, '/alpha /beta compare', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', provider: 'claude' },
        { name: 'beta', source: 'library', provider: 'claude' },
      ],
    });
    await finish(conv.id);
    const lead = calls.find((c) => c.name === 'lead')!;
    // The lead member is told the skills, each with its CLI, and to say who uses each.
    expect(lead.prompt).toContain('<skills>\n- alpha (claude)\n- beta (claude)\n</skills>');
    expect(lead.prompt).toContain('"skills": [{"skill": "<skill name>", "member": "<the member\'s name>"}]');
    expect(conv.messages.find((m) => m.plan)?.plan?.skills).toEqual([
      { name: 'alpha', member: 'Bob' },
      { name: 'beta', member: 'Alice' },
    ]);
    const turns = calls.filter((c) => c.name !== 'lead');
    expect(turns.map((c) => c.name)).toEqual(['Alice', 'Bob', 'Alice', 'Bob']);
    // Each told its own skill in its first turn of the question, not again in the next round.
    expect(told(turns[1]!.prompt, 'alpha') && !told(turns[1]!.prompt, 'beta')).toBe(true);
    expect(told(turns[0]!.prompt, 'beta') && !told(turns[0]!.prompt, 'alpha')).toBe(true);
    expect(turns.slice(2).some((c) => told(c.prompt, 'alpha') || told(c.prompt, 'beta'))).toBe(false);
    expect(conv.messages.find((m) => m.author.kind === 'user')!.parts[0]).toMatchObject({
      skills: [
        { name: 'alpha', agentId: conv.agents.find((a) => a.name === 'Bob')!.id, agentName: 'Bob' },
        { name: 'beta', agentId: conv.agents.find((a) => a.name === 'Alice')!.id, agentName: 'Alice' },
      ],
    });
  });

  it('a skill the lead member gave no one goes to the first member on its CLI', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoTeam: true, autoConfirm: true });
    conv.agents = [];
    store.saveMeta(conv);
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [{ skill: 'alpha', member: 'Nobody' }],
    });
    await orchestrator.send(conv.id, '/alpha /beta compare', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', provider: 'claude' },
        { name: 'beta', source: 'library', provider: 'claude' },
      ],
    });
    await finish(conv.id);
    expect(conv.messages.find((m) => m.plan)?.plan?.skills ?? []).toEqual([]);
    const alice = calls.find((c) => c.name === 'Alice')!;
    expect(told(alice.prompt, 'alpha') && told(alice.prompt, 'beta')).toBe(true);
  });

  it("an automation's skill goes to its member alone; several to the chat's team, each with its member; a skill gone fails, and none waits in the queue", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    automation(conv, '/alpha daily', [{ name: 'alpha', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' }]);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(told(calls[0]!.prompt, 'alpha')).toBe(true);
    const first = conv.messages.find((m) => m.author.kind === 'user')!;
    expect(first.scheduled).toBe(true);
    expect(first.parts[0]).toMatchObject({ skill: { name: 'alpha', agentId: 'b' } });

    calls.length = 0;
    automation(conv, '/alpha /beta daily', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
    ]);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    // The chat's team answers as it is (no design), Alice told both skills, Bob none.
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
    expect(told(calls[0]!.prompt, 'alpha') && told(calls[0]!.prompt, 'beta')).toBe(true);
    expect(told(calls[1]!.prompt, 'alpha') || told(calls[1]!.prompt, 'beta')).toBe(false);
    expect(conv.messages.some((m) => m.plan)).toBe(false);

    // While the team replies, it is tried again later: never queued.
    let release!: () => void;
    fake.gate = new Promise((r) => (release = r));
    try {
      await orchestrator.send(conv.id, 'Start.');
      const held = await orchestrator.sendScheduled(conv.id);
      expect(held).toMatchObject({ result: 'busy', reason: expect.any(String) });
      expect(conv.queue ?? []).toHaveLength(0);
      // A watch's source is not checked meanwhile: what it found could not go now.
      expect(orchestrator.scheduledHold(conv.id)).toBe((held as { reason: string }).reason);
    } finally {
      release();
      await finish(conv.id);
    }

    // Its member gone: failed, for the user to pick again, also while another member is on its CLI (never moved to
    // that one); and with nobody on its CLI.
    calls.length = 0;
    automation(conv, '/alpha daily', [{ name: 'alpha', source: 'library', provider: 'claude', agentId: 'gone', agentName: 'Gone' }]);
    expect(await orchestrator.sendScheduled(conv.id)).toMatchObject({ result: 'failed', reason: expect.stringContaining('/alpha') });
    expect(calls).toHaveLength(0);
    expect(conv.schedule?.skills).toEqual([{ name: 'alpha', source: 'library', provider: 'claude', agentId: 'gone', agentName: 'Gone' }]);
    conv.agents = [{ id: 'z', name: 'Zed', provider: 'codex', role: '' }];
    store.saveMeta(conv);
    expect(await orchestrator.sendScheduled(conv.id)).toMatchObject({ result: 'failed', reason: expect.stringContaining('/alpha') });
  });

  it("an automation's several skills have the lead member design the team for them, also a team set by hand; declined, each keeps its member, and its runs design nothing", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    automation(conv, '/alpha /beta weekly', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
    ]);
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    await orchestrator.designForSchedule(conv.id);
    await finish(conv.id);
    // The lead member alone, for the automation's message and its skills, each with the member it was picked from.
    expect(calls.map((c) => c.name)).toEqual(['lead']);
    expect(calls[0]!.prompt).toContain('/alpha /beta weekly');
    expect(calls[0]!.prompt).toContain(
      "<skills>\n- alpha (claude) picked from @Alice's skills\n- beta (claude) picked from @Bob's skills\n</skills>",
    );
    const plan = conv.messages.findLast((m) => m.plan)!;
    expect(plan.plan).toMatchObject({ status: 'ready', forSchedule: true, awaitingConfirmation: true });
    expect(conv.settings.autoTeam).toBeFalsy();
    // Its runs wait for the design: skipped, not sent to the team.
    expect(await orchestrator.sendScheduled(conv.id)).toMatchObject({ result: 'skipped' });

    // Declined: the team set by hand stays, nobody answers now, and each skill keeps the member it was picked for.
    calls.length = 0;
    orchestrator.declinePlan(conv.id, plan.id);
    await finish(conv.id);
    expect(calls).toHaveLength(0);
    expect(conv.agents.map((a) => a.id)).toEqual(['a', 'b']);
    expect(conv.schedule!.skills).toMatchObject([
      { name: 'alpha', agentId: 'a' },
      { name: 'beta', agentId: 'b' },
    ]);
    // A run keeps the team: no design, each skill told to its member.
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
    expect(told(calls[0]!.prompt, 'alpha') && !told(calls[0]!.prompt, 'beta')).toBe(true);
    expect(told(calls[1]!.prompt, 'beta') && !told(calls[1]!.prompt, 'alpha')).toBe(true);
    expect(conv.messages.filter((m) => m.plan)).toHaveLength(1);

    // Designed again and confirmed: the design's team, the skills given to the members it names.
    calls.length = 0;
    await orchestrator.designForSchedule(conv.id);
    await finish(conv.id);
    const again = conv.messages.findLast((m) => m.plan)!;
    orchestrator.confirmPlan(conv.id, again.id);
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['lead']);
    const member = (name: string) => conv.agents.find((a) => a.name === name)!.id;
    expect(conv.schedule!.skills).toMatchObject([
      { name: 'alpha', agentId: member('Bob'), agentName: 'Bob' },
      { name: 'beta', agentId: member('Alice'), agentName: 'Alice' },
    ]);
    calls.length = 0;
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    expect(told(calls.find((c) => c.name === 'Bob')!.prompt, 'alpha')).toBe(true);
    expect(told(calls.find((c) => c.name === 'Alice')!.prompt, 'beta')).toBe(true);
    expect(conv.messages.filter((m) => m.plan)).toHaveLength(2);
  });

  it("an automation's several skills are designed for only while the lead member could start now", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    automation(conv, '/alpha /beta weekly', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
    ]);
    // A member waits for the user's answer: refused, nothing designed.
    let turns = 0;
    fake.reply = (name) => (name === 'Alice' && ++turns === 1 ? 'Which one?\n\n[ASK_USER]' : undefined);
    await orchestrator.send(conv.id, 'Start.');
    await finish(conv.id);
    expect(conv.pause).toBeTruthy();
    calls.length = 0;
    await expect(orchestrator.designForSchedule(conv.id)).rejects.toMatchObject({ status: 409 });
    expect(() => orchestrator.checkSkillsDesign(conv)).toThrow(expect.objectContaining({ status: 409 }));
    expect(calls).toHaveLength(0);
    // One skill: no design for it, in a chat whose team was set by hand.
    await orchestrator.send(conv.id, 'The first.');
    await finish(conv.id);
    automation(conv, '/alpha weekly', [{ name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' }]);
    await expect(orchestrator.designForSchedule(conv.id)).rejects.toMatchObject({ status: 400 });
  });

  it('an automation that opens a new chat each time waits while the lead member designs the team for its several skills', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    automation(conv, '/alpha /beta weekly', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
    ]);
    conv.schedule!.newChat = true;
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Writer.' },
        { name: 'Bob', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Alice' },
      ],
    });
    let open!: () => void;
    fake.leadGate = new Promise((r) => (open = r));
    const chats = () => store.list(() => false).length;
    const before = chats();
    await orchestrator.designForSchedule(conv.id);
    // The design under way: a new chat would copy the team before it, the skills with the members they had. Tried
    // again a little later instead, as the chat itself is, and a watch's source is not checked meanwhile.
    const held = await orchestrator.sendScheduled(conv.id);
    expect(held).toMatchObject({ result: 'busy', reason: expect.any(String) });
    expect(orchestrator.scheduledHold(conv.id)).toBe((held as { reason: string }).reason);
    expect(chats()).toBe(before);
    // Nor does its fixed command run meanwhile: what it found could not go to a team before the design.
    const command = vi
      .spyOn(orchestrator as unknown as { runScheduledCommand: () => Promise<ScheduledSend> }, 'runScheduledCommand')
      .mockResolvedValue({ result: 'ran' });
    conv.schedule!.command = 'cmd';
    expect(await orchestrator.sendScheduled(conv.id)).toMatchObject({ result: 'busy' });
    expect(command).not.toHaveBeenCalled();
    delete conv.schedule!.command;
    command.mockRestore();
    open();
    fake.leadGate = undefined;
    await finish(conv.id);
    // Waiting for confirmation: skipped. Confirmed: its new chat has the design's team, each skill with its member.
    expect(await orchestrator.sendScheduled(conv.id)).toMatchObject({ result: 'skipped' });
    const plan = conv.messages.findLast((m) => m.plan)!;
    orchestrator.confirmPlan(conv.id, plan.id);
    await finish(conv.id);
    calls.length = 0;
    const sent = await orchestrator.sendScheduled(conv.id);
    expect(sent).toMatchObject({ result: 'sent', chatId: expect.any(String) });
    const chat = store.get((sent as { chatId: string }).chatId)!;
    await finish(chat.id);
    expect(chat.agents.map((a) => a.name)).toEqual(['Alice', 'Bob']);
    expect(told(calls.find((c) => c.name === 'Bob')!.prompt, 'alpha')).toBe(true);
    expect(told(calls.find((c) => c.name === 'Alice')!.prompt, 'beta')).toBe(true);
  });

  it("in relay mode, every member the lead member's design gives one of several skills starts, not the first alone", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'relay', rounds: 1, maxHops: 5, permission: 'read-only', autoTeam: true, autoConfirm: true });
    conv.agents = [];
    store.saveMeta(conv);
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      mode: 'relay',
      agents: [
        { name: 'Alice', provider: 'claude', role: 'Lead.' },
        { name: 'Bob', provider: 'claude', role: 'Writer.' },
        { name: 'Carol', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Bob' },
        { skill: 'beta', member: 'Carol' },
      ],
    });
    await orchestrator.send(conv.id, '/alpha /beta compare', undefined, false, undefined, {
      skills: [
        { name: 'alpha', source: 'library', provider: 'claude' },
        { name: 'beta', source: 'library', provider: 'claude' },
      ],
    });
    await finish(conv.id);
    const turns = calls.filter((c) => c.name !== 'lead').map((c) => c.name);
    // Bob and Carol start, as @mentioned members would; Alice, the leader, given none, does not.
    expect([...turns].sort()).toEqual(['Bob', 'Carol']);
    expect(told(calls.find((c) => c.name === 'Bob')!.prompt, 'alpha')).toBe(true);
    expect(told(calls.find((c) => c.name === 'Carol')!.prompt, 'beta')).toBe(true);

    // Continue: they answered already, so the leader goes on as usual.
    calls.length = 0;
    await orchestrator.send(conv.id, '');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Alice']);
  });

  it('in relay mode, every member given a skill gets its turn however few handoffs the team has, and one stopped starts on Continue', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', autoConfirm: true });
    conv.agents = [...conv.agents, { id: 'c', name: 'Carol', provider: 'claude', role: '' }];
    store.saveMeta(conv);
    automation(conv, '/alpha /beta daily', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'c', agentName: 'Carol' },
    ]);
    // One handoff only, two members given a skill: both answer.
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob', 'Carol']);
    expect(JSON.stringify(conv.messages)).not.toContain('relay limit');

    // Stopped while Carol answers: Continue starts her, not the leader.
    calls.length = 0;
    let release!: () => void;
    fake.gates.Carol = new Promise((r) => (release = r));
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await vi.waitFor(() => expect(calls.map((c) => c.name)).toEqual(['Bob', 'Carol']));
    orchestrator.stop(conv.id);
    await finish(conv.id);
    release();
    delete fake.gates.Carol;
    calls.length = 0;
    await orchestrator.send(conv.id, '');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Carol']);
  });

  it('in relay mode, a member given a skill still gets its turn after another asked the user, however few handoffs the team has', async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', autoConfirm: true });
    conv.agents = [...conv.agents, { id: 'c', name: 'Carol', provider: 'claude', role: '' }];
    store.saveMeta(conv);
    automation(conv, '/alpha /beta daily', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'c', agentName: 'Carol' },
    ]);
    // Bob asks the user before Carol's turn: the run waits, Carol still to come.
    let asked = 0;
    fake.reply = (name) => (name === 'Bob' && ++asked === 1 ? 'Which release?\n\n[ASK_USER]' : undefined);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob']);
    expect(conv.pause).toBeTruthy();
    // Answered: Bob goes on, then Carol, though the team has one handoff.
    calls.length = 0;
    await orchestrator.send(conv.id, 'The last one.');
    await finish(conv.id);
    expect(calls.map((c) => c.name)).toEqual(['Bob', 'Carol']);
    expect(told(calls[1]!.prompt, 'beta')).toBe(true);
    expect(JSON.stringify(conv.messages)).not.toContain('relay limit');
  });

  it("an automation's skills go to each member given one also when its text @mentions another, outside relay mode", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    conv.agents = [...conv.agents, { id: 'c', name: 'Carol', provider: 'claude', role: '' }];
    store.saveMeta(conv);
    automation(conv, '/alpha /beta @Alice daily', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
    ]);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    // Alice, @mentioned, and Bob, given a skill; Carol, neither, does not answer.
    expect(calls.map((c) => c.name)).toEqual(['Alice', 'Bob']);
    expect(told(calls[1]!.prompt, 'beta')).toBe(true);
  });

  it("an automation's skill stays with its member when it is renamed or moved to another CLI, its saved name and CLI brought up to date", async () => {
    withNative();
    librarySkills(['claude', 'codex']);
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    automation(conv, '/alpha /beta daily', [
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', source: 'library', provider: 'claude', agentId: 'b', agentName: 'Bob' },
    ]);
    conv.agents = [
      { ...conv.agents[0]!, provider: 'codex' },
      { ...conv.agents[1]!, name: 'Bea' },
    ];
    store.saveMeta(conv);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    // Each skill with its member: Alice, now on Codex (which this harness does not fake: its turn ends in an error),
    // is still given hers, rather than both going to Bea, the first on Claude Code.
    expect(conv.messages.find((m) => m.author.kind === 'user')!.parts[0]).toMatchObject({
      skills: [
        { name: 'alpha', provider: 'codex', agentId: 'a' },
        { name: 'beta', provider: 'claude', agentId: 'b' },
      ],
    });
    expect(conv.messages.some((m) => m.author.kind === 'agent' && m.author.agentId === 'a')).toBe(true);
    expect(calls.map((c) => c.name)).toEqual(['Bea']);
    expect(told(calls[0]!.prompt, 'beta') && !told(calls[0]!.prompt, 'alpha')).toBe(true);
    expect(conv.schedule!.skills).toMatchObject([
      { name: 'alpha', provider: 'codex', agentId: 'a', agentName: 'Alice' },
      { name: 'beta', provider: 'claude', agentId: 'b', agentName: 'Bea' },
    ]);
  });

  it("an automation's skill keeps the member the user picked over an earlier design's, until a new design names another", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoTeam: true });
    // The automation's team, designed for its skills: alpha to Alice.
    const design = {
      id: 'design',
      author: { kind: 'system' as const },
      createdAt: 1,
      parts: [],
      status: 'done' as const,
      plan: {
        status: 'ready' as const,
        forSchedule: true,
        confirmedAt: 1,
        lead: { provider: 'claude' as const },
        agents: conv.agents,
        settings: { mode: 'roundtable' as const, rounds: 1, maxHops: 5 },
        skills: [
          { name: 'alpha', member: 'Alice' },
          { name: 'beta', member: 'Bob' },
        ],
      },
    };
    conv.messages.push(design as unknown as Conversation['messages'][number]);
    store.saveMessage(conv.id, conv.messages.at(-1)!, true);
    // Saved for the CLI (as a new automation's are): the design's members.
    automation(conv, '/alpha /beta daily', [
      { name: 'alpha', source: 'library', provider: 'claude' },
      { name: 'beta', source: 'library', provider: 'claude' },
    ]);
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    expect(conv.schedule?.skills?.map((u) => u.agentName)).toEqual(['Alice', 'Bob']);
    expect(told(calls.find((c) => c.name === 'Alice')!.prompt, 'alpha')).toBe(true);

    // The user picks alpha for Bob in the automation's window: the earlier design no longer decides.
    const picked = await orchestrator.scheduleSkills(conv, [
      { name: 'alpha', source: 'library', agentId: 'b' },
      { name: 'beta', source: 'library', agentId: 'b' },
    ]);
    automation(conv, '/alpha /beta daily', picked);
    calls.length = 0;
    expect(await orchestrator.sendScheduled(conv.id)).toEqual({ result: 'sent' });
    await finish(conv.id);
    const bob = calls.find((c) => c.name === 'Bob')!;
    expect(told(bob.prompt, 'alpha') && told(bob.prompt, 'beta')).toBe(true);
    expect(conv.schedule?.skills?.map((u) => u.agentName)).toEqual(['Bob', 'Bob']);

    // The team gone, a new design for the automation names its members: its skills go to them.
    conv.agents = [];
    conv.settings = { ...conv.settings, autoConfirm: true };
    store.saveMeta(conv);
    fake.leadReply = JSON.stringify({
      choice: 'custom',
      agents: [
        { name: 'Dana', provider: 'claude', role: 'Writer.' },
        { name: 'Eli', provider: 'claude', role: 'Checker.' },
      ],
      skills: [
        { skill: 'alpha', member: 'Eli' },
        { skill: 'beta', member: 'Dana' },
      ],
    });
    calls.length = 0;
    await orchestrator.designForSchedule(conv.id);
    await finish(conv.id);
    expect(calls.find((c) => c.name === 'lead')!.prompt).toContain('<skills>');
    expect(conv.schedule?.skills?.map((u) => [u.name, u.agentName])).toEqual([
      ['alpha', 'Eli'],
      ['beta', 'Dana'],
    ]);
    expect(conv.schedule?.skills?.map((u) => u.agentId)).toEqual(['alpha', 'beta'].map((_, i) => conv.agents[1 - i]!.id));
  });

  it("an automation's skills saved for a CLI stay as they are while its chat has no team, and a new one is refused", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only', autoTeam: true });
    conv.agents = [];
    store.saveMeta(conv);
    const saved = [
      { name: 'alpha', source: 'library' as const, provider: 'claude' as const },
      { name: 'beta', source: 'library' as const, provider: 'claude' as const },
    ];
    automation(conv, '/alpha /beta daily', saved);
    expect(await orchestrator.scheduleSkills(conv, saved)).toEqual(saved);
    await expect(
      orchestrator.scheduleSkills(conv, [...saved.slice(0, 1), { name: 'gamma', source: 'library', provider: 'claude' }]),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("an automation's skill saved for a CLI is given, when it is edited, to the member on it", async () => {
    withNative();
    librarySkills();
    const conv = conversation({ mode: 'roundtable', rounds: 1, permission: 'read-only' });
    expect(await orchestrator.scheduleSkills(conv, [{ name: 'alpha', source: 'library', provider: 'claude' }])).toEqual([
      { name: 'alpha', source: 'library', provider: 'claude', agentId: 'a', agentName: 'Alice' },
    ]);
    conv.agents = [];
    store.saveMeta(conv);
    await expect(orchestrator.scheduleSkills(conv, [{ name: 'alpha', source: 'library', provider: 'claude' }])).rejects.toMatchObject({
      status: 400,
    });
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

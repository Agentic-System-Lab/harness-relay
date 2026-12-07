/*
 * Regression tests for the 8 vulnerabilities uncovered and verified during the Bend 2 formalization audit,
 * plus coverage of the follow-up review findings:
 *   VULN-1: taskWake/autoFix/suggested misattributed as human user messages
 *           (approvalReview, reviewer, planner, prompt, followUp, suggestions, memory.sourceOf, orchestrator.postUserMessage)
 *   VULN-2: wakesInARow / jobWakesInARow mutual cap-reset ping-pong loop
 *   VULN-3: secretsInChange bypasses (secret directory segments, C-quoted paths, >1 MB truncation, `++ ` hunk header spoofing,
 *           NUL/binary files, known secrets, and no false positives on deleted files)
 *   VULN-4: checkReorganize allowing project renames
 *   VULN-5: PUT /api/conversations/:id/group atomicity, SSE rollback emission, and extraCwds stripping when cwd === root
 *   VULN-6: case-insensitive ENV_FILE, case-insensitive .git in walk/secretFilesIn/copyChatFiles, dangling symlink safety in copyOne
 *   VULN-7: projectDenials worktree slot isolation, planned-chat reservation rollback and slot reuse, and JobManager ownInPrivate -> spec.readOnly
 *   VULN-8: PUT /api/groups/:id/task validation before disk creation / git init, and case-folded root comparison on macOS/Windows
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Conversation, ConversationGroup, MemoryNote, ServerEvent, TaskCard } from '../src/shared/types';
import type { JobDeps } from '../src/server/jobs';
import type { RelaySandboxSpec } from '../src/server/relaySandbox';
import { followUpSources } from '../src/shared/followUp';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-bend-sec-')));
process.env.RELAY_DATA_DIR = join(root, 'data');

const { createApp } = await import('../src/server/app');
const { buildApprovalPrompt, userMessages } = await import('../src/server/approvalReview');
const { openDatabase } = await import('../src/server/db');
const { removeTree } = await import('../src/server/fsRemove');
const { checkReorganize } = await import('../src/server/grouping');
const { Hub } = await import('../src/server/hub');
const { withLang } = await import('../src/server/i18n');
const { JobManager, defaultJobDeps, jobWakesInARow } = await import('../src/server/jobs');
const { LongTermMemory } = await import('../src/server/memory');
const { Orchestrator } = await import('../src/server/orchestrator');
const { historyForLead } = await import('../src/server/planner');
const { buildTurnPrompt, renderMessage } = await import('../src/server/prompt');
const { copyChatFiles, projectRoot, secretFilesIn, secretsInChange } = await import('../src/server/projectFolders');
const { knownSecrets } = await import('../src/server/projectSecrets');
const { ProviderService } = await import('../src/server/providers');
const { relaySandboxPaths } = await import('../src/server/relaySandbox');
const { reviewMaterial } = await import('../src/server/reviewer');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { chatExcerpt } = await import('../src/server/suggestions');
const { wakesInARow } = await import('../src/server/taskGroups');
const { commitWorktree, createWorktree, diffFiles, setRepoStore, settleWorkspace, snapshot, worktreeHead } =
  await import('../src/server/workspace');

afterAll(async () => {
  await settleWorkspace();
  setRepoStore();
  removeTree(root, { restore: true });
});

const mkMsg = (text: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id: `m-${Math.random().toString(36).slice(2, 8)}`,
  author: { kind: 'user' },
  createdAt: 100,
  parts: [{ type: 'text', text }],
  status: 'done',
  ...extra,
});

const baseConv = (messages: ChatMessage[]): Conversation => ({
  id: 'c1',
  title: 'Chat',
  createdAt: 1,
  updatedAt: 1,
  agents: [{ id: 'a1', name: 'Alice', provider: 'claude', role: '' }],
  settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: root },
  messages,
  agentState: {},
  worktrees: {},
});

describe('VULN-1: synthetic Relay messages (taskWake, autoFix, job, suggested) never pass as human user words', () => {
  it('excludes taskWake (agent and board byUser), autoFix, job, and suggested from Approve-for-me userMessages', () => {
    const msgs: ChatMessage[] = [
      mkMsg('Explore refactoring auth', { suggested: true }),
      mkMsg('The project "Launch" has new messages for this chat: read them first, then carry on.', {
        taskWake: { attempt: 1, of: 3 },
      }),
      mkMsg('User clicked Wake on the project board.', { taskWake: { byUser: true } }),
      mkMsg('Fix the failing team checks.', { autoFix: { attempt: 1, of: 3 } }),
      mkMsg('Background job finished', { eventSource: 'job' }),
    ];
    expect(userMessages(msgs)).toEqual([]);
    const prompt = buildApprovalPrompt({
      request: { kind: 'command', command: 'npm test' },
      messages: msgs,
      agent: { name: 'Alice', provider: 'claude' },
      permission: 'edit',
      cwds: [root],
    });
    expect(prompt).toContain('(The user has written nothing in this conversation yet.)');
    expect(prompt).toContain('<suggested_message>');
    expect(prompt).not.toContain('<user_message>');
  });

  it('labels agent taskWake and autoFix as Harness Relay while preserving byUser taskWake in reviewer/planner and emitting answered cues in prompt', () => {
    const agentWake = mkMsg('Project wake text', { taskWake: { attempt: 1, of: 3 }, createdAt: 200 });
    const userWake = mkMsg('Board wake by user', { taskWake: { byUser: true }, createdAt: 205 });
    const autoFix = mkMsg('Auto-fix text', { autoFix: { attempt: 1, of: 3 }, createdAt: 210 });
    const reply: ChatMessage = {
      id: 'r1',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Alice',
      provider: 'claude',
      createdAt: 220,
      parts: [{ type: 'text', text: 'Done.' }],
      status: 'done',
    };
    const conv = baseConv([agentWake, userWake, autoFix, reply]);

    const rev = reviewMaterial(conv.messages);
    expect(rev.recent).toContain('<message from="harness-relay">\nProject wake text');
    expect(rev.recent).toContain('<message from="user">\nBoard wake by user');
    expect(rev.recent).toContain('<message from="harness-relay">\nAuto-fix text');

    const hist = historyForLead(conv.messages);
    expect(hist).toContain('[Harness Relay (project message)]: Project wake text');
    expect(hist).toContain('[User]: Board wake by user');
    expect(hist).toContain('[Harness Relay (team checks)]: Auto-fix text');

    expect(renderMessage(conv, agentWake)).toContain('<message from="user" via="project">');
    const answeredPrompt = buildTurnPrompt(conv, conv.agents[0]!, [agentWake, autoFix], false, {
      mode: 'roundtable',
      round: 1,
      rounds: 1,
      answered: true,
    });
    expect(answeredPrompt).toContain('via="project"');
    expect(answeredPrompt).toContain('via="team-checks"');

    expect(followUpSources(baseConv([agentWake, reply]))).toEqual([]);
    expect(followUpSources(baseConv([mkMsg('job', { eventSource: 'job' }), reply]))).toEqual([]);
    expect(chatExcerpt(baseConv([agentWake, autoFix, reply]), 0, false, 4000, 'c1')).toBeUndefined();
  });

  it('excludes autoFix and both taskWake forms from LongTermMemory.sourceOf', () => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    const store = new Store(db);
    const memory = new LongTermMemory(store, settings);

    const human = mkMsg('Remember we deploy to eu-west-1', { id: 'm-human', createdAt: 100 });
    const agentWake = mkMsg('Project wake text', { id: 'm-aw', taskWake: { attempt: 1, of: 3 }, createdAt: 110 });
    const userWake = mkMsg('Board wake text', { id: 'm-uw', taskWake: { byUser: true }, createdAt: 120 });
    const autoFix = mkMsg('Auto-fix text', { id: 'm-af', autoFix: { attempt: 1, of: 3 }, createdAt: 130 });
    const reply: ChatMessage = {
      id: 'm-reply',
      author: { kind: 'agent', agentId: 'a1' },
      agentName: 'Alice',
      provider: 'claude',
      createdAt: 140,
      parts: [{ type: 'text', text: 'Noted eu-west-1.' }],
      status: 'done',
    };
    const conv = baseConv([human, agentWake, userWake, autoFix, reply]);
    store.create(conv);

    const note: MemoryNote = {
      id: 'n1',
      text: 'Deploy target is eu-west-1',
      state: 'active',
      basis: 'user',
      author: { kind: 'agent', name: 'Alice', provider: 'claude' },
      conversationId: conv.id,
      messageId: reply.id,
      createdAt: 150,
      updatedAt: 150,
    };
    const src = (
      memory as unknown as {
        sourceOf(n: MemoryNote): { title: string; messages: { from: string; text: string }[] } | undefined;
      }
    ).sourceOf(note);
    expect(src?.messages.map((m) => m.text)).toEqual(['Remember we deploy to eu-west-1', 'Noted eu-west-1.']);
  });
});

describe('VULN-2: wakesInARow and jobWakesInARow cannot reset each other', () => {
  it('keeps both wake counters monotonic across interleaved job wakes, task wakes, and autoFix turns', () => {
    const msgs: ChatMessage[] = [
      mkMsg('human start'),
      mkMsg('wake 1', { taskWake: { attempt: 1, of: 3 } }),
      mkMsg('job 1', { eventSource: 'job' }),
      mkMsg('fix 1', { autoFix: { attempt: 1, of: 3 } }),
      mkMsg('wake 2', { taskWake: { attempt: 2, of: 3 } }),
      mkMsg('job 2', { eventSource: 'job' }),
      mkMsg('wake 3', { taskWake: { attempt: 3, of: 3 } }),
      mkMsg('job 3', { eventSource: 'job' }),
    ];
    expect(wakesInARow(msgs)).toBe(3);
    expect(jobWakesInARow(msgs)).toBe(3);

    // A genuine human message or user-initiated board wake still resets both counters.
    const afterUser = [...msgs, mkMsg('user from board', { taskWake: { byUser: true } })];
    expect(wakesInARow(afterUser)).toBe(0);
    expect(jobWakesInARow(afterUser)).toBe(0);
  });
});

describe('VULN-3: secretsInChange catches directory segments, C-quoted paths, >1 MB diffs, +++ lines, NUL bytes, and known secrets', () => {
  it('catches all bypass vectors and known secrets while ignoring deleted files', async () => {
    const repoDir = join(root, 'sec-scan-repo');
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, 'README.md'), 'init\n');
    // Seed a secret-named file in the base commit that the chat will DELETE (must not false-positive).
    writeFileSync(join(repoDir, '.env'), 'OLD_SECRET=sk-proj-OldDeletedKey123456789012345678\n');
    setRepoStore(join(root, 'sec-repos'));
    await projectRoot(repoDir);
    // A legacy baseline or a chat with an explicitly shared private file can still record its deletion.
    const head = await snapshot(repoDir);
    const wt = join(root, 'sec-wt');
    await createWorktree(repoDir, wt, 'relay/sec/@team', head.commit);

    const fakeKey = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    const knownVal = 'MyProjectCustomSecretValue999';
    // Remove base .env so it appears as status 'D'
    removeTree(join(wt, '.env'));
    // (3a) Secret directory segment with innocent filename
    mkdirSync(join(wt, 'secrets'), { recursive: true });
    writeFileSync(join(wt, 'secrets', 'config.json'), '{"ok":true}\n');
    // (3b) Non-ASCII path that git C-quotes across ALL platforms (and literal quote on POSIX)
    writeFileSync(join(wt, '秘密.txt'), `token=${fakeKey}\n`);
    if (process.platform !== 'win32') {
      writeFileSync(join(wt, 'note"quoted.txt'), `token=${fakeKey}\n`);
    }
    // (3c) >1.1 MB padding file sorted first (`aaa-pad.txt`) followed by secret in `zzz-secret.txt`
    writeFileSync(join(wt, 'aaa-pad.txt'), 'a'.repeat(1_150_000) + '\n');
    writeFileSync(join(wt, 'zzz-secret.txt'), `key=${fakeKey}\n`);
    // (3d) Added line starting with `++ ` (produces `+++ ` in unified diff) before secret
    writeFileSync(join(wt, 'hunk-spoof.txt'), `++ fake header line\n${fakeKey}\n`);
    // (3e) File containing a NUL byte (binary without --text) plus secret
    writeFileSync(join(wt, 'bin-secret.dat'), Buffer.from(`header\0binary\n${fakeKey}\n`));
    // (3f) File containing a caller-provided `known` secret value (not a standard API key prefix)
    writeFileSync(join(wt, 'custom-secret.txt'), `export MY_VAL=${knownVal}\n`);

    await commitWorktree(repoDir, wt, 'relay/sec/@team', 'add test files');
    const tip = await worktreeHead(repoDir, 'relay/sec/@team');
    const changed = await diffFiles(repoDir, head.commit, tip);

    const found = await withLang('en', () => secretsInChange(repoDir, head.commit, tip, changed, [knownVal]));
    const joined = found.join('\n');
    expect(joined).toContain('secrets/config.json');
    expect(joined).toContain('秘密.txt');
    if (process.platform !== 'win32') expect(joined).toContain('note"quoted.txt');
    expect(joined).toContain('zzz-secret.txt');
    expect(joined).toContain('hunk-spoof.txt');
    expect(joined).toContain('bin-secret.dat');
    expect(joined).toContain('custom-secret.txt');
    expect(changed).toContainEqual(expect.objectContaining({ path: '.env', status: 'D' }));
    // Deleted .env must NOT trigger a false positive
    expect(joined).not.toContain('.env');
  });
});

describe('VULN-4: checkReorganize refuses renaming a project', () => {
  it('throws 409 when rename targets a project group, while allowing plain group renames', () => {
    const groups: ConversationGroup[] = [
      { id: 'proj', name: 'Launch', task: { goal: 'Ship', since: 1 } },
      { id: 'plain', name: 'Notes' },
    ];
    expect(() =>
      withLang('en', () =>
        checkReorganize(
          { rename: [{ id: 'proj', name: 'Hijacked' }] },
          groups,
          () => true,
          () => 'n',
        ),
      ),
    ).toThrow(/409|project|task/i);

    const ok = withLang('en', () =>
      checkReorganize(
        { rename: [{ id: 'plain', name: 'Renamed' }] },
        groups,
        () => true,
        () => 'n',
      ),
    );
    expect(ok.rename).toEqual([{ id: 'plain', name: 'Renamed' }]);
  });
});

describe('VULN-6: case-insensitive ENV_FILE, .git exclusion, and dangling symlink safety in copyChatFiles', () => {
  it('reads uppercase .ENV files in knownSecrets and skips .GIT in secretFilesIn and copyChatFiles', async () => {
    const dir = join(root, 'env-case');
    mkdirSync(join(dir, '.GIT'), { recursive: true });
    writeFileSync(join(dir, '.ENV'), 'API_TOKEN=SuperSecretValue123!\n');
    writeFileSync(join(dir, '.GIT', 'credentials'), 'ignore-git-internal');
    writeFileSync(join(dir, 'normal.txt'), 'ok\n');
    const secrets = await knownSecrets({ folders: [dir], env: {}, saved: [] });
    expect(secrets).toContain('SuperSecretValue123!');

    // .GIT directory is skipped by secretFilesIn (only .ENV is reported)
    expect(secretFilesIn(dir)).toEqual([join(dir, '.ENV')]);

    // .GIT directory is NOT copied by copyChatFiles
    const dst = join(root, 'env-case-dst');
    mkdirSync(dst, { recursive: true });
    expect(await copyChatFiles(dir, dst)).toBe(1);
    expect(existsSync(join(dst, '.GIT'))).toBe(false);
    expect(existsSync(join(dst, 'normal.txt'))).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('handles dangling symlinks safely in copyChatFiles and reports accurate count', async () => {
    const dir = join(root, 'vuln6');
    const src = join(dir, 'src');
    const dst = join(dir, 'dst');
    mkdirSync(join(src, 'sub'), { recursive: true });
    mkdirSync(dst, { recursive: true });
    writeFileSync(join(src, 'sub', 'a.txt'), 'from-src');
    writeFileSync(join(src, 'target.txt'), 'from-src-root');
    writeFileSync(join(src, 'good.txt'), 'written');

    // Dangling symlinks in dst (both as file and as intermediate directory) must NOT throw or write outside dst
    const outsideTarget = join(dir, 'outside-must-not-exist.txt');
    const outsideDir = join(dir, 'outside-dir-must-not-exist');
    symlinkSync(outsideTarget, join(dst, 'target.txt'));
    symlinkSync(outsideDir, join(dst, 'sub'));

    // Only good.txt is actually written; the two dangling symlink targets are skipped cleanly.
    await expect(copyChatFiles(src, dst)).resolves.toBe(1);
    expect(existsSync(outsideTarget)).toBe(false);
    expect(existsSync(outsideDir)).toBe(false);
    expect(existsSync(join(dst, 'good.txt'))).toBe(true);
  });
});

describe('VULN-1/5/7/8: API, Orchestrator, and JobManager project atomicity, isolation, naming, and validation order', () => {
  let app: ReturnType<typeof createApp>;
  let store: InstanceType<typeof Store>;
  let hub: InstanceType<typeof Hub>;
  let orchestrator: InstanceType<typeof Orchestrator>;

  const HOST = { host: '127.0.0.1:8787' };
  const send = (method: string, path: string, body?: unknown) =>
    app.request(path, {
      method,
      headers: { ...HOST, 'content-type': 'application/json', 'x-relay-lang': 'en' },
      body: JSON.stringify(body ?? {}),
    });

  beforeEach(() => {
    const db = openDatabase(':memory:');
    const settings = new SettingsStore(db);
    store = new Store(db);
    hub = new Hub();
    orchestrator = new Orchestrator(store, hub, settings);
    app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers: new ProviderService(settings),
      folderPicker: { available: () => false, pick: async () => [] },
    });
  });

  it('VULN-1 (postUserMessage): skips auto-naming and AutoGrouper on taskWake/autoFix, then names/sorts on first real human message', () => {
    const conv: Conversation = {
      id: 'v1-naming',
      title: 'New chat',
      createdAt: 1,
      updatedAt: 1,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: root },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);
    const grouper = (orchestrator as unknown as { grouper: { start: (...args: unknown[]) => void } }).grouper;
    const grouperSpy = vi.spyOn(grouper, 'start').mockImplementation(() => undefined);

    const post = (
      orchestrator as unknown as {
        postUserMessage(
          c: Conversation,
          text: string,
          files: unknown[],
          scheduled: boolean,
          event: Record<string, unknown>,
          request: unknown,
          marks: { autoFix?: { attempt: number; of: number }; taskWake?: { attempt: number; of: number } },
          source?: unknown,
        ): ChatMessage;
      }
    ).postUserMessage.bind(orchestrator);

    post(conv, 'The project has new messages', [], false, {}, undefined, { taskWake: { attempt: 1, of: 3 } });
    expect(conv.title).toBe('New chat');
    expect(grouperSpy).not.toHaveBeenCalled();

    post(conv, 'Fix team checks', [], false, {}, undefined, { autoFix: { attempt: 1, of: 3 } });
    expect(conv.title).toBe('New chat');
    expect(grouperSpy).not.toHaveBeenCalled();

    post(conv, 'Fix billing timeout', [], false, {}, undefined, {});
    expect(conv.title).toBe('Fix billing timeout');
    expect(grouperSpy).toHaveBeenCalledTimes(1);
  });

  it('VULN-8: PUT /api/groups/:id/task validates before touching disk and compares roots case-insensitively on macOS/Windows', async () => {
    const g1 = (await (await send('POST', '/api/groups', { name: 'G1' })).json()) as ConversationGroup;
    const missingDir = join(root, 'v8-should-not-create');
    const res1 = await send('PUT', `/api/groups/${g1.id}/task`, { task: true, root: missingDir, createRoot: true });
    expect(res1.status).toBe(400);
    expect(existsSync(missingDir)).toBe(false);

    // Existing non-repo folder with missing goal must NOT be git-init'd
    const nonRepo = join(root, 'v8-non-repo');
    mkdirSync(nonRepo, { recursive: true });
    const res2 = await send('PUT', `/api/groups/${g1.id}/task`, { task: true, root: nonRepo });
    expect(res2.status).toBe(400);
    expect(existsSync(join(nonRepo, '.git'))).toBe(false);

    // Valid root on g1; changing g1's root must fail before touching disk, while another project may share it
    const validRoot = join(root, 'v8-ValidRoot');
    const resOk = await send('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Build', root: validRoot, createRoot: true });
    expect(resOk.status).toBe(200);
    const first = (await resOk.json()) as ConversationGroup;

    // On case-insensitive filesystems (macOS/Windows), re-submitting same root with different case must NOT falsely 409,
    // and another group submitting a case-variant of the same root resolves to the exact same canonical root.
    if (process.platform === 'darwin' || process.platform === 'win32') {
      const lowerRoot = join(root, 'v8-validroot');
      const resSame = await send('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Build v2', root: lowerRoot });
      expect(resSame.status).toBe(200);

      const g3 = (await (await send('POST', '/api/groups', { name: 'G3' })).json()) as ConversationGroup;
      const resShared = await send('PUT', `/api/groups/${g3.id}/task`, { task: true, goal: 'Share', root: lowerRoot });
      expect(resShared.status).toBe(200);
      const shared = (await resShared.json()) as ConversationGroup;
      expect(shared.task?.root).toBe(first.task?.root);

      // Existing non-repo folder initialized via lowercase path first must also store canonical on-disk casing,
      // matching a second project that later shares the same folder.
      const mixedDir = join(root, 'v8-MixedCase');
      mkdirSync(mixedDir, { recursive: true });
      const g4 = (await (await send('POST', '/api/groups', { name: 'G4' })).json()) as ConversationGroup;
      const g5 = (await (await send('POST', '/api/groups', { name: 'G5' })).json()) as ConversationGroup;
      const r4 = await send('PUT', `/api/groups/${g4.id}/task`, {
        task: true,
        goal: 'Init lowercase',
        root: join(root, 'v8-mixedcase'),
      });
      expect(r4.status).toBe(200);
      const p4 = (await r4.json()) as ConversationGroup;
      const r5 = await send('PUT', `/api/groups/${g5.id}/task`, { task: true, goal: 'Share canonical', root: mixedDir });
      expect(r5.status).toBe(200);
      const p5 = (await r5.json()) as ConversationGroup;
      expect(p4.task?.root).toBe(p5.task?.root);
    }

    const otherNewDir = join(root, 'v8-change-root-should-not-create');
    const resSet = await send('PUT', `/api/groups/${g1.id}/task`, { task: true, root: otherNewDir, createRoot: true });
    expect(resSet.status).toBe(409);
    expect(existsSync(otherNewDir)).toBe(false);

    // createRoot inside an existing repo must NOT mkdirSync the child folder before rejecting 400
    const insideValid = join(validRoot, 'sub-should-not-create');
    const g2 = (await (await send('POST', '/api/groups', { name: 'G2' })).json()) as ConversationGroup;
    const resInRepo = await send('PUT', `/api/groups/${g2.id}/task`, { task: true, goal: 'Sub', root: insideValid, createRoot: true });
    expect(resInRepo.status).toBe(400);
    expect(existsSync(insideValid)).toBe(false);
  });

  it('VULN-5: failed multi-chat family move rolls back cleanly with SSE updates; cwd===root strips extraCwds without worktree', async () => {
    const p1Root = join(root, 'v5-p1');
    const p2Root = join(root, 'v5-p2');
    const chat1Old = join(root, 'v5-chat1');
    const chat2Old = join(root, 'v5-chat2');
    mkdirSync(chat1Old, { recursive: true });
    mkdirSync(chat2Old, { recursive: true });
    writeFileSync(join(chat1Old, 'ok.txt'), 'ok');

    const g1 = (await (await send('POST', '/api/groups', { name: 'P1' })).json()) as ConversationGroup;
    const g2 = (await (await send('POST', '/api/groups', { name: 'P2' })).json()) as ConversationGroup;
    expect((await send('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Goal 1', root: p1Root, createRoot: true })).status).toBe(
      200,
    );
    expect((await send('PUT', `/api/groups/${g2.id}/task`, { task: true, goal: 'Goal 2', root: p2Root, createRoot: true })).status).toBe(
      200,
    );

    const parent: Conversation = {
      id: 'v5-parent',
      title: 'Parent',
      createdAt: 1,
      updatedAt: 1,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: chat1Old, extraCwds: [p1Root] },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    const child: Conversation = {
      id: 'v5-child',
      title: 'Child',
      createdAt: 2,
      updatedAt: 2,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: chat2Old },
      messages: [],
      agentState: {},
      worktrees: {},
      branch: { fromId: parent.id, fromTitle: parent.title, afterId: 'x' },
    };
    store.create(parent);
    store.create(child);
    store.moveToGroup(parent.id, g1.id);
    store.setTaskPurpose(parent.id, 'Keep this purpose', 'user');
    const card = (await (
      await send('POST', `/api/groups/${g1.id}/task/cards`, { title: 'Card 1', threadId: parent.id })
    ).json()) as TaskCard;
    expect(card.threadId).toBe(parent.id);

    // Track SSE conversation updates emitted for parent so we verify rollback clears client worktree state too.
    const parentEvents: ServerEvent[] = [];
    const unsub = hub.subscribe(parent.id, (e) => parentEvents.push(e));
    try {
      const huge = join(chat2Old, 'huge.bin');
      writeFileSync(huge, '');
      truncateSync(huge, 513 * 1024 * 1024);

      const res = await send('PUT', `/api/conversations/${parent.id}/group`, { groupId: g2.id, confirmTask: true });
      expect(res.status).toBe(413);
    } finally {
      unsub();
    }

    // Prior project membership, purpose, card assignment, cwd, extraCwds, worktrees, AND last SSE event MUST all be clean!
    expect(store.familyGroupOf(parent.id)).toBe(g1.id);
    expect(store.familyGroupOf(child.id)).toBe(g1.id);
    expect(store.get(parent.id)!.settings.cwd).toBe(chat1Old);
    expect(store.get(parent.id)!.settings.extraCwds).toEqual([p1Root]);
    expect(store.get(parent.id)!.worktrees['@team']).toBeUndefined();
    expect(store.taskThreads(g1.id).find((th) => th.id === parent.id)?.purpose).toBe('Keep this purpose');
    expect(store.taskCard(g1.id, card.id)?.threadId).toBe(parent.id);
    const lastConvEvent = [...parentEvents].reverse().find((e) => e.type === 'conversation');
    if (lastConvEvent && lastConvEvent.type === 'conversation') {
      expect(lastConvEvent.worktrees['@team']).toBeUndefined();
    }

    // Also test moving a chat whose cwd === root already, with extraCwds: strips extraCwds without creating a worktree.
    const p2ActualRoot = store.getGroup(g2.id)!.task!.root!;
    // This time each destination already holds local work. A partial copy to the child or a
    // completed copy to the parent must both be unwound when the child's later file exceeds the limit.
    const empty = join(root, 'empty-import');
    mkdirSync(empty);
    for (const [conv, old] of [
      [parent, chat1Old],
      [child, chat2Old],
    ] as const) {
      await orchestrator.giveProjectFolder(conv.id, p2ActualRoot, empty);
      conv.settings = { ...conv.settings, cwd: old };
      store.saveMeta(conv);
      const path = conv.worktrees['@team']![0]!.path;
      writeFileSync(join(path, 'a.txt'), conv.id + ' original');
      writeFileSync(join(path, 'keep.txt'), conv.id + ' untouched');
      writeFileSync(join(old, 'a.txt'), conv.id + ' incoming');
      mkdirSync(join(old, 'b-dir'));
      writeFileSync(join(old, 'b-dir', 'note'), 'new');
    }
    const move = () => send('PUT', `/api/conversations/${parent.id}/group`, { groupId: g2.id, confirmTask: true });
    expect((await move()).status).toBe(413);
    for (const conv of [parent, child]) {
      const path = conv.worktrees['@team']![0]!.path;
      expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe(conv.id + ' original');
      expect(readFileSync(join(path, 'keep.txt'), 'utf8')).toBe(conv.id + ' untouched');
      expect(existsSync(join(path, 'b-dir'))).toBe(false);
      expect(store.familyGroupOf(conv.id)).toBe(g1.id);
    }
    const stale = parent.worktrees['@team']![0]!;
    stale.needsReset = true;
    store.saveWorktree(parent.id, '@team', stale);
    expect((await move()).status).toBe(413);
    expect(parent.worktrees['@team']![0]).toEqual(stale);
    expect(readFileSync(join(stale.path, 'a.txt'), 'utf8')).toBe(parent.id + ' original');
    stale.needsReset = false;
    store.saveWorktree(parent.id, '@team', stale);

    rmSync(join(chat2Old, 'huge.bin'));
    expect((await move()).status).toBe(200);
    for (const conv of [parent, child]) {
      const path = conv.worktrees['@team']![0]!.path;
      expect(readFileSync(join(path, 'a.txt'), 'utf8')).toBe(conv.id + ' incoming');
      expect(readFileSync(join(path, 'keep.txt'), 'utf8')).toBe(conv.id + ' untouched');
      expect(readFileSync(join(path, 'b-dir', 'note'), 'utf8')).toBe('new');
      expect(store.familyGroupOf(conv.id)).toBe(g2.id);
    }
    const alreadyInRoot: Conversation = {
      id: 'v5-same-root',
      title: 'Already In Root',
      createdAt: 3,
      updatedAt: 3,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: p2ActualRoot, extraCwds: [chat1Old] },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    store.create(alreadyInRoot);
    const resStrip = await send('PUT', `/api/conversations/${alreadyInRoot.id}/group`, { groupId: g2.id, confirmTask: true });
    expect(resStrip.status).toBe(200);
    expect(store.get(alreadyInRoot.id)!.settings.cwd).toBe(p2ActualRoot);
    expect(store.get(alreadyInRoot.id)!.settings.extraCwds).toBeUndefined();
    expect(store.get(alreadyInRoot.id)!.worktrees['@team']).toBeUndefined();
  });

  it('VULN-7: isolates sibling slots, rolls back uncommitted plan reservations, and reuses committed slots on retry', async () => {
    const pRoot = join(root, 'v7-proj');
    const g = (await (await send('POST', '/api/groups', { name: 'Iso' })).json()) as ConversationGroup;
    expect((await send('PUT', `/api/groups/${g.id}/task`, { task: true, goal: 'Isolate', root: pRoot, createRoot: true })).status).toBe(
      200,
    );

    const c1: Conversation = {
      id: 'v7-chat1',
      title: 'Chat 1',
      createdAt: 1,
      updatedAt: 1,
      agents: [{ id: 'a', name: 'Alice', provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: pRoot },
      messages: [],
      agentState: {},
      worktrees: {},
    };
    const c2: Conversation = { ...c1, id: 'v7-chat2', title: 'Chat 2', createdAt: 2, updatedAt: 2 };
    store.create(c1);
    store.create(c2);
    store.moveToGroup(c1.id, g.id);
    store.moveToGroup(c2.id, g.id);
    await orchestrator.giveProjectFolder(c1.id, pRoot);
    await orchestrator.giveProjectFolder(c2.id, pRoot);

    const worktreesRoot = join(root, 'data', 'worktrees');
    const c1Slot = join(worktreesRoot, c1.id);
    const c2Slot = join(worktreesRoot, c2.id);
    expect(existsSync(c2Slot)).toBe(true);
    const denials = (
      await (orchestrator as unknown as { projectDenials(c: Conversation, literal: boolean): Promise<{ paths: string[] }> }).projectDenials(
        c1,
        false,
      )
    ).paths;
    expect(denials).toContain(c2Slot);
    expect(denials).not.toContain(c1Slot);

    // jobPlace includes worktreesRoot in privateRoots; verify JobManager passes own worktree in spec.readOnly
    // so relaySandboxPaths includes own worktree in allowRead while keeping worktreesRoot in denyRead!
    const ownWt = join(c1Slot, '@team-hash', 'repo');
    mkdirSync(ownWt, { recursive: true });
    const jobPlace = await (
      orchestrator as unknown as {
        jobPlace(
          c: Conversation,
          cwd: string,
          addDirs: string[],
        ): Promise<{ cwd: string; extraCwds: string[]; privateRoots: string[]; protectedPaths: string[] }>;
      }
    ).jobPlace(c1, ownWt, []);
    expect(jobPlace.privateRoots).toContain(worktreesRoot);
    expect(jobPlace.protectedPaths).toContain(c2Slot);

    let capturedSpec: RelaySandboxSpec | undefined;
    const runDirs = { tmp: join(root, 'job-tmp'), hostTmp: join(root, 'job-host') };
    mkdirSync(runDirs.tmp, { recursive: true });
    mkdirSync(runDirs.hostTmp, { recursive: true });
    const deps: Partial<JobDeps> = {
      dataDir: join(root, 'data'),
      platform: 'darwin',
      makeRunDirs: () => runDirs,
      sandboxCommand: async (_bin, _args, env, spec) => {
        capturedSpec = spec;
        return {
          bin: '/bin/sh',
          args: ['-c', 'true'],
          env,
          channel: { close: () => undefined } as never,
          failure: () => undefined,
          dispose: async () => undefined,
          run: {} as never,
        };
      },
      runProcess: async () => ({
        code: 0,
        signal: null,
        stdout: '',
        stdoutBytes: Buffer.alloc(0),
        stdoutTruncated: false,
        stdoutSize: 0,
        stderr: '',
        aborted: false,
        timedOut: false,
      }),
    };
    const jobs = new JobManager({ ...defaultJobDeps(), ...deps });
    const started = jobs.start(
      { convId: c1.id, agentId: 'a', agentName: 'Alice', messageId: 'm1', unattended: false },
      { name: 'check', command: 'echo ok', timeoutMin: 5, wake: false },
      { ...jobPlace, unsandboxed: false },
    );
    await jobs.settled();
    expect(started.part.id).toBeTruthy();
    expect(capturedSpec).toBeDefined();
    expect(capturedSpec!.readOnly).toContain(ownWt);
    const paths = relaySandboxPaths(capturedSpec!, { home: root, dataDir: join(root, 'data') }, runDirs);
    expect(paths.allowRead).toContain(ownWt);
    expect(paths.denyRead).toContain(worktreesRoot);

    const { readdirSync } = await import('node:fs');
    const chats = () => new Set(store.list(() => false).map((c) => c.id));
    const slots = () => new Set(readdirSync(worktreesRoot));
    const chatsBefore = chats();
    const slotsBefore = slots();
    const threads = [{ title: 'Plan task', purpose: 'Check reservation', message: 'Go' }];
    const version = 'v7-plan';
    const proposal = { state: 'proposed', mode: 'review', version, threads, at: 1 } as const;
    store.setTaskPlan(g.id, proposal);
    const start = () => orchestrator.startPlannedThreads(g.id, threads, false, version);

    // The receipt is the last write in the reservation transaction. No chat or slot survives its rollback.
    const reserve = vi.spyOn(store, 'setTaskPlan').mockImplementationOnce(() => {
      throw new Error('reservation failed');
    });
    await expect(start()).rejects.toThrow('reservation failed');
    reserve.mockRestore();
    expect(store.taskPlan(g.id)).toEqual(proposal);
    expect(chats()).toEqual(chatsBefore);
    expect(slots()).toEqual(slotsBefore);

    // Once reserved, a failed opening keeps exactly that chat and its isolated worktree slot for retry.
    const sendOpening = vi.spyOn(orchestrator, 'send').mockRejectedValueOnce(new Error('opening failed'));
    await expect(start()).rejects.toThrow('opening failed');
    const ids = store.storedTaskPlan(g.id)!.launch!.ids;
    expect(ids).toHaveLength(1);
    const id = ids[0]!;
    expect(store.taskPlan(g.id)).toMatchObject({ state: 'proposed', retryStart: true, version });
    expect(chats()).toEqual(new Set([...chatsBefore, id]));
    expect(slots()).toEqual(new Set([...slotsBefore, id]));
    expect(
      (
        await (
          orchestrator as unknown as { projectDenials(c: Conversation, literal: boolean): Promise<{ paths: string[] }> }
        ).projectDenials(c1, false)
      ).paths,
    ).toContain(join(worktreesRoot, id));

    sendOpening.mockImplementation(async (chatId, text, _uploads, _interrupt, receipt) => {
      expect(chatId).toBe(id);
      expect(receipt).toBeDefined();
      const opening = mkMsg(text);
      store.get(chatId)!.messages.push(opening);
      store.saveMessage(chatId, opening, true, receipt);
      return { queued: false };
    });
    await expect(start()).resolves.toEqual(ids);
    await expect(start()).resolves.toEqual(ids);
    expect(sendOpening).toHaveBeenCalledTimes(2);
    sendOpening.mockRestore();
    expect(store.get(id)!.messages).toHaveLength(1);
    expect(chats()).toEqual(new Set([...chatsBefore, id]));
    expect(slots()).toEqual(new Set([...slotsBefore, id]));
  });
});

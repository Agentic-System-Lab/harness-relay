/*
 * Regression tests for the 8 vulnerabilities uncovered and verified during the Bend 2 formalization audit:
 *   VULN-1: taskWake/autoFix misattributed as human user messages (approvalReview, reviewer, planner, prompt, followUp, suggestions)
 *   VULN-2: wakesInARow / jobWakesInARow mutual cap-reset ping-pong loop
 *   VULN-3: secretsInChange bypasses (secret directory segments, C-quoted filenames, >1 MB truncation, `++ ` hunk header spoofing, NUL/binary files)
 *   VULN-4: checkReorganize allowing project renames
 *   VULN-5: PUT /api/conversations/:id/group corrupting metadata/settings on failed multi-chat family move
 *   VULN-6: case-insensitive ENV_FILE, case-insensitive .git in walk/secretFilesIn, dangling symlink handling in copyOne
 *   VULN-7: projectDenials worktree isolation race for sibling project chats not yet having written
 *   VULN-8: PUT /api/groups/:id/task creating folders / running git init before validating goal or root conflicts
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, Conversation, ConversationGroup, TaskCard } from '../src/shared/types';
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
const { jobWakesInARow } = await import('../src/server/jobs');
const { Orchestrator } = await import('../src/server/orchestrator');
const { historyForLead } = await import('../src/server/planner');
const { renderMessage } = await import('../src/server/prompt');
const { copyChatFiles, projectHead, projectRoot, secretFilesIn, secretsInChange } = await import('../src/server/projectFolders');
const { knownSecrets } = await import('../src/server/projectSecrets');
const { ProviderService } = await import('../src/server/providers');
const { reviewMaterial } = await import('../src/server/reviewer');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { chatExcerpt } = await import('../src/server/suggestions');
const { wakesInARow } = await import('../src/server/taskGroups');
const { commitWorktree, createWorktree, diffFiles, setRepoStore, settleWorkspace, worktreeHead } = await import('../src/server/workspace');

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

describe('VULN-1: synthetic Relay messages (taskWake, autoFix, job) never pass as human user words', () => {
  it('excludes taskWake and autoFix from Approve-for-me userMessages and keeps the suggested-only guard intact', () => {
    const msgs: ChatMessage[] = [
      mkMsg('Explore refactoring auth', { suggested: true }),
      mkMsg('The project "Launch" has new messages for this chat: read them first, then carry on.', {
        taskWake: { attempt: 1, of: 3 },
      }),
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

  it('labels agent taskWake and autoFix as Harness Relay in reviewer, planner, prompt, followUp, and suggestions', () => {
    const agentWake = mkMsg('Project wake text', { taskWake: { attempt: 1, of: 3 }, createdAt: 200 });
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
    const conv = baseConv([agentWake, autoFix, reply]);

    const rev = reviewMaterial(conv.messages);
    expect(rev.recent).toContain('<message from="harness-relay">\nProject wake text');
    expect(rev.recent).toContain('<message from="harness-relay">\nAuto-fix text');
    expect(rev.recent).not.toContain('<message from="user">');

    const hist = historyForLead(conv.messages);
    expect(hist).toContain('[Harness Relay (project message)]: Project wake text');
    expect(hist).toContain('[Harness Relay (team checks)]: Auto-fix text');

    expect(renderMessage(conv, agentWake)).toContain('<message from="user" via="project">');
    expect(followUpSources(baseConv([agentWake, reply]))).toEqual([]);
    expect(followUpSources(baseConv([mkMsg('job', { eventSource: 'job' }), reply]))).toEqual([]);
    expect(chatExcerpt(conv, 0, false, 4000, 'c1')).toBeUndefined();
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

describe('VULN-3: secretsInChange catches directory segments, C-quoted paths, >1 MB diffs, +++ lines, and NUL bytes', () => {
  it('catches all five bypass vectors in real git worktrees', async () => {
    const repoDir = join(root, 'sec-scan-repo');
    mkdirSync(repoDir, { recursive: true });
    writeFileSync(join(repoDir, 'README.md'), 'init\n');
    setRepoStore(join(root, 'sec-repos'));
    await projectRoot(repoDir);
    const head = await projectHead(repoDir);
    const wt = join(root, 'sec-wt');
    await createWorktree(repoDir, wt, 'relay/sec/@team', head.commit);

    const fakeKey = 'sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456';
    // (3a) Secret directory segment with innocent filename
    mkdirSync(join(wt, 'secrets'), { recursive: true });
    writeFileSync(join(wt, 'secrets', 'config.json'), '{"ok":true}\n');
    // (3b) Filename with quotes that git C-quotes as +++ "b/..."
    writeFileSync(join(wt, 'note"quoted.txt'), `token=${fakeKey}\n`);
    // (3c) >1.1 MB padding file sorted first (`aaa-pad.txt`) followed by secret in `zzz-secret.txt`
    writeFileSync(join(wt, 'aaa-pad.txt'), 'a'.repeat(1_150_000) + '\n');
    writeFileSync(join(wt, 'zzz-secret.txt'), `key=${fakeKey}\n`);
    // (3d) Added line starting with `++ ` (produces `+++ ` in unified diff) before secret
    writeFileSync(join(wt, 'hunk-spoof.txt'), `++ fake header line\n${fakeKey}\n`);
    // (3e) File containing a NUL byte (binary without --text) plus secret
    writeFileSync(join(wt, 'bin-secret.dat'), Buffer.from(`header\0binary\n${fakeKey}\n`));

    await commitWorktree(repoDir, wt, 'relay/sec/@team', 'add test files');
    const tip = await worktreeHead(repoDir, 'relay/sec/@team');
    const changed = await diffFiles(repoDir, head.commit, tip);

    const found = await withLang('en', () => secretsInChange(repoDir, head.commit, tip, changed, []));
    const joined = found.join('\n');
    expect(joined).toContain('secrets/config.json');
    expect(joined).toContain('note"quoted.txt');
    expect(joined).toContain('zzz-secret.txt');
    expect(joined).toContain('hunk-spoof.txt');
    expect(joined).toContain('bin-secret.dat');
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
  it('reads uppercase .ENV files in knownSecrets', () => {
    const dir = join(root, 'env-case');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, '.ENV'), 'API_TOKEN=SuperSecretValue123!\n');
    const secrets = knownSecrets({ folders: [dir], env: {}, saved: [] });
    expect(secrets).toContain('SuperSecretValue123!');
  });

  it('skips .GIT directories in secretFilesIn and handles dangling symlinks safely in copyChatFiles', async () => {
    const dir = join(root, 'vuln6');
    const src = join(dir, 'src');
    const dst = join(dir, 'dst');
    mkdirSync(join(src, '.GIT'), { recursive: true });
    mkdirSync(join(src, 'sub'), { recursive: true });
    mkdirSync(dst, { recursive: true });
    writeFileSync(join(src, '.GIT', 'credentials'), 'ignore-git-internal');
    writeFileSync(join(src, 'sub', 'a.txt'), 'from-src');
    writeFileSync(join(src, 'target.txt'), 'from-src-root');

    // .GIT directory is skipped by secretFilesIn
    expect(secretFilesIn(src)).toEqual([]);

    // Dangling symlinks in dst (both as file and as intermediate directory) must NOT throw or write outside dst
    const outsideTarget = join(dir, 'outside-must-not-exist.txt');
    const outsideDir = join(dir, 'outside-dir-must-not-exist');
    symlinkSync(outsideTarget, join(dst, 'target.txt'));
    symlinkSync(outsideDir, join(dst, 'sub'));

    await expect(copyChatFiles(src, dst)).resolves.toBe(2);
    expect(existsSync(outsideTarget)).toBe(false);
    expect(existsSync(outsideDir)).toBe(false);
  });
});

describe('VULN-5, VULN-7, VULN-8: API & Orchestrator project folder atomicity, isolation, and validation order', () => {
  let app: ReturnType<typeof createApp>;
  let store: InstanceType<typeof Store>;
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
    const hub = new Hub();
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

  it('VULN-8: PUT /api/groups/:id/task does not create dirs or run git init when goal is missing or root conflicts', async () => {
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

    // Valid root on g1, then g2 trying to steal same root or change g1's root must fail before touching disk
    const validRoot = join(root, 'v8-valid-root');
    const resOk = await send('PUT', `/api/groups/${g1.id}/task`, { task: true, goal: 'Build', root: validRoot, createRoot: true });
    expect(resOk.status).toBe(200);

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

  it('VULN-5: failed multi-chat family move preserves prior project metadata, card assignments, and chat settings', async () => {
    const p1Root = join(root, 'v5-p1');
    const p2Root = join(root, 'v5-p2');
    const chat1Old = join(root, 'v5-chat1');
    const chat2Old = join(root, 'v5-chat2');
    mkdirSync(chat1Old, { recursive: true });
    mkdirSync(chat2Old, { recursive: true });
    writeFileSync(join(chat1Old, 'ok.txt'), 'ok');
    // Force copy failure on chat2 by placing a file larger than 512 MB? Use a sparse file or a fake error?
    // Even simpler: a git repo whose git-ls fails isn't needed; create an unreadable file in chat2Old (chmod 000) or test via git!
    // Wait: on non-root macOS/Linux, a 0o000 file makes openSync fail with EACCES during copyChatFiles!
    // Let's verify chmod 0o000 works or fallback to spy on copyChatFiles — let's use a non-repo git with invalid permission on a real file.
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

    // Place a >512 MB sparse file in chat2Old so copyChatFiles throws 413 AFTER chat1 prepared cleanly!
    const huge = join(chat2Old, 'huge.bin');
    writeFileSync(huge, '');
    truncateSync(huge, 513 * 1024 * 1024);

    const res = await send('PUT', `/api/conversations/${parent.id}/group`, { groupId: g2.id, confirmTask: true });
    expect(res.status).toBe(413);

    // Prior project membership, purpose, card assignment, cwd, extraCwds, and worktrees MUST all be intact!
    expect(store.familyGroupOf(parent.id)).toBe(g1.id);
    expect(store.familyGroupOf(child.id)).toBe(g1.id);
    expect(store.get(parent.id)!.settings.cwd).toBe(chat1Old);
    expect(store.get(parent.id)!.settings.extraCwds).toEqual([p1Root]);
    expect(store.get(parent.id)!.worktrees['@team']).toBeUndefined();
    expect(store.taskThreads(g1.id).find((th) => th.id === parent.id)?.purpose).toBe('Keep this purpose');
    expect(store.taskCard(g1.id, card.id)?.threadId).toBe(parent.id);
  });

  it('VULN-7: reserves sibling project chat worktree slots so projectDenials denies siblings before their first write turn', async () => {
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

    // Neither chat has run a write turn yet, yet c2's worktree slot MUST exist and be denied for c1!
    const c2Slot = join(root, 'data', 'worktrees', c2.id);
    expect(existsSync(c2Slot)).toBe(true);
    const denials = (orchestrator as unknown as { projectDenials(c: Conversation): string[] }).projectDenials(c1);
    expect(denials).toContain(c2Slot);
    expect(denials).not.toContain(join(root, 'data', 'worktrees', c1.id));

    // And jobPlace includes the worktrees root in privateRoots so jobs cannot read future worktrees either!
    const jobPlace = (
      orchestrator as unknown as {
        jobPlace(c: Conversation, cwd: string, addDirs: string[]): { privateRoots: string[]; protectedPaths: string[] };
      }
    ).jobPlace(c1, pRoot, []);
    expect(jobPlace.privateRoots).toContain(join(root, 'data', 'worktrees'));
    expect(jobPlace.protectedPaths).toContain(c2Slot);
  });
});

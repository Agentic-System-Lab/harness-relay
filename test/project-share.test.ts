import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  classifyViewerLink,
  defaultProjectShareSections,
  hasProjectShareContent,
  isProjectPageFile,
  isProjectShareAnchor,
  isProjectTaskFile,
  parseProjectPageHref,
  projectLedgerShareable,
  projectMessageShareable,
  projectPageHref,
  projectShareCanCreate,
  projectShareUploadMode,
  projectTaskFile,
  projectTaskShareable,
  validProjectSubpages,
} from '../src/shared/projectShare';
import {
  SHARE_FILE_REFUSED,
  SHARE_MAX_BYTES,
  type Conversation,
  type ConversationSummary,
  type ProjectLedgerEntry,
  type TaskBoard,
} from '../src/shared/types';
import { createApp } from '../src/server/app';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import type { SpawnResult } from '../src/server/process';
import { ProviderService } from '../src/server/providers';
import {
  findProjectShareFiles,
  parseProjectShareFileRefs,
  parseProjectSharePages,
  pushPagesToGist,
  ShareError,
  shareProjectToGist,
} from '../src/server/share';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { en } from '../src/web/locales/en';
import {
  clipSvgLabel,
  projectMarkdown,
  projectShareAgents,
  projectShareSummary,
  projectTaskFileMap,
  projectTaskNavBar,
  renderProjectHubHtml,
  renderStaticProjectMapSvg,
} from '../src/web/projectShare';
import { shareScope } from '../src/web/share';

const ID = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const FILES_ID = 'f0e1d2c3b4a5968778695a4b3c2d1e0f';

const dirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('shared projectShare pure logic', () => {
  it('validates task page filenames, anchors, and placeholder hrefs strictly', () => {
    expect(projectTaskFile(1)).toBe('task-1.html');
    expect(projectTaskFile(42)).toBe('task-42.html');
    expect(() => projectTaskFile(0)).toThrow();
    expect(() => projectTaskFile(10000)).toThrow();

    expect(isProjectTaskFile('task-1.html')).toBe(true);
    expect(isProjectTaskFile('task-0.html')).toBe(false);
    expect(isProjectTaskFile('index.html')).toBe(false);
    expect(isProjectPageFile('index.html')).toBe(true);
    expect(isProjectPageFile('task-7.html')).toBe(true);
    expect(isProjectPageFile('../task-1.html')).toBe(false);
    expect(isProjectShareAnchor('msg-abc_123')).toBe(true);
    expect(isProjectShareAnchor('bad/anchor')).toBe(false);

    expect(projectPageHref('task-1.html')).toBe('relay-share-page:task-1.html');
    expect(projectPageHref('task-1.html', 'msg-9')).toBe('relay-share-page:task-1.html#msg-9');
    expect(parseProjectPageHref('relay-share-page:task-1.html#msg-9')).toEqual({ file: 'task-1.html', anchor: 'msg-9' });
    expect(parseProjectPageHref('relay-share-page:index.html')).toEqual({ file: 'index.html' });
    expect(parseProjectPageHref('relay-share-page:index.html#board')).toBeUndefined();
    expect(() => projectPageHref('index.html', 'board')).toThrow();
    expect(parseProjectPageHref('relay-share-page:evil.html')).toBeUndefined();
    expect(parseProjectPageHref('relay-share-page:task-1.html#bad space')).toBeUndefined();

    expect(validProjectSubpages(['task-1.html', 'task-2.html'], 50)).toBe(true);
    expect(validProjectSubpages(['task-1.html', 'task-1.html'], 50)).toBe(false);
    expect(validProjectSubpages(['index.html'], 50)).toBe(false);
    expect(validProjectSubpages(['task-1.html', 'task-2.html'], 1)).toBe(false);
  });

  it('classifies viewer links securely and enforces shareability & privacy gates', () => {
    expect(classifyViewerLink('#board')).toBe('same-page');
    expect(classifyViewerLink('relay-share-page:task-1.html')).toBe('same-gist-top');
    expect(classifyViewerLink('relay-share-page:index.html')).toBe('same-gist-top');
    expect(classifyViewerLink('relay-share-page:../etc/passwd')).toBe('blocked');
    expect(classifyViewerLink('https://example.com')).toBe('external-blank');
    expect(classifyViewerLink('mailto:test@example.com')).toBe('external-blank');
    expect(classifyViewerLink('javascript:alert(1)')).toBe('blocked');
    expect(classifyViewerLink('data:text/html,x')).toBe('blocked');
    expect(classifyViewerLink('')).toBe('blocked');

    expect(projectShareUploadMode(0)).toBe('single-gist');
    expect(projectShareUploadMode(1)).toBe('multi-page-git');

    expect(projectTaskShareable(false, 2)).toBe(true);
    expect(projectTaskShareable(true, 2)).toBe(false);
    expect(projectTaskShareable(false, 0)).toBe(false);

    expect(projectLedgerShareable('active')).toBe(true);
    expect(projectLedgerShareable('pending')).toBe(false);
    expect(projectLedgerShareable('archived')).toBe(false);

    expect(projectMessageShareable(false, true)).toBe(true);
    expect(projectMessageShareable(true, true)).toBe(false);
    expect(projectMessageShareable(false, false)).toBe(false);

    const sections = defaultProjectShareSections({ hasTasks: true, hasCards: false, hasMessages: true, hasActiveLedger: false });
    expect(sections).toEqual({ goal: true, map: true, board: false, messages: true, ledger: false });
    expect(hasProjectShareContent({ goal: false, map: false, board: false, messages: false, ledger: false }, 0)).toBe(false);
    expect(hasProjectShareContent({ goal: false, map: false, board: false, messages: false, ledger: false }, 1)).toBe(true);
    expect(
      projectShareCanCreate({ busy: false, hasContent: true, selectedStreaming: false, filesReady: true, filesOverLimit: false }),
    ).toBe(true);
    expect(
      projectShareCanCreate({
        busy: false,
        hasContent: true,
        selectedStreaming: false,
        filesReady: true,
        filesOverLimit: false,
        tasksOverLimit: true,
      }),
    ).toBe(false);
    expect(projectShareCanCreate({ busy: false, hasContent: true, selectedStreaming: true, filesReady: true, filesOverLimit: false })).toBe(
      false,
    );
  });
});

describe('pure project HTML, static SVG map, and Markdown renderers', () => {
  const board: TaskBoard = {
    groupId: 'g-1',
    name: 'Release <2.0>',
    goal: 'Ship v2.0 cleanly with docs and tests.',
    since: 1_700_000_000_000,
    updatedAt: 1_700_001_000_000,
    root: '/Users/secret/private-repo',
    extraRoots: ['/Users/secret/extra-private-repo'],
    threads: [
      { id: 'c-1', title: 'Build API', purpose: 'Implement server routes', finished: true },
      { id: 'c-2', title: 'Write UI', purpose: 'Build Share dialog', dependsOn: ['c-1'] },
    ],
    cards: [
      {
        id: 'card-1',
        title: 'API endpoints',
        notes: 'Verified with unit tests',
        status: 'done',
        threadId: 'c-1',
        source: { threadId: 'c-1', messageId: 'm-10' },
        evidence: { kind: 'verified', verifiedAt: 1_700_000_500_000, verifiedBy: '@Builder' },
        author: { kind: 'agent', name: 'Builder', threadId: 'c-1' },
        createdAt: 1_700_000_100_000,
        updatedAt: 1_700_000_500_000,
      },
    ],
    messages: [
      {
        id: 'tm-1',
        seq: 1,
        from: { threadId: 'c-1', title: 'Build API', name: 'Builder' },
        to: { threadId: 'c-2', title: 'Write UI' },
        text: 'API contract is ready.',
        handoff: { owner: '@UI', criteria: 'Dialog submits cleanly' },
        createdAt: 1_700_000_200_000,
      },
      {
        id: 'tm-2',
        seq: 2,
        from: { threadId: 'c-1', title: 'Build API', name: 'Builder' },
        to: { threadId: 'c-2', title: 'Write UI' },
        text: 'HELD_INTERNAL_DRAFT_MUST_NOT_LEAK',
        held: true,
        createdAt: 1_700_000_300_000,
      },
    ],
    links: [{ from: 'c-1', to: 'c-2', count: 1, first: 1_700_000_200_000, last: 1_700_000_200_000 }],
    pendingForUser: [],
    waiting: {},
    automations: [],
    scheduleProposals: [],
  };

  const threads: ConversationSummary[] = [
    {
      id: 'c-1',
      title: 'Build API',
      createdAt: 1_700_000_010_000,
      updatedAt: 1_700_000_500_000,
      agents: [{ name: 'Builder', provider: 'claude' }],
      running: false,
      lastStatus: 'done',
    },
    {
      id: 'c-2',
      title: 'Write UI',
      createdAt: 1_700_000_020_000,
      updatedAt: 1_700_000_600_000,
      agents: [{ name: 'Designer', provider: 'codex' }],
      running: false,
      lastStatus: 'done',
    },
  ];

  const ledger: ProjectLedgerEntry[] = [
    {
      id: 'l-1',
      groupId: 'g-1',
      category: 'decision',
      text: 'Use multi-file secret gist for project shares.',
      state: 'active',
      author: { kind: 'agent', name: 'Builder', provider: 'claude' },
      conversationId: 'c-1',
      messageId: 'm-10',
      createdAt: 1_700_000_250_000,
      updatedAt: 1_700_000_250_000,
    },
    {
      id: 'l-2',
      groupId: 'g-1',
      category: 'constraint',
      text: 'PENDING_LEDGER_MUST_NOT_LEAK',
      state: 'pending',
      author: { kind: 'agent', name: 'Builder', provider: 'claude' },
      createdAt: 1_700_000_260_000,
      updatedAt: 1_700_000_260_000,
    },
    {
      id: 'l-3',
      groupId: 'g-1',
      category: 'correction',
      text: 'ARCHIVED_LEDGER_MUST_NOT_LEAK',
      state: 'archived',
      author: { kind: 'user' },
      createdAt: 1_700_000_270_000,
      updatedAt: 1_700_000_270_000,
    },
  ];

  const sampleConvs: Conversation[] = [
    {
      id: 'c-1',
      title: 'Build API',
      createdAt: 1_700_000_010_000,
      updatedAt: 1_700_000_500_000,
      agents: [{ id: 'a1', name: 'Builder', provider: 'claude', role: 'API' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd: '/Users/secret/private-repo' },
      messages: [
        {
          id: 'm-10',
          author: { kind: 'agent', agentId: 'a1' },
          agentName: 'Builder',
          provider: 'claude',
          status: 'done',
          createdAt: 1_700_000_100_000,
          parts: [{ type: 'text', text: 'Done implementing API.' }],
        },
      ],
      agentState: {},
      worktrees: {},
    },
  ];

  it('renders static SVG map, hub HTML, nav bar, OG summary, and Markdown while excluding private/pending data', () => {
    const taskFiles = projectTaskFileMap(['c-1', 'c-2']);
    const svg = renderStaticProjectMapSvg({ board, threads, taskFiles, t: en });
    expect(svg).toContain('<svg');
    expect(svg).toContain('relay-share-page:task-1.html');
    expect(svg).toContain('relay-share-page:task-2.html');
    expect(svg).toContain('<clipPath id="share-node-title-1">');
    expect(svg).toContain('clip-path="url(#share-node-title-1)"');
    expect(svg).toContain('<title>Build API</title>');

    // CJK visual-width truncation keeps long Traditional Chinese titles inside fixed-width SVG nodes with `…`
    expect(clipSvgLabel('', 21)).toBe('');
    expect(clipSvgLabel('核心戰鬥', 0)).toBe('');
    expect(clipSvgLabel('Short title', 21)).toBe('Short title');
    expect(clipSvgLabel('🚀🔥✨🎉💡🛠️📦🔒🧪🎯🌟🚀', 12)).toMatch(/…$/);
    expect(clipSvgLabel('加入主畫面 E2E 驗收、文件更新與 Pages 部署', 21)).toMatch(/…$/);
    expect(clipSvgLabel('加入主畫面 E2E 驗收、文件更新與 Pages 部署', 21)).not.toContain('...');
    expect(clipSvgLabel('區網雙人對戰流程、輸入與大廳 QR 介面整合', 21).length).toBeLessThanOrEqual(12);
    expect(clipSvgLabel('12 職業核心戰鬥引擎與 PvE AI 擴充', 21)).toMatch(/…$/);
    const cjkSvg = renderStaticProjectMapSvg({
      board: { ...board, name: '遊戲' },
      threads: [
        {
          ...threads[0]!,
          title: '3–8 人自動降載效能最佳化、多人鏡頭與觀戰視角',
        },
      ],
      taskFiles: new Map([['c-1', 'task-1.html']]),
      t: en,
    });
    expect(cjkSvg).toContain('<title>3–8 人自動降載效能最佳化、多人鏡頭與觀戰視角</title>');
    expect(cjkSvg).toContain('…<');
    expect(cjkSvg).not.toContain('多人鏡頭與觀戰視角</text>');

    const html = renderProjectHubHtml({
      board,
      threads,
      ledger,
      sections: { goal: true, map: true, board: true, messages: true, ledger: true },
      taskFiles,
      goalFileIndices: new Map(),
      briefHtml: '<p>Full lossless brief</p>',
      boardIconSvg: '<svg></svg>',
      logoSvg: '<svg></svg>',
      linkIconSvg: '<svg></svg>',
      sharedOn: 'Shared on December 28, 2026',
      sharedDateTime: 'Dec 28, 2026',
      lang: 'en',
      t: en,
    });

    // HTML escaping & included sections
    expect(html).toContain('Release &lt;2.0&gt;');
    expect(html).toContain('Full lossless brief');
    expect(html).toContain('relay-share-page:task-1.html#msg-m-10');
    expect(html).toContain('API contract is ready.');
    expect(html).toContain('Use multi-file secret gist for project shares.');
    // Privacy assertions: never leak local roots, held messages, or non-active ledger entries
    expect(html).not.toContain('/Users/secret/private-repo');
    expect(html).not.toContain('/Users/secret/extra-private-repo');
    expect(html).not.toContain('HELD_INTERNAL_DRAFT_MUST_NOT_LEAK');
    expect(html).not.toContain('PENDING_LEDGER_MUST_NOT_LEAK');
    expect(html).not.toContain('ARCHIVED_LEDGER_MUST_NOT_LEAK');

    const nav = projectTaskNavBar({
      projectName: 'Release <2.0>',
      index: 1,
      total: 2,
      nextFile: 'task-2.html',
      t: en,
    });
    expect(nav).toContain('relay-share-page:index.html');
    expect(nav).toContain('relay-share-page:task-2.html');
    expect(nav).toContain('Release &lt;2.0&gt;');

    expect(projectShareAgents(sampleConvs)).toEqual(['claude']);
    expect(projectShareSummary({ board, threads, conversations: sampleConvs, t: en })).toContain('Claude Code');

    const md = projectMarkdown({
      board,
      threads,
      conversations: sampleConvs,
      ledger,
      sections: { goal: true, map: true, board: true, messages: true, ledger: true },
      briefText: 'Brief details',
      t: en,
    });
    expect(md).toContain('# Release <2.0>');
    expect(md).toContain('Use multi-file secret gist for project shares.');
    expect(md).not.toContain('PENDING_LEDGER_MUST_NOT_LEAK');
    expect(md).not.toContain('HELD_INTERNAL_DRAFT_MUST_NOT_LEAK');

    expect(shareScope({ kind: 'project', tasks: 2 }, en)).toBe('2 task chats');
    expect(shareScope({ kind: 'project', tasks: 0 }, en)).toBe('Overview only');
  });
});

describe('server project share routes, store persistence, and multi-page gist upload', () => {
  it('validates project share file refs, page lists, and enforces path security', async () => {
    expect(parseProjectShareFileRefs(undefined)).toEqual([]);
    expect(parseProjectShareFileRefs([{ kind: 'reply', conversationId: 'c1', messageId: 'm1', path: 'a.txt' }])).toHaveLength(1);
    expect(parseProjectShareFileRefs([{ kind: 'goal', attachmentId: 'att1', name: 'spec.pdf' }])).toHaveLength(1);
    expect(parseProjectShareFileRefs([{ kind: 'evil' }])).toBeUndefined();

    expect(parseProjectSharePages([{ file: 'task-1.html', html: '<p>ok</p>' }])).toHaveLength(1);
    expect(
      parseProjectSharePages([
        { file: 'task-1.html', html: '<p>a</p>' },
        { file: 'task-1.html', html: '<p>b</p>' },
      ]),
    ).toBeUndefined();
    expect(parseProjectSharePages([{ file: 'index.html', html: '<p>a</p>' }])).toBeUndefined();
    expect(parseProjectSharePages([{ file: 'task-1.html', html: '   ' }])).toBeUndefined();

    const cwd = tempDir('proj-share-cwd-');
    writeFileSync(join(cwd, 'report.md'), '# Report\n');
    mkdirSync(join(cwd, '.git'));
    writeFileSync(join(cwd, '.git', 'config'), '[core]\n');

    const conv: Conversation = {
      id: 'c-1',
      title: 'Task 1',
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd },
      messages: [
        { id: 'm-1', author: { kind: 'agent', agentId: 'a1' }, status: 'done', createdAt: 1, parts: [{ type: 'text', text: 'hi' }] },
      ],
      agentState: {},
      worktrees: {},
    };

    const found = await findProjectShareFiles(
      [
        { kind: 'reply', conversationId: 'c-1', messageId: 'm-1', path: 'report.md' },
        { kind: 'reply', conversationId: 'c-1', messageId: 'm-1', path: '.git/config' },
        { kind: 'reply', conversationId: 'other-conv', messageId: 'm-1', path: 'report.md' },
        { kind: 'goal', attachmentId: 'att-1', name: 'brief.pdf' },
        { kind: 'goal', attachmentId: 'att-folder', name: 'docs' },
      ],
      {
        taskConv: (id) => (id === 'c-1' ? conv : undefined),
        lookupConv: (id) => (id === 'c-1' ? conv : undefined),
        storedGoalFile: (id) =>
          id === 'att-1'
            ? { name: 'brief.pdf', bytes: Buffer.from('%PDF-1.4') }
            : id === 'att-folder'
              ? { name: 'docs', bytes: Buffer.alloc(0), files: [{ path: 'a.txt', bytes: Buffer.from('a') }] }
              : undefined,
      },
    );

    expect(found[0]!.info.problem).toBeUndefined();
    expect(found[0]!.info.size).toBe(9);
    expect(found[1]!.info.problem).toBe('outside'); // .git refused
    expect(found[2]!.info.problem).toBe('missing'); // conversation outside project refused
    expect(found[3]!.info.problem).toBeUndefined();
    expect(found[3]!.data?.toString()).toBe('%PDF-1.4');
    expect(found[4]!.info.problem).toBe('missing'); // folder goal attachment not uploaded as raw file
  });

  it('rejects invalid page names in pushPagesToGist', async () => {
    await expect(pushPagesToGist(ID, [{ name: 'task-1.html', data: Buffer.from('x') }])).rejects.toThrow('missing index.html');
    await expect(
      pushPagesToGist(ID, [
        { name: 'index.html', data: Buffer.from('x') },
        { name: '../evil.html', data: Buffer.from('y') },
      ]),
    ).rejects.toThrow('not a project share page name');
  });

  it('creates, lists, and deletes a project share via HTTP API and persists kind/groupId/tasks in SQLite', async () => {
    const dataDir = tempDir('proj-share-db-');
    const cwd = tempDir('proj-share-repo-');
    writeFileSync(join(cwd, 'notes.txt'), 'shared note content');
    const db = openDatabase(join(dataDir, 'relay.db'));
    const store = new Store(db);
    const settings = new SettingsStore(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);

    store.createGroup({ id: 'proj-1', name: 'Launch Project' });
    store.setTaskGroup('proj-1', true, 'Ship launch');
    const conv: Conversation = {
      id: 'task-conv-1',
      title: 'Backend',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Dev' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'edit', cwd },
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          status: 'done',
          createdAt: Date.now(),
          parts: [{ type: 'text', text: 'ready' }],
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);
    store.moveToGroup(conv.id, 'proj-1');

    const createdCalls: { indexHtml: string; pages: { file: string; html: string }[]; files: string[] }[] = [];
    const removedGists: string[] = [];
    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      providers,
      orchestrator,
      gists: {
        create: async () => ({ id: ID, url: `https://share.harnessrelay.app/alice/${ID}`, gistUrl: `https://gist.github.com/alice/${ID}` }),
        createProject: async (indexHtml, pages, _desc, files = []) => {
          createdCalls.push({ indexHtml, pages, files: files.map((f) => f.name) });
          return {
            id: ID,
            url: `https://share.harnessrelay.app/alice/${ID}`,
            gistUrl: `https://gist.github.com/alice/${ID}`,
            ...(files.length ? { filesGist: FILES_ID } : {}),
          };
        },
        remove: async (id) => {
          removedGists.push(id);
        },
      },
    });

    const headers = { 'Content-Type': 'application/json', Host: '127.0.0.1:8787', Origin: 'http://127.0.0.1:8787' };
    const getHeaders = { Host: '127.0.0.1:8787' };
    // 1. Check files endpoint
    const filesRes = await app.request('/api/groups/proj-1/task/share/files', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        files: [{ kind: 'reply', conversationId: 'task-conv-1', messageId: 'm1', path: 'notes.txt' }],
        taskIds: ['task-conv-1'],
      }),
    });
    expect(filesRes.status).toBe(200);
    const filesJson = (await filesRes.json()) as { files: { name: string; size?: number; problem?: string }[] };
    expect(filesJson.files).toHaveLength(1);
    expect(filesJson.files[0]!.name).toBe('notes.txt');
    expect(filesJson.files[0]!.problem).toBeUndefined();

    // 2. Create multi-page project share with linked file
    const shareRes = await app.request('/api/groups/proj-1/task/share', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        indexHtml: '<!doctype html><html><body>Project hub</body></html>',
        pages: [{ file: 'task-1.html', html: '<!doctype html><html><body><a href="relay-share-file:0">notes.txt</a></body></html>' }],
        files: [{ kind: 'reply', conversationId: 'task-conv-1', messageId: 'm1', path: 'notes.txt' }],
        taskIds: ['task-conv-1'],
      }),
    });
    expect(shareRes.status).toBe(200);
    const shared = (await shareRes.json()) as { id: string; kind?: string; groupId?: string; tasks?: number; files?: number };
    expect(shared.kind).toBe('project');
    expect(shared.groupId).toBe('proj-1');
    expect(shared.tasks).toBe(1);
    expect(shared.files).toBe(1);
    expect(createdCalls).toHaveLength(1);
    expect(createdCalls[0]!.files).toEqual(['notes.txt']);

    // 3. List shares reports live project; after turning plain, reports groupGone
    const list1 = (await (await app.request('/api/shares', { headers: getHeaders })).json()) as {
      id: string;
      kind?: string;
      groupGone?: boolean;
    }[];
    expect(list1).toHaveLength(1);
    expect(list1[0]!.kind).toBe('project');
    expect(list1[0]!.groupGone).toBeUndefined();

    store.setTaskGroup('proj-1', false);
    const list2 = (await (await app.request('/api/shares', { headers: getHeaders })).json()) as { id: string; groupGone?: boolean }[];
    expect(list2[0]!.groupGone).toBe(true);

    // 4. Rejects oversized subpage (413) and bad subpage filenames (400) and refused file (409)
    store.setTaskGroup('proj-1', true, 'Ship launch');
    const badPageRes = await app.request('/api/groups/proj-1/task/share', {
      method: 'POST',
      headers,
      body: JSON.stringify({ indexHtml: '<p>ok</p>', pages: [{ file: 'evil.html', html: '<p>x</p>' }] }),
    });
    expect(badPageRes.status).toBe(400);

    const refusedRes = await app.request('/api/groups/proj-1/task/share', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        indexHtml: '<a href="relay-share-file:0">missing</a>',
        pages: [],
        files: [{ kind: 'reply', conversationId: 'task-conv-1', messageId: 'm1', path: 'does-not-exist.txt' }],
      }),
    });
    expect(refusedRes.status).toBe(409);
    expect(((await refusedRes.json()) as { code?: string }).code).toBe(SHARE_FILE_REFUSED);

    const bigRes = await app.request('/api/groups/proj-1/task/share', {
      method: 'POST',
      headers,
      body: JSON.stringify({ indexHtml: 'x'.repeat(SHARE_MAX_BYTES + 10), pages: [] }),
    });
    expect(bigRes.status).toBe(413);

    // 5. Deleting removes files gist first, then page gist
    const delRes = await app.request(`/api/shares/${ID}`, { method: 'DELETE', headers });
    expect(delRes.status).toBe(200);
    expect(removedGists).toEqual([FILES_ID, ID]);
    expect(await (await app.request('/api/shares', { headers: getHeaders })).json()).toEqual([]);

    db.close();
  });

  it('uses single-gist create when 0 task subpages and atomic gh api gists POST when multi-page HTML fits in 10 MB', async () => {
    const okResult = (stdout: string): SpawnResult => ({
      code: 0,
      signal: null,
      stdout,
      stdoutBytes: Buffer.from(stdout),
      stdoutTruncated: false,
      stdoutSize: Buffer.byteLength(stdout),
      stderr: '',
      timedOut: false,
      aborted: false,
    });
    const calls: string[][] = [];
    const link = await shareProjectToGist('<html>hub</html>', [], 'My Project · Harness Relay', async (o) => {
      calls.push(o.args);
      return okResult(`https://gist.github.com/alice/${ID}\n`);
    });
    expect(link.id).toBe(ID);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.slice(0, 2)).toEqual(['gist', 'create']);

    // Multi-page project fitting in 10 MB uses atomic `gh api gists --method POST` with all HTML files.
    const multiCalls: { args: string[]; stdin?: string }[] = [];
    const multiLink = await shareProjectToGist(
      '<html>hub</html>',
      [{ file: 'task-1.html', html: '<html>task 1</html>' }],
      'My Project · Harness Relay',
      async (o) => {
        multiCalls.push({ args: o.args, stdin: typeof o.stdin === 'string' ? o.stdin : undefined });
        return okResult(
          JSON.stringify({
            id: ID,
            html_url: `https://gist.github.com/alice/${ID}`,
            files: [
              { filename: 'index.html', raw_url: `https://gist.githubusercontent.com/alice/${ID}/raw/index.html` },
              { filename: 'task-1.html', raw_url: `https://gist.githubusercontent.com/alice/${ID}/raw/task-1.html` },
            ],
          }),
        );
      },
    );
    expect(multiLink.id).toBe(ID);
    expect(multiCalls).toHaveLength(1);
    expect(multiCalls[0]!.args.slice(0, 4)).toEqual(['api', 'gists', '--method', 'POST']);
    const sent = JSON.parse(multiCalls[0]!.stdin!) as { files: Record<string, { content: string }> };
    expect(Object.keys(sent.files).sort()).toEqual(['index.html', 'task-1.html']);
  });

  it('gracefully drops invalid source messageId anchors in renderProjectHubHtml without throwing', () => {
    const taskFiles = new Map([['c-1', 'task-1.html']]);
    const oddBoard: TaskBoard = {
      groupId: 'g-odd',
      name: 'Odd Anchors',
      goal: 'Verify anchor guard',
      since: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000,
      threads: [{ id: 'c-1', title: 'Task 1' }],
      cards: [
        {
          id: 'card-odd',
          title: 'Card with odd messageId',
          status: 'done',
          threadId: 'c-1',
          source: { threadId: 'c-1', messageId: 'bad:id/with spaces' },
          author: { kind: 'user' },
          createdAt: 1_700_000_000_000,
          updatedAt: 1_700_000_000_000,
        },
      ],
      messages: [],
      links: [],
      pendingForUser: [],
      waiting: {},
      automations: [],
      scheduleProposals: [],
    };
    const oddLedger: ProjectLedgerEntry[] = [
      {
        id: 'l-odd',
        groupId: 'g-odd',
        category: 'decision',
        text: 'Decision with odd messageId',
        state: 'active',
        author: { kind: 'user' },
        conversationId: 'c-1',
        messageId: 'a'.repeat(200),
        createdAt: 1_700_000_000_000,
        updatedAt: 1_700_000_000_000,
      },
    ];
    const html = renderProjectHubHtml({
      board: oddBoard,
      threads: [{ id: 'c-1', title: 'Task 1', createdAt: 1, updatedAt: 1, agents: [], running: false }],
      ledger: oddLedger,
      sections: { goal: true, map: false, board: true, messages: false, ledger: true },
      taskFiles,
      messageCounts: new Map([['c-1', 1]]),
      goalFileIndices: new Map(),
      boardIconSvg: '<svg/>',
      logoSvg: '<svg/>',
      linkIconSvg: '<svg/>',
      sharedOn: 'Shared on Dec 28, 2026',
      sharedDateTime: 'Dec 28, 2026',
      lang: 'en',
      t: en,
    });
    expect(html).toContain('href="relay-share-page:task-1.html"');
    expect(html).not.toContain('bad:id');
  });

  it('escalates >10 MB multi-page project shares to stub + git plumbing and tracks orphaned gists on failure', async () => {
    const res = (code: number, stdout = '', stderr = ''): SpawnResult => ({
      code,
      signal: null,
      stdout,
      stdoutBytes: Buffer.from(stdout),
      stdoutTruncated: false,
      stdoutSize: Buffer.byteLength(stdout),
      stderr,
      timedOut: false,
      aborted: false,
    });
    const bigIndex = `<html>${'a'.repeat(5_500_000)}</html>`;
    const bigTask = `<html>${'b'.repeat(5_500_000)}</html>`;

    // 1. Without files: stub gist created, git push fails, stub delete ALSO fails -> leftover is the stub gist ID with page-leftover message.
    const calls1: string[][] = [];
    let err1: unknown;
    try {
      await shareProjectToGist(bigIndex, [{ file: 'task-1.html', html: bigTask }], 'Big Project', async (o) => {
        calls1.push([o.bin, ...o.args]);
        if (o.args[0] === '--version') return res(0, 'git version 2.40.0\n');
        if (o.args[0] === 'api' && o.args[1] === 'gists') {
          return res(0, JSON.stringify({ id: ID, html_url: `https://gist.github.com/alice/${ID}`, files: [] }));
        }
        if (o.args.includes('clone')) return res(1, '', 'clone refused');
        if (o.args[0] === 'gist' && o.args[1] === 'delete') return res(1, '', 'delete refused');
        return res(0);
      });
    } catch (e) {
      err1 = e;
    }
    expect(err1).toBeInstanceOf(ShareError);
    expect((err1 as ShareError).leftover?.id).toBe(ID);
    expect((err1 as ShareError).message).toMatch(/unfinished secret gist|已建立的空白分享 gist/);

    // 2. With filesGist: filesGist created (FILES_ID), stub page gist created (ID) & fails to push & fails to delete,
    //    filesGist IS deleted -> error MUST still propagate stub leftover (ID) so Settings tracks it!
    const extraLeftovers: string[] = [];
    const deletedIds: string[] = [];
    let gistCreateCount = 0;
    let err2: unknown;
    try {
      await shareProjectToGist(
        bigIndex,
        [{ file: 'task-1.html', html: bigTask }],
        'Big Project With Files',
        async (o) => {
          if (o.args[0] === '--version') return res(0, 'git version 2.40.0\n');
          if (o.args[0] === 'api' && o.args[1] === 'gists') {
            gistCreateCount++;
            const id = gistCreateCount === 1 ? FILES_ID : ID;
            return res(0, JSON.stringify({ id, html_url: `https://gist.github.com/alice/${id}`, files: [] }));
          }
          if (o.args[0] === 'api' && o.args[1] === `gists/${FILES_ID}`) {
            return res(
              0,
              JSON.stringify({
                id: FILES_ID,
                html_url: `https://gist.github.com/alice/${FILES_ID}`,
                files: [{ filename: 'spec.txt', raw_url: `https://gist.githubusercontent.com/alice/${FILES_ID}/raw/spec.txt` }],
              }),
            );
          }
          if (o.args.includes('clone')) {
            if (o.args.includes(`https://gist.github.com/${FILES_ID}.git`)) return res(0);
            return res(1, '', 'page clone failed');
          }
          if (o.args.includes('rev-parse')) return res(0, '1'.repeat(40));
          if (o.args.includes('symbolic-ref')) return res(0, 'refs/heads/main');
          if (o.args.includes('hash-object')) return res(0, '2'.repeat(40));
          if (o.args.includes('mktree')) return res(0, '3'.repeat(40));
          if (o.args.includes('commit-tree')) return res(0, '4'.repeat(40));
          if (o.args.includes('push')) return res(0);
          if (o.args[0] === 'gist' && o.args[1] === 'delete') {
            const delId = o.args[2]!;
            deletedIds.push(delId);
            // Stub page gist delete fails, files gist delete succeeds
            return delId === FILES_ID ? res(0) : res(1, '', 'stub delete failed');
          }
          return res(0);
        },
        [{ name: 'spec.txt', data: Buffer.from('hello') }],
        { tmpRoot: tempDir('relay-share-escalate-'), onExtraLeftover: (l) => extraLeftovers.push(l.id) },
      );
    } catch (e) {
      err2 = e;
    }
    expect(err2).toBeInstanceOf(ShareError);
    expect(deletedIds).toEqual([ID, FILES_ID]);
    expect((err2 as ShareError).leftover?.id).toBe(ID);
    expect(extraLeftovers).toEqual([]);
  });

  it('includes stored goal attachments and rejects symlinks via POST /api/groups/:id/task/share', async () => {
    const dataDir = tempDir('relay-proj-goal-data-');
    const workDir = tempDir('relay-proj-goal-work-');
    const outsideDir = tempDir('relay-proj-goal-out-');
    writeFileSync(join(outsideDir, 'secret.txt'), 'outside secret');
    if (process.platform !== 'win32') symlinkSync(join(outsideDir, 'secret.txt'), join(workDir, 'link.txt'));

    const db = openDatabase(join(dataDir, 'relay.db'));
    const store = new Store(db);
    store.createGroup({ id: 'proj-goal', name: 'Goal Attachments Project' });
    store.setTaskGroup('proj-goal', true, 'Goal with attachment');
    const attId = 'goal-att-1';
    db.prepare('INSERT INTO project_attachments(id, group_id, name, mime_type, data, folder) VALUES (?, ?, ?, ?, ?, NULL)').run(
      attId,
      'proj-goal',
      'brief-extra.md',
      'text/markdown',
      Buffer.from('# Extra Brief\n'),
    );
    const conv: Conversation = {
      id: 'task-goal-1',
      title: 'Task 1',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [{ id: 'a1', name: 'Claude', provider: 'claude', role: 'Dev' }],
      settings: { mode: 'roundtable', rounds: 1, maxHops: 2, permission: 'read-only', cwd: workDir },
      messages: [
        {
          id: 'm1',
          author: { kind: 'agent', agentId: 'a1' },
          status: 'done',
          createdAt: Date.now(),
          parts: [{ type: 'text', text: 'Done' }],
        },
      ],
      agentState: {},
      worktrees: {},
    };
    store.create(conv);
    store.moveToGroup(conv.id, 'proj-goal');

    const settings = new SettingsStore(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const uploadedNames: string[] = [];
    const app = createApp({
      store,
      hub,
      providers,
      orchestrator,
      settings,
      auth: null,
      gists: {
        create: async (_html, _desc, files) => {
          uploadedNames.push(...(files ?? []).map((f) => f.name));
          return { id: ID, url: `https://share.harnessrelay.app/alice/${ID}`, gistUrl: `https://gist.github.com/alice/${ID}` };
        },
        remove: async () => undefined,
      },
    });
    const headers = { 'Content-Type': 'application/json', Host: '127.0.0.1:8787', Origin: 'http://127.0.0.1:8787' };

    const okRes = await app.request('/api/groups/proj-goal/task/share', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        indexHtml: '<a href="relay-share-file:0">brief-extra.md</a>',
        pages: [],
        files: [{ kind: 'goal', attachmentId: attId, name: 'brief-extra.md' }],
      }),
    });
    expect(okRes.status).toBe(200);
    expect(uploadedNames).toEqual(['brief-extra.md']);

    if (process.platform !== 'win32') {
      const symRes = await app.request('/api/groups/proj-goal/task/share', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          indexHtml: '<a href="relay-share-file:0">link.txt</a>',
          pages: [],
          files: [{ kind: 'reply', conversationId: 'task-goal-1', messageId: 'm1', path: 'link.txt' }],
          taskIds: ['task-goal-1'],
        }),
      });
      expect(symRes.status).toBe(409);
      expect(((await symRes.json()) as { code?: string }).code).toBe(SHARE_FILE_REFUSED);
    }

    db.close();
  });
});

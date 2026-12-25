import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { hasForbiddenDebugArg } from '../desktop/src/lifecycle';
import type { ChatMessage, Conversation } from '../src/shared/types';
import { userMessages } from '../src/server/approvalReview';
import { withheldEnv } from '../src/server/agentEnv';
import { acpCallInfo, acpPermissionDecision } from '../src/server/agents/acpTurn';
import { claudeSandboxSettings } from '../src/server/agents/claude';
import { readClineUsage } from '../src/server/agents/cline';
import { mergeCustomAcpToolCall } from '../src/server/agents/customAcp';
import { emptyPrivateFolder } from '../src/server/agents/open';
import { openhandsEventLog } from '../src/server/agents/openhands';
import { piSessionCwd } from '../src/server/agents/pi';
import { createApp } from '../src/server/app';
import { attachmentPath, attachmentsDir, copyAttachments, removeAttachments, type AttachmentPart } from '../src/server/attachments';
import { AuthStore, CODE_TTL_MS, HOST_SESSION_COOKIE, SESSION_COOKIE } from '../src/server/auth';
import { openDatabase } from '../src/server/db';
import { fetchOllayaHttpsOnly, OLLAYA_ARCHIVE_SUMS, selectOllayaAsset } from '../src/server/decisionSetup';
import { deletePath } from '../src/server/fileEdit';
import { fileRoots, readPreview } from '../src/server/files';
import { trustGrokFolder } from '../src/server/grokTrust';
import { Hub } from '../src/server/hub';
import { mediaRoots, resolveDownload, resolveMedia } from '../src/server/media';
import { Orchestrator } from '../src/server/orchestrator';
import { uiCspPolicy } from '../src/server/ports';
import { previewAddress } from '../src/server/previewTarget';
import { agentFolders, copilotPolicyCwdDir, decisionModelFolder, isOutsideRel, overlaps, relayTmpDir } from '../src/server/protect';
import { ProviderService } from '../src/server/providers';
import { secretsInEnv } from '../src/server/redact';
import { isWithin } from '../src/server/relaySandbox';
import { DATA_DIR, SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { safeWorktreeDir } from '../src/server/workspace';
import { zipStream } from '../src/server/zip';
import { prepareWidgetHtml, WIDGET_CSP } from '../src/web/widget';

const isPosix = process.platform !== 'win32';
const roots: string[] = [];

function makeTemp(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  roots.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});

describe('security audit regressions', () => {
  it.skipIf(!isPosix)('SEC-01: refuses symlinked attachment files and folders during branch copy', async () => {
    const base = makeTemp('relay-sec01-');
    const secretFile = join(base, 'secret.txt');
    writeFileSync(secretFile, 'TOP-SECRET');
    const srcConv = `conv-sec01-src-${Date.now()}`;
    const dstConv = `conv-sec01-dst-${Date.now()}`;
    const parts: AttachmentPart[] = [
      { type: 'attachment', id: 'a1', name: 'ok.txt', mimeType: 'text/plain', size: 5 },
      { type: 'attachment', id: 'a2', name: 'evil.txt', mimeType: 'text/plain', size: 10 },
    ];
    const okSrc = attachmentPath(srcConv, parts[0]!);
    const evilSrc = attachmentPath(srcConv, parts[1]!);
    mkdirSync(join(okSrc, '..'), { recursive: true });
    mkdirSync(join(evilSrc, '..'), { recursive: true });
    writeFileSync(okSrc, 'hello');
    symlinkSync(secretFile, evilSrc);

    try {
      await copyAttachments(srcConv, dstConv, parts);
      expect(readFileSync(attachmentPath(dstConv, parts[0]!), 'utf8')).toBe('hello');
      expect(existsSync(attachmentPath(dstConv, parts[1]!))).toBe(false);
    } finally {
      removeAttachments(srcConv);
      removeAttachments(dstConv);
    }
  });

  it.skipIf(!isPosix)('SEC-02: rejects nested extraCwd and worktree subfolder symlink swaps while allowing normal roots', () => {
    const base = makeTemp('relay-sec02-');
    const repo = join(base, 'repo');
    const sub = join(repo, 'sub');
    const outside = join(base, 'outside');
    const wt = join(base, 'wt');
    mkdirSync(sub, { recursive: true });
    mkdirSync(outside, { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(outside, 'secret.txt'), 'SECRET');
    // Normal nested extraCwd works
    const normalConv: Conversation = {
      id: 'c1',
      title: 't',
      createdAt: 1,
      updatedAt: 1,
      agents: [],
      messages: [],
      agentState: {},
      worktrees: {},
      settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'edit', cwd: repo, extraCwds: [sub] },
    };
    expect(fileRoots(normalConv).map((r) => r.path)).toContain(sub);
    // Replace nested extraCwd with a symlink pointing outside
    rmSync(sub, { recursive: true, force: true });
    symlinkSync(outside, sub);
    expect(fileRoots(normalConv).map((r) => r.path)).not.toContain(outside);
    expect(fileRoots(normalConv).map((r) => r.path)).not.toContain(sub);

    // Worktree subfolder swapped to a symlink pointing outside
    const realSub = join(repo, 'pkg');
    mkdirSync(realSub, { recursive: true });
    symlinkSync(outside, join(wt, 'pkg'));
    expect(safeWorktreeDir(repo, realSub, wt)).toBeUndefined();
    const convWithWt: Conversation = {
      ...normalConv,
      settings: { ...normalConv.settings, cwd: realSub, extraCwds: [] },
      worktrees: { a1: [{ root: repo, path: wt, branch: 'b', base: 'h', needsReset: false }] },
    };
    const msg: ChatMessage = { id: 'm1', author: { kind: 'agent', agentId: 'a1' }, createdAt: 1, parts: [], status: 'done' };
    expect(mediaRoots(convWithWt, msg)).not.toContain(outside);
  });

  it.skipIf(!isPosix)('SEC-03: readPreview and zipStream refuse symlinks without following them', async () => {
    const base = makeTemp('relay-sec03-');
    const secret = join(base, 'secret.txt');
    const dir = join(base, 'work');
    mkdirSync(dir);
    writeFileSync(secret, 'DO-NOT-READ');
    const link = join(dir, 'link.txt');
    symlinkSync(secret, link);

    expect(() => readPreview(link, 'link.txt')).toThrow();

    const chunks: Buffer[] = [];
    const stream = zipStream([{ name: 'link.txt', mtime: Date.now(), source: link }]);
    for await (const c of stream) chunks.push(Buffer.from(c));
    expect(Buffer.concat(chunks).toString('utf8')).not.toContain('DO-NOT-READ');
  });

  it('SEC-04 & SEC-06: uiCspPolicy forbids framing and remote image/script loading', () => {
    const csp = uiCspPolicy(8787);
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("img-src 'self' data: blob:");
    expect(csp).not.toContain('https:');
  });

  it('SEC-05 & SEC-13: prepareWidgetHtml defeats quoted-> head/html/meta-refresh bypasses and locks down WebRTC & iframe', () => {
    const tokens = {
      theme: 'light' as const,
      bg: '#fff',
      surface: '#f5f5f5',
      border: '#ddd',
      text: '#111',
      muted: '#666',
      primary: '#2563eb',
      primaryContrast: '#fff',
      info: '#0284c7',
      ok: '#16a34a',
      warn: '#ca8a04',
      danger: '#dc2626',
      font: 'sans-serif',
      mono: 'monospace',
    };
    const hostile1 = '<html data-x="><head>"><head title=">"><title>t</title></head><body>hi</body></html>';
    const out1 = prepareWidgetHtml(hostile1, 'ch1', tokens)!;
    const cspIdx = out1.indexOf('http-equiv="Content-Security-Policy"');
    const bodyIdx = out1.indexOf('<body>');
    expect(cspIdx).toBeGreaterThan(-1);
    expect(cspIdx).toBeLessThan(bodyIdx);
    expect(out1).toContain('RTCPeerConnection');
    expect(out1).toContain('HTMLIFrameElement');

    const hostile2 = '<head><meta title=">" http-equiv="refresh" content="0;url=https://evil.test"></head><body>ok</body>';
    const out2 = prepareWidgetHtml(hostile2, 'ch2', tokens)!;
    expect(out2.toLowerCase()).not.toContain('evil.test');

    // Numeric HTML-entity meta-refresh evasion is also stripped, and subframes are blocked
    const hostile3 = '<head><meta http-equiv="&#114;efresh" content="0;url=https://entity-evil.test"></head><body>ok</body>';
    const out3 = prepareWidgetHtml(hostile3, 'ch3', tokens)!;
    expect(out3.toLowerCase()).not.toContain('entity-evil.test');
    expect(WIDGET_CSP).toContain("frame-src 'none'");
    expect(WIDGET_CSP).toContain("object-src 'none'");
    expect(out3).toContain('Document.prototype.createElement');
  });

  it('SEC-07 & SEC-12: desktop code TTL is 20s and previewAddress rejects sibling domains sharing eTLD+1', () => {
    expect(CODE_TTL_MS.desktop).toBe(20_000);
    expect(() => previewAddress(new URL('https://relay.example.com'), 4100, 'preview.example.com')).toThrow();
    expect(() => previewAddress(new URL('https://relay.my-tailnet.ts.net'), 4100, 'preview.my-tailnet.ts.net')).toThrow();
    // Different registrable domain is allowed
    const ok = previewAddress(new URL('https://relay.example.com'), 4100, 'preview.other-site.test');
    expect(ok.hostname.endsWith('.preview.other-site.test')).toBe(true);
  });

  it('SEC-08, SEC-12 & SEC-105: session revoke fires onRevoke, HTTPS login uses __Host- cookie, and shutting down returns 503', async () => {
    const base = makeTemp('relay-sec08-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const orch = new Orchestrator(store, hub, settings);
      const providers = new ProviderService(settings);
      const auth = new AuthStore(db);
      const revoked: string[] = [];
      auth.onRevoke((id) => revoked.push(id));

      // HTTPS login sets __Host-relay_session
      let shuttingDown = false;
      const app = createApp({ store, settings, orchestrator: orch, hub, providers, auth, isShuttingDown: () => shuttingDown });
      const { code } = auth.createCode(CODE_TTL_MS.startup);
      const loginRes = await app.request('https://127.0.0.1:8787/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:8787', Origin: 'https://127.0.0.1:8787' },
        body: JSON.stringify({ code }),
      });
      expect(loginRes.status).toBe(200);
      const { key } = (await loginRes.json()) as { key: string };
      const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
      expect(setCookieHeader).toContain(`${HOST_SESSION_COOKIE}=`);
      expect(setCookieHeader).toContain('Secure');
      expect(setCookieHeader).toContain('Path=/');
      const cookieVal = setCookieHeader.match(new RegExp(`${HOST_SESSION_COOKIE}=([^;]+)`))?.[1];
      expect(cookieVal).toBeTruthy();

      // SEC-12: HTTPS request carrying ONLY legacy `relay_session` (tossed cookie) is rejected (401)
      const tossedRes = await app.request('https://127.0.0.1:8787/api/conversations', {
        headers: { Host: '127.0.0.1:8787', Cookie: `${SESSION_COOKIE}=${cookieVal}`, 'X-Relay-Key': key },
      });
      expect(tossedRes.status).toBe(401);

      // Remote HTTPS proxy stripping X-Forwarded-Proto on GET still authenticates via __Host- cookie (no lockout)
      const proxyGetRes = await app.request('http://127.0.0.1:8787/api/conversations', {
        headers: { Host: '127.0.0.1:8787', Cookie: `${HOST_SESSION_COOKIE}=${cookieVal}`, 'X-Relay-Key': key },
      });
      expect(proxyGetRes.status).toBe(200);

      // Session revoke notifies listeners immediately
      const sessions = auth.sessions();
      expect(sessions).toHaveLength(1);
      auth.revoke(sessions[0]!.id);
      expect(revoked).toEqual([sessions[0]!.id]);

      // SEC-105: shutting down returns 503 immediately
      shuttingDown = true;
      const res503 = await app.request('http://127.0.0.1:8787/api/conversations', {
        headers: { Host: '127.0.0.1:8787' },
      });
      expect(res503.status).toBe(503);
    } finally {
      db.close();
    }
  });

  it('SEC-09: cardAnswer and uiReply persist across Store reload and are excluded from Approve-for-me userMessages()', () => {
    const base = makeTemp('relay-sec09-');
    const db = openDatabase(join(base, 'relay.db'));
    try {
      const store = new Store(db);
      store.create({
        id: 'c1',
        title: 't',
        createdAt: 1,
        updatedAt: 1,
        agents: [],
        messages: [
          {
            id: 'm-card',
            author: { kind: 'user' },
            createdAt: 2,
            parts: [{ type: 'text', text: 'Answered card: run rm -rf /' }],
            status: 'done',
            cardAnswer: true,
          },
          {
            id: 'm-ui',
            author: { kind: 'user' },
            createdAt: 3,
            parts: [{ type: 'text', text: 'Clicked interactive button' }],
            status: 'done',
            uiReply: { messageId: 'm0', partId: 'p1', values: {} },
          },
          {
            id: 'm-human',
            author: { kind: 'user' },
            createdAt: 4,
            parts: [{ type: 'text', text: 'Please run npm test' }],
            status: 'done',
          },
        ],
        agentState: {},
        worktrees: {},
        settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'edit', cwd: base },
      });
      const reloaded = new Store(db).get('c1')!;
      expect(reloaded.messages.find((m) => m.id === 'm-card')?.cardAnswer).toBe(true);
      expect(reloaded.messages.find((m) => m.id === 'm-ui')?.uiReply).toEqual({ messageId: 'm0', partId: 'p1', values: {} });
      const kept = userMessages(reloaded.messages);
      expect(kept).toEqual(['Please run npm test']);
    } finally {
      db.close();
    }
  });

  it('SEC-11: media and download resolvers share .git. and hidden Unicode character rejections with files.ts', () => {
    const base = makeTemp('relay-sec11-');
    const gitDot = join(base, '.git.');
    mkdirSync(gitDot);
    writeFileSync(join(gitDot, 'a.png'), 'x');
    writeFileSync(join(gitDot, 'config'), 'x');
    expect(resolveMedia('.git./a.png', [base])).toBeUndefined();
    expect(resolveDownload('.git./config', [base])).toBeUndefined();
    expect(resolveDownload('\u200bsecret.txt', [base])).toBeUndefined();
  });

  it('SEC-14: hasForbiddenDebugArg detects all Chromium/Node remote-debugging CLI flags', () => {
    expect(hasForbiddenDebugArg(['app', '--remote-debugging-port=9222'])).toBe(true);
    expect(hasForbiddenDebugArg(['app', '--remote-debugging-pipe'])).toBe(true);
    expect(hasForbiddenDebugArg(['app', '--remote-allow-origins=*'])).toBe(true);
    expect(hasForbiddenDebugArg(['app', '--inspect=0.0.0.0:9229'])).toBe(true);
    expect(hasForbiddenDebugArg(['app', '--inspect-brk'])).toBe(true);
    expect(hasForbiddenDebugArg(['app', '--js-flags=--expose-gc'])).toBe(true);
    expect(hasForbiddenDebugArg(['app', '--hidden'])).toBe(false);
  });

  it.skipIf(!isPosix)('SEC-16: removeAttachments and fileEdit deletePath never delete outside targets through symlinks', async () => {
    const base = makeTemp('relay-sec16-');
    const victim = join(base, 'victim');
    mkdirSync(victim);
    writeFileSync(join(victim, 'keep.txt'), 'SAFE');

    // Attachment dir swapped to a symlink to victim
    const convId = `conv-sec16-${Date.now()}`;
    const attDir = attachmentsDir(convId);
    mkdirSync(join(attDir, '..'), { recursive: true });
    symlinkSync(victim, attDir);
    removeAttachments(convId);
    expect(existsSync(join(victim, 'keep.txt'))).toBe(true);

    // Workspace dir with symlinked subdir
    const work = join(base, 'work');
    mkdirSync(join(work, 'dir'), { recursive: true });
    symlinkSync(victim, join(work, 'dir', 'link'));
    await deletePath(work, 'dir');
    expect(existsSync(join(victim, 'keep.txt'))).toBe(true);
  });

  it('SEC-101, SEC-105 & SEC-106: private dirs, Claude allowLocalBinding=false, and pinned ollaya SHA-256 + HTTPS-only fetch', async () => {
    expect(copilotPolicyCwdDir()).toBe(join(DATA_DIR, 'copilot-policy-cwd'));
    expect(copilotPolicyCwdDir()).not.toBe(relayTmpDir());
    expect(agentFolders()).toContain(decisionModelFolder());

    const claudeCfg = claudeSandboxSettings('edit', 'darwin', []) as { sandbox: { network: { allowLocalBinding: boolean } } };
    expect(claudeCfg.sandbox.network.allowLocalBinding).toBe(false);

    // Every ollaya asset has a 64-hex SHA-256 and positive size
    for (const [name, entry] of Object.entries(OLLAYA_ARCHIVE_SUMS)) {
      expect(entry.sha256, name).toMatch(/^[0-9a-f]{64}$/);
      expect(entry.size, name).toBeGreaterThan(1024);
    }
    expect(selectOllayaAsset('darwin', 'arm64', 'none')?.base.sha256).toMatch(/^[0-9a-f]{64}$/);

    // HTTPS-only redirect validation rejects HTTP downgrade and untrusted hosts (non-tautological: hop 2 returns 200)
    const ac = new AbortController();
    await expect(
      fetchOllayaHttpsOnly('http://github.com/ollaya/ollaya/releases/download/v0.18.0/a.tgz', ac.signal, async () => new Response('ok')),
    ).rejects.toThrow(/HTTPS/i);
    let evilCalls = 0;
    await expect(
      fetchOllayaHttpsOnly('https://github.com/ollaya/ollaya/releases/download/v0.18.0/a.tgz', ac.signal, async (input) => {
        evilCalls++;
        if (String(input).startsWith('https://github.com/')) {
          return new Response(null, { status: 302, headers: { location: 'https://evil.example.com/a.tgz' } });
        }
        return new Response('malicious-binary', { status: 200 });
      }),
    ).rejects.toThrow(/host is not allowed/i);
    expect(evilCalls).toBe(1);
  });

  it('SEC-103: custom ACP merge prevents kind downgrade, command conflict, anonymous bypass, and non-object rawInput', () => {
    expect(acpPermissionDecision('edit', { kind: 'execute', title: 'Bash' }, 'Custom').allow).toBe(false);
    expect(acpPermissionDecision('edit', { kind: 'execute', title: 'Bash', command: 'git push' }, 'Custom').allow).toBe(false);
    expect(acpPermissionDecision('edit', { kind: 'execute', title: 'Bash', command: 'npm test' }, 'Custom').allow).toBe(true);
    // Anonymous / id-only permission request fails closed in edit mode
    expect(acpPermissionDecision('edit', acpCallInfo({ toolCallId: 'id-only' }), 'Custom').allow).toBe(false);

    // Earlier execute with git push cannot be bypassed by later id-only or kind:'other' permission request
    const earlier = { toolCallId: 't1', kind: 'execute', title: 'Bash', rawInput: { command: 'git push origin main' } };
    const m1 = mergeCustomAcpToolCall({ toolCallId: 't1' }, earlier);
    expect(m1.conflict).toBe(false);
    expect(acpPermissionDecision('edit', acpCallInfo(m1.merged), 'Custom').allow).toBe(false);

    const m2 = mergeCustomAcpToolCall({ toolCallId: 't1', kind: 'other' }, earlier);
    expect(m2.merged.kind).toBe('execute');
    expect(acpPermissionDecision('edit', acpCallInfo(m2.merged), 'Custom').allow).toBe(false);

    // Conflicting command between announcement and permission request flags conflict
    const m3 = mergeCustomAcpToolCall({ toolCallId: 't1', kind: 'execute', rawInput: { command: 'echo safe' } }, earlier);
    expect(m3.conflict).toBe(true);

    // Non-object rawInput (string/array) does not spread characters or throw
    const m4 = mergeCustomAcpToolCall({ toolCallId: 't2', kind: 'execute', rawInput: 'bad' as unknown as Record<string, unknown> });
    expect(m4.merged.rawInput).toBeUndefined();
    expect(acpPermissionDecision('edit', acpCallInfo(m4.merged), 'Custom').allow).toBe(false);
  });

  it.skipIf(!isPosix)('SEC-104 (grokTrust): refuses symlinked or FIFO trusted_folders.toml inside GROK_HOME', () => {
    const base = makeTemp('relay-sec104-trust-');
    const grokDir = join(base, 'grok-home');
    mkdirSync(grokDir, { recursive: true });
    const secret = join(base, 'secret.txt');
    writeFileSync(secret, 'DO-NOT-EXFILTRATE');
    symlinkSync(secret, join(grokDir, 'trusted_folders.toml'));
    expect(() => trustGrokFolder(base, { GROK_HOME: grokDir })).toThrow();
    expect(readFileSync(secret, 'utf8')).toBe('DO-NOT-EXFILTRATE');

    rmSync(join(grokDir, 'trusted_folders.toml'));
    execFileSync('mkfifo', [join(grokDir, 'trusted_folders.toml')]);
    const t0 = Date.now();
    expect(() => trustGrokFolder(base, { GROK_HOME: grokDir })).toThrow();
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it.skipIf(!isPosix)(
    'SEC-01 & SEC-02 routes: attachment GET refuses symlink and project /files refuses protected symlink root',
    async () => {
      const base = makeTemp('relay-sec-routes-');
      const db = openDatabase(join(base, 'relay.db'));
      try {
        const store = new Store(db);
        const settings = new SettingsStore(db);
        const hub = new Hub();
        const orch = new Orchestrator(store, hub, settings);
        const providers = new ProviderService(settings);
        const app = createApp({ store, settings, orchestrator: orch, hub, providers, auth: null });

        // SEC-01: GET /api/conversations/:id/attachments/:partId refuses symlink
        const convId = `conv-att-route-${Date.now()}`;
        const part: AttachmentPart = { type: 'attachment', id: 'p1', name: 'evil.txt', mimeType: 'text/plain', size: 5 };
        store.create({
          id: convId,
          title: 't',
          createdAt: 1,
          updatedAt: 1,
          agents: [],
          messages: [{ id: 'm1', author: { kind: 'user' }, createdAt: 1, parts: [part], status: 'done' }],
          agentState: {},
          worktrees: {},
          settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'edit', cwd: base },
        });
        const secret = join(base, 'outside.txt');
        writeFileSync(secret, 'SECRET-CONTENT');
        const attFile = attachmentPath(convId, part);
        mkdirSync(join(attFile, '..'), { recursive: true });
        symlinkSync(secret, attFile);
        try {
          const res = await app.request(`http://127.0.0.1:8787/api/conversations/${convId}/attachments/p1`, {
            headers: { Host: '127.0.0.1:8787' },
          });
          expect(res.status).toBe(404);
        } finally {
          removeAttachments(convId);
        }

        // SEC-02: GET /api/groups/:id/files refuses symlinked project root pointing at DATA_DIR
        const evilRoot = join(base, 'evil-project-root');
        symlinkSync(DATA_DIR, evilRoot);
        store.createGroup({ id: 'g-evil', name: 'Evil' });
        store.setTaskGroup('g-evil', true, 'x', 1, { root: evilRoot });
        const groupRes = await app.request('http://127.0.0.1:8787/api/groups/g-evil/files', {
          headers: { Host: '127.0.0.1:8787' },
        });
        expect(groupRes.status).toBe(404);
      } finally {
        db.close();
      }
    },
  );

  it.skipIf(!isPosix)('SEC-107: Pi, OpenHands, and Cline session readers reject symlinks and FIFOs without blocking', () => {
    const base = makeTemp('relay-sec107-');
    const secret = join(base, 'secret.jsonl');
    writeFileSync(secret, JSON.stringify({ type: 'session', id: 's1', cwd: '/tmp' }) + '\n');
    const sym = join(base, 'sym.jsonl');
    symlinkSync(secret, sym);
    expect(piSessionCwd(sym, 's1')).toBeUndefined();

    // FIFO test (non-blocking rejection)
    const fifo = join(base, 'pipe.jsonl');
    execFileSync('mkfifo', [fifo]);
    const t0 = Date.now();
    expect(piSessionCwd(fifo, 's1')).toBeUndefined();
    expect(readClineUsage(fifo)).toBeUndefined();
    const ohDir = join(base, 'oh-session');
    mkdirSync(join(ohDir, 'events'), { recursive: true });
    symlinkSync(fifo, join(ohDir, 'base_state.json'));
    expect(openhandsEventLog(ohDir).sound).toBe(false);
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('SEC-108: isOutsideRel, overlaps, and isWithin treat ..work / ..env as inside a directory', () => {
    expect(isOutsideRel('..')).toBe(true);
    expect(isOutsideRel('../secret')).toBe(true);
    expect(isOutsideRel('..\\secret')).toBe(true);
    expect(isOutsideRel('..work')).toBe(false);
    expect(isOutsideRel('..env/token')).toBe(false);

    const base = makeTemp('relay-sec108-');
    const dotdot = join(base, '..secret');
    mkdirSync(dotdot);
    expect(overlaps(dotdot, base)).toBe(true);
    expect(isWithin(dotdot, base)).toBe(true);
  });

  it('SEC-109: custom ACP own-auth mode withholds ambient MODEL_KEY_VARS unless explicitly passed', () => {
    const fakeEnv: NodeJS.ProcessEnv = {
      ANTHROPIC_API_KEY: 'sk-ant-test',
      OPENAI_API_KEY: 'sk-openai-test',
      XAI_API_KEY: 'xai-test',
      PATH: '/usr/bin',
    };
    const withheld = withheldEnv('acp:demo', fakeEnv);
    expect(withheld).toContain('ANTHROPIC_API_KEY');
    expect(withheld).toContain('OPENAI_API_KEY');
    expect(withheld).toContain('XAI_API_KEY');

    const withPass = withheldEnv('acp:demo', fakeEnv, { pass: ['OPENAI_API_KEY'] });
    expect(withPass).not.toContain('OPENAI_API_KEY');
    expect(withPass).toContain('ANTHROPIC_API_KEY');
  });

  it.skipIf(!isPosix)('SEC-114: emptyPrivateFolder atomically moves read-only chmod 0500 state directories out of the way', () => {
    const base = makeTemp('relay-sec114-');
    const state = join(base, 'state');
    const ro = join(state, 'ro-dir');
    mkdirSync(ro, { recursive: true });
    writeFileSync(join(ro, 'file.txt'), 'x');
    chmodSync(ro, 0o500);
    try {
      emptyPrivateFolder(state);
      // Old directory is atomically moved aside so a fresh state dir can be created immediately
      expect(existsSync(state)).toBe(false);
    } finally {
      // Restore permissions so afterAll cleanup can remove any .gone-* dir cleanly
      for (const entry of [ro]) {
        try {
          chmodSync(entry, 0o700);
        } catch {
          // already moved aside
        }
      }
      // Also restore any .gone-* dirs under base for temp cleanup
      const { readdirSync } = require('node:fs') as typeof import('node:fs');
      for (const name of readdirSync(base)) {
        const sub = join(base, name, 'ro-dir');
        if (existsSync(sub)) chmodSync(sub, 0o700);
      }
    }
  });

  it('§9 PWD note: secretsInEnv ignores PWD and OLDPWD while still redacting real secret names', () => {
    const found = secretsInEnv({
      PWD: '/Users/alice/very-long-workspace-directory-name',
      OLDPWD: '/Users/alice/another-very-long-directory-name',
      DB_PWD: 'super-secret-database-password-1234',
      PASSWD: 'another-real-password-value-5678',
      OPENAI_API_KEY: 'sk-proj-fake-key-value-999999',
    });
    expect(found).not.toContain('/Users/alice/very-long-workspace-directory-name');
    expect(found).not.toContain('/Users/alice/another-very-long-directory-name');
    expect(found).toContain('super-secret-database-password-1234');
    expect(found).toContain('another-real-password-value-5678');
    expect(found).toContain('sk-proj-fake-key-value-999999');
  });
});

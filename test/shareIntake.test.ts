import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AUTH_KEY_HEADER } from '../src/shared/auth';
import {
  IOS_SHORTCUT_CONFIG_PATH,
  IOS_SHORTCUT_NAME,
  SHARE_PAIR_VERSION,
  buildShortcutPairingPayload,
  buildShortcutRunUrl,
  formatSharedPrompt,
  inferShareMimeType,
  normalizeShareServerOrigin,
  shareIntakeClaimAllowed,
  shareIntakeDepositAllowed,
  shareTokenVerifyAllowed,
} from '../src/shared/shareIntake';
import { SHARE_INTAKE_LIMITS, type ShareIntakePayload, type ShareIntakeStatus, type ShareIntakeTokenCreated } from '../src/shared/types';
import { createApp } from '../src/server/app';
import { AuthStore, CODE_TTL_MS } from '../src/server/auth';
import { openDatabase, type Database } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { buildIosShortcutPlist, isSignedShortcutBytes, resolveIosShortcut, SIGNED_SHORTCUT_MAGIC } from '../src/server/iosShortcut';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import { SettingsStore } from '../src/server/settings';
import { ShareIntakeStore } from '../src/server/shareIntake';
import { Store } from '../src/server/store';

const HOST = { host: '127.0.0.1:8787' };

describe('shared share-intake helpers', () => {
  it('validates pairing server origins strictly', () => {
    expect(normalizeShareServerOrigin('https://my-mac.tail1234.ts.net')).toBe('https://my-mac.tail1234.ts.net');
    expect(normalizeShareServerOrigin('https://my-mac.tail1234.ts.net:8443/')).toBe('https://my-mac.tail1234.ts.net:8443');
    expect(normalizeShareServerOrigin('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787');
    expect(normalizeShareServerOrigin('http://localhost:5173')).toBe('http://localhost:5173');
    expect(normalizeShareServerOrigin('http://192.168.1.10:8787')).toBeUndefined();
    expect(normalizeShareServerOrigin('https://user:pass@my-mac.tail1234.ts.net')).toBeUndefined();
    expect(normalizeShareServerOrigin('https://my-mac.tail1234.ts.net?foo=1')).toBeUndefined();
    expect(normalizeShareServerOrigin('javascript:alert(1)')).toBeUndefined();
  });

  it('builds pairing payload and shortcuts:// run URL with proper encoding', () => {
    const payload = buildShortcutPairingPayload('https://mac.tail.ts.net/', 'hrsi_abc123');
    expect(JSON.parse(payload)).toEqual({
      relaySharePair: SHARE_PAIR_VERSION,
      url: 'https://mac.tail.ts.net',
      token: 'hrsi_abc123',
    });
    const runUrl = buildShortcutRunUrl(payload);
    expect(runUrl.startsWith('shortcuts://run-shortcut?')).toBe(true);
    // Apple Shortcuts uses RFC 3986 percent-decoding and treats '+' literally, never as space.
    expect(runUrl).toContain('name=Send%20to%20Harness%20Relay');
    expect(runUrl).not.toContain('Send+to+Harness+Relay');
    const params = new URLSearchParams(runUrl.slice('shortcuts://run-shortcut?'.length));
    expect(params.get('name')).toBe(IOS_SHORTCUT_NAME);
    expect(params.get('input')).toBe('text');
    expect(params.get('text')).toBe(payload);
  });

  it('formats shared title, text, and URL without duplicating URLs placed in text by Android', () => {
    expect(formatSharedPrompt({ title: 'Report', text: 'Check https://example.com/a', url: 'https://example.com/a' })).toBe(
      'Report\nCheck https://example.com/a',
    );
    expect(formatSharedPrompt({ title: 'Note', text: 'Note', url: 'https://example.com' })).toBe('Note\nhttps://example.com');
    expect(formatSharedPrompt({ url: 'https://example.com/doc' })).toBe('https://example.com/doc');
    expect(formatSharedPrompt({})).toBe('');
  });

  it('infers MIME types when omitted or generic', () => {
    expect(inferShareMimeType('invoice.pdf')).toBe('application/pdf');
    expect(inferShareMimeType('photo.JPG', 'application/octet-stream')).toBe('image/jpeg');
    expect(inferShareMimeType('notes.md', 'text/plain; charset=utf-8')).toBe('text/plain');
    expect(inferShareMimeType('unknown.bin')).toBe('application/octet-stream');
  });

  it('enforces pure security gates', () => {
    expect(shareTokenVerifyAllowed({ hasBearerToken: true, tokenActive: true, rateLimited: false })).toBe(true);
    expect(shareTokenVerifyAllowed({ hasBearerToken: false, tokenActive: true, rateLimited: false })).toBe(false);
    expect(shareTokenVerifyAllowed({ hasBearerToken: true, tokenActive: false, rateLimited: false })).toBe(false);
    expect(shareTokenVerifyAllowed({ hasBearerToken: true, tokenActive: true, rateLimited: true })).toBe(false);

    expect(shareIntakeDepositAllowed({ hasContent: true, fileCountOk: true, sizesOk: true, pendingUnderCap: true })).toBe(true);
    expect(shareIntakeDepositAllowed({ hasContent: false, fileCountOk: true, sizesOk: true, pendingUnderCap: true })).toBe(false);

    expect(shareIntakeClaimAllowed({ signedIn: true, exists: true, expired: false, consumed: false })).toBe(true);
    expect(shareIntakeClaimAllowed({ signedIn: false, exists: true, expired: false, consumed: false })).toBe(false);
    expect(shareIntakeClaimAllowed({ signedIn: true, exists: true, expired: true, consumed: false })).toBe(false);
    expect(shareIntakeClaimAllowed({ signedIn: true, exists: true, expired: false, consumed: true })).toBe(false);
  });
});

describe('universal iOS Shortcut template builder', () => {
  it('generates a secret-free Apple Shortcut plist with Share Sheet, pairing, and intake upload actions', () => {
    const plist = buildIosShortcutPlist();
    expect(plist).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(plist).toContain('<key>WFWorkflowTypes</key>');
    expect(plist).toContain('<string>ActionExtension</string>');
    expect(plist).toContain('relaySharePair');
    expect(plist).toContain('WFCoercionVariableAggrandizement');
    expect(plist).toContain('WFStringContentItem');
    expect(plist).toContain('is.workflow.actions.setvalueforkey');
    expect(plist).toContain('<string>File</string>');
    expect(plist).not.toContain('<key>WFJSONValues</key>');
    expect(plist).not.toContain('<string>WFURLContentItem</string>');
    expect(plist).toContain(IOS_SHORTCUT_CONFIG_PATH);
    expect(plist).toContain('/api/share-intake');
    expect(plist).toContain('openUrl');
    // Universal template MUST NEVER embed any server URL or upload token.
    expect(plist).not.toMatch(/https?:\/\/(?!www\.apple\.com\/DTDs\/PropertyList-1\.0\.dtd)/);
    expect(plist).not.toContain('hrsi_');
  });

  it('resolves external HTTPS iCloud URL, bundled AEA1 signed file, or unsigned plist fallback', () => {
    const ext = resolveIosShortcut({ env: { RELAY_IOS_SHORTCUT_URL: 'https://www.icloud.com/shortcuts/abc123' }, platform: 'linux' });
    expect(ext).toEqual({ signed: true, externalUrl: 'https://www.icloud.com/shortcuts/abc123' });

    // Rejects non-HTTPS external shortcut URLs.
    const badExt = resolveIosShortcut({
      env: { RELAY_IOS_SHORTCUT_URL: 'http://evil.example/a.shortcut' },
      platform: 'linux',
      bundledPath: '/nonexistent/path.shortcut',
    });
    expect(badExt.signed).toBe(false);
    expect(badExt.externalUrl).toBeUndefined();

    const dir = mkdtempSync(join(tmpdir(), 'relay-shortcut-test-'));
    try {
      const signedPath = join(dir, 'signed.shortcut');
      const fakeSigned = Buffer.concat([SIGNED_SHORTCUT_MAGIC, Buffer.from([1, 2, 3, 4])]);
      writeFileSync(signedPath, fakeSigned);
      expect(isSignedShortcutBytes(fakeSigned)).toBe(true);
      const fromBundle = resolveIosShortcut({ env: {}, platform: 'linux', bundledPath: signedPath });
      expect(fromBundle.signed).toBe(true);
      expect(fromBundle.bytes?.equals(fakeSigned)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('ShareIntakeStore', () => {
  let db: Database;
  let dataDir: string;
  let clock: number;
  let intake: ShareIntakeStore;

  beforeEach(() => {
    db = openDatabase(':memory:');
    dataDir = mkdtempSync(join(tmpdir(), 'relay-share-intake-'));
    clock = 1_700_000_000_000;
    intake = new ShareIntakeStore(db, { dataDir, now: () => clock });
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('stores only SHA-256 token hashes, supports revocation, and rate-limits bad attempts', () => {
    const { token, view } = intake.createToken('My iPhone');
    expect(token.startsWith('hrsi_')).toBe(true);
    expect(intake.listTokens()).toEqual([view]);

    // Plaintext token MUST NOT appear in SQLite.
    const row = db.prepare('SELECT token_hash FROM share_intake_tokens WHERE id = ?').get(view.id) as { token_hash: string };
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toHaveLength(64);

    // Valid token verifies and records lastUsedAt.
    expect(intake.verifyToken(token)).toEqual({ ok: true, tokenId: view.id });
    expect(intake.listTokens()[0]?.lastUsedAt).toBe(clock);

    // Revoking immediately invalidates the token.
    expect(intake.revokeToken(view.id)).toBe(true);
    expect(intake.listTokens()).toEqual([]);
    expect(intake.verifyToken(token)).toEqual({ ok: false });

    // 10 failures in a minute trigger rate limiting.
    for (let i = 0; i < 9; i++) expect(intake.verifyToken('hrsi_wrong')).toEqual({ ok: false });
    expect(intake.verifyToken('hrsi_wrong')).toEqual({ ok: false, rateLimited: true });

    // After 61 seconds the rate limit resets.
    clock += 61_000;
    const second = intake.createToken('iPad');
    expect(intake.verifyToken(second.token)).toEqual({ ok: true, tokenId: second.view.id });
  });

  it('enforces single-use atomic claims, expiry cleanup, filename normalization, and ignores symlinks', () => {
    const { view } = intake.createToken('iPhone');
    const content = Buffer.from('Hello PDF content');
    const deposited = intake.deposit(view.id, {
      title: 'Meeting notes',
      files: [{ name: 'notes.pdf.pdf', data: content.toString('base64') }],
    });
    expect(deposited.fileCount).toBe(1);
    const intakeDir = join(intake.rootDir, deposited.id);
    expect(existsSync(intakeDir)).toBe(true);

    // Unsigned-in caller cannot claim and leaves the intake intact.
    expect(intake.claim(deposited.id, false)).toBeUndefined();
    expect(existsSync(intakeDir)).toBe(true);

    // Claiming once succeeds, deletes staging folder on disk, and immediately purges the SQLite row.
    const claimed = intake.claim(deposited.id, true);
    expect(claimed).toBeDefined();
    expect(claimed?.title).toBe('Meeting notes');
    expect(claimed?.files).toHaveLength(1);
    expect(claimed?.files[0]?.name).toBe('notes.pdf');
    expect(claimed?.files[0]?.mimeType).toBe('application/pdf');
    expect(Buffer.from(claimed!.files[0]!.data, 'base64').toString('utf8')).toBe('Hello PDF content');
    expect(existsSync(intakeDir)).toBe(false);
    expect(db.prepare('SELECT id FROM share_intakes WHERE id = ?').get(deposited.id)).toBeUndefined();

    // Second claim is rejected (single-use).
    expect(intake.claim(deposited.id, true)).toBeUndefined();

    // Single-object `files` (as Apple Shortcuts' Set Dictionary Value emits for 1 file) and Windows reserved / long CJK names.
    const longCjk = `${'報告'.repeat(60)}.pdf`;
    const singleObj = intake.deposit(view.id, {
      files: { name: 'CON.pdf', data: Buffer.from('win-safe').toString('base64') },
    });
    const singleClaimed = intake.claim(singleObj.id, true);
    expect(singleClaimed?.files[0]?.name).toBe('file-CON.pdf');
    const cjkDep = intake.deposit(view.id, {
      files: [{ name: longCjk, data: Buffer.from('cjk-safe').toString('base64') }],
    });
    // Staging path on disk uses only the random ID (never the user filename).
    const cjkRow = db.prepare('SELECT files_json FROM share_intakes WHERE id = ?').get(cjkDep.id) as { files_json: string };
    const cjkMeta = (JSON.parse(cjkRow.files_json) as { id: string; name: string }[])[0]!;
    expect(Buffer.byteLength(cjkMeta.name, 'utf8')).toBeLessThanOrEqual(200);
    expect(cjkMeta.name.endsWith('.pdf')).toBe(true);
    expect(existsSync(join(intake.rootDir, cjkDep.id, cjkMeta.id))).toBe(true);
    expect(existsSync(join(intake.rootDir, cjkDep.id, cjkMeta.name))).toBe(false);
    expect(intake.claim(cjkDep.id, true)?.files[0]?.name).toBe(cjkMeta.name);

    // Expired intake is rejected and pruned.
    const exp = intake.deposit(view.id, { text: 'Will expire' });
    clock += SHARE_INTAKE_LIMITS.ttlMs + 1;
    expect(intake.claim(exp.id, true)).toBeUndefined();

    // Path traversal ID is always rejected.
    expect(intake.claim('../etc/passwd', true)).toBeUndefined();

    // Symlink planted in staging dir is never read (O_NOFOLLOW + fstat check).
    if (process.platform !== 'win32') {
      const sym = intake.deposit(view.id, { files: [{ name: 'real.txt', data: Buffer.from('ok').toString('base64') }] });
      const row = db.prepare('SELECT files_json FROM share_intakes WHERE id = ?').get(sym.id) as { files_json: string };
      const meta = (JSON.parse(row.files_json) as { id: string; name: string }[])[0]!;
      const target = join(intake.rootDir, sym.id, meta.id);
      rmSync(target);
      symlinkSync('/etc/hosts', target);
      const claimedSym = intake.claim(sym.id, true);
      expect(claimedSym?.files).toEqual([]);
    }
  });

  it('rejects empty deposits, excessive file counts, invalid base64, pending cap, and active token cap', () => {
    const { view } = intake.createToken('iPhone');
    expect(() => intake.deposit(view.id, {})).toThrow();
    expect(() => intake.deposit(view.id, { files: [{ name: 'a.txt', data: 'not!valid!base64!' }] })).toThrow();
    const tooMany = Array.from({ length: SHARE_INTAKE_LIMITS.maxFiles + 1 }, (_, i) => ({
      name: `f${i}.txt`,
      data: Buffer.from('x').toString('base64'),
    }));
    expect(() => intake.deposit(view.id, { files: tooMany })).toThrow();

    // Per-file limit (> 20 MB) throws HttpError 413.
    const overSingle = Buffer.alloc(SHARE_INTAKE_LIMITS.maxBytes + 1).toString('base64');
    expect(() => intake.deposit(view.id, { files: [{ name: 'big.bin', data: overSingle }] })).toThrow();

    // Total batch limit (> 50 MB across 3 × 18 MB files) throws HttpError 413.
    const chunk18 = Buffer.alloc(18 * 1024 * 1024).toString('base64');
    expect(() =>
      intake.deposit(view.id, {
        files: [
          { name: 'a.bin', data: chunk18 },
          { name: 'b.bin', data: chunk18 },
          { name: 'c.bin', data: chunk18 },
        ],
      }),
    ).toThrow();

    // Pending intakes cap (20) throws HttpError 429.
    for (let i = 0; i < SHARE_INTAKE_LIMITS.maxPendingIntakes; i++) {
      intake.deposit(view.id, { text: `batch-${i}` });
    }
    expect(() => intake.deposit(view.id, { text: 'overflow' })).toThrow();

    for (let i = 1; i < SHARE_INTAKE_LIMITS.maxActiveTokens; i++) intake.createToken(`Phone ${i}`);
    expect(() => intake.createToken('Overflow')).toThrow();
  });
});

describe('HTTP security and end-to-end API flow for phone share intake', () => {
  let db: Database;
  let dataDir: string;
  let auth: AuthStore;
  let store: Store;
  let shareIntake: ShareIntakeStore;
  let app: ReturnType<typeof createApp>;
  let phoneUrl: string | undefined;

  beforeEach(() => {
    db = openDatabase(':memory:');
    dataDir = mkdtempSync(join(tmpdir(), 'relay-share-app-'));
    const settings = new SettingsStore(db);
    store = new Store(db);
    const hub = new Hub();
    auth = new AuthStore(db);
    shareIntake = new ShareIntakeStore(db, { dataDir });
    phoneUrl = 'https://mac.tail1234.ts.net';
    app = createApp({
      extraHosts: ['mac.tail1234.ts.net'],
      phoneAddress: () => phoneUrl,
      auth,
      store,
      settings,
      hub,
      orchestrator: new Orchestrator(store, hub, settings),
      providers: new ProviderService(settings),
      shareIntake,
      iosShortcut: () => ({ signed: false, bytes: Buffer.from(buildIosShortcutPlist(), 'utf8') }),
    });
  });

  afterEach(() => {
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  });

  async function signIn(): Promise<{ cookie: string; key: string }> {
    const res = await app.request('/api/auth/login', {
      method: 'POST',
      headers: { ...HOST, 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)' },
      body: JSON.stringify({ code: auth.createCode(CODE_TTL_MS.device).code }),
    });
    expect(res.status).toBe(200);
    const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]!;
    const { key } = (await res.json()) as { key: string };
    return { cookie, key };
  }

  it('runs the full iPhone Shortcut pairing → deposit → single-use claim → revoke flow and enforces route isolation', async () => {
    const browser = await signIn();
    const browserHeaders = { ...HOST, cookie: browser.cookie, [AUTH_KEY_HEADER]: browser.key, 'content-type': 'application/json' };

    // 1. Signed-in browser checks status and creates a share token.
    const statusRes = await app.request('/api/share-intake/status', {
      headers: { ...HOST, cookie: browser.cookie, [AUTH_KEY_HEADER]: browser.key },
    });
    expect(statusRes.status).toBe(200);
    const initialStatus = (await statusRes.json()) as ShareIntakeStatus;
    expect(initialStatus.tokens).toEqual([]);
    expect(initialStatus.serverUrl).toBe('https://mac.tail1234.ts.net');

    const createRes = await app.request('/api/share-intake/tokens', {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({ label: 'iPhone 16 Pro' }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as ShareIntakeTokenCreated;
    expect(created.token.startsWith('hrsi_')).toBe(true);
    expect(JSON.parse(created.pairingPayload)).toMatchObject({
      relaySharePair: SHARE_PAIR_VERSION,
      url: 'https://mac.tail1234.ts.net',
      token: created.token,
    });

    // 2. Signed-in browser downloads the universal shortcut template via cookie alone (BROWSER_LOADS); signed-out gets 401.
    expect((await app.request('/api/share-intake/shortcut', { headers: HOST })).status).toBe(401);
    const dlRes = await app.request('/api/share-intake/shortcut', { headers: { ...HOST, cookie: browser.cookie } });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-disposition')).toContain('Send to Harness Relay.shortcut');
    expect(await dlRes.text()).toContain('<key>WFWorkflowActions</key>');

    // 3. Share token alone CANNOT access any other API route (table-driven route isolation check).
    const shareOnlyHeaders = { ...HOST, authorization: `Bearer ${created.token}`, 'content-type': 'application/json' };
    for (const [method, path] of [
      ['GET', '/api/conversations'],
      ['POST', '/api/conversations'],
      ['GET', '/api/share-intake/status'],
      ['POST', '/api/share-intake/tokens'],
      ['DELETE', `/api/share-intake/tokens/${created.view.id}`],
      ['GET', '/api/share-intake/shortcut'],
    ] as const) {
      const r = await app.request(path, {
        method,
        headers: shareOnlyHeaders,
        ...(method === 'POST' ? { body: JSON.stringify({}) } : {}),
      });
      expect(r.status, `${method} ${path} must reject share token alone`).toBe(401);
    }

    // 4. Host, Origin, and JSON Content-Type middleware still guard POST /api/share-intake.
    expect(
      (
        await app.request('/api/share-intake', {
          method: 'POST',
          headers: { host: 'evil.example', authorization: `Bearer ${created.token}`, 'content-type': 'application/json' },
          body: JSON.stringify({ text: 'hi' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/api/share-intake', {
          method: 'POST',
          headers: { ...shareOnlyHeaders, origin: 'https://evil.example' },
          body: JSON.stringify({ text: 'hi' }),
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await app.request('/api/share-intake', {
          method: 'POST',
          headers: { ...HOST, authorization: `Bearer ${created.token}`, 'content-type': 'text/plain' },
          body: 'not json',
        })
      ).status,
    ).toBe(415);

    // 5. iPhone Shortcut deposits a file using only its Bearer token (no browser cookie!).
    const depositRes = await app.request('/api/share-intake', {
      method: 'POST',
      headers: {
        host: 'mac.tail1234.ts.net',
        'x-forwarded-proto': 'https',
        authorization: `Bearer ${created.token}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        text: 'Summarize this invoice',
        files: [{ name: 'invoice.pdf', data: Buffer.from('%PDF-1.4 test').toString('base64') }],
      }),
    });
    expect(depositRes.status).toBe(201);
    const deposited = (await depositRes.json()) as { id: string; openUrl: string; fileCount: number };
    expect(deposited.fileCount).toBe(1);
    expect(deposited.openUrl).toBe(`https://mac.tail1234.ts.net/?intake=${encodeURIComponent(deposited.id)}#/new`);
    // Depositing MUST NEVER create a conversation or run an agent.
    expect((db.prepare('SELECT COUNT(*) AS n FROM conversations').get() as { n: number }).n).toBe(0);

    // 6. Claiming requires a signed-in browser (share token alone gets 401).
    expect(
      (
        await app.request(`/api/share-intake/${deposited.id}/claim`, {
          method: 'POST',
          headers: shareOnlyHeaders,
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(401);

    // Signed-in browser claims once → gets file; second claim → 404.
    const claimRes = await app.request(`/api/share-intake/${deposited.id}/claim`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({}),
    });
    expect(claimRes.status).toBe(200);
    const claimed = (await claimRes.json()) as ShareIntakePayload;
    expect(claimed.text).toBe('Summarize this invoice');
    expect(claimed.files).toHaveLength(1);
    expect(claimed.files[0]?.name).toBe('invoice.pdf');
    expect(claimed.files[0]?.mimeType).toBe('application/pdf');

    const secondClaim = await app.request(`/api/share-intake/${deposited.id}/claim`, {
      method: 'POST',
      headers: browserHeaders,
      body: JSON.stringify({}),
    });
    expect(secondClaim.status).toBe(404);

    // 7. Revoking token immediately blocks further deposits.
    const revokeRes = await app.request(`/api/share-intake/tokens/${created.view.id}`, {
      method: 'DELETE',
      headers: browserHeaders,
    });
    expect(revokeRes.status).toBe(200);
    const afterRevoke = await app.request('/api/share-intake', {
      method: 'POST',
      headers: shareOnlyHeaders,
      body: JSON.stringify({ text: 'blocked' }),
    });
    expect(afterRevoke.status).toBe(401);
  });

  it('enforces auth-before-body-read, HTTP 413 body limit, HTTP 429 rate limit, 302 external shortcut redirect, and 400 invalid serverUrl', async () => {
    const browser = await signIn();
    const browserHeaders = { ...HOST, cookie: browser.cookie, [AUTH_KEY_HEADER]: browser.key, 'content-type': 'application/json' };

    // 1. Auth-before-body-read: an oversized payload with an invalid Bearer token MUST return 401 (never 413).
    const unauthHuge = await app.request('/api/share-intake', {
      method: 'POST',
      headers: {
        ...HOST,
        authorization: 'Bearer hrsi_invalid_token',
        'content-type': 'application/json',
        'content-length': String(90 * 1024 * 1024),
      },
      body: '{}',
    });
    expect(unauthHuge.status).toBe(401);

    // 2. Valid Bearer token with oversized Content-Length hits shareIntakeBodyLimit → 413.
    const created = (await (
      await app.request('/api/share-intake/tokens', {
        method: 'POST',
        headers: browserHeaders,
        body: JSON.stringify({ label: 'iPhone' }),
      })
    ).json()) as ShareIntakeTokenCreated;
    const authHuge = await app.request('/api/share-intake', {
      method: 'POST',
      headers: {
        ...HOST,
        authorization: `Bearer ${created.token}`,
        'content-type': 'application/json',
        'content-length': String(90 * 1024 * 1024),
      },
      body: '{}',
    });
    expect(authHuge.status).toBe(413);

    // 3. Repeated bad Bearer tokens trigger HTTP 429.
    for (let i = 0; i < 9; i++) {
      const r = await app.request('/api/share-intake', {
        method: 'POST',
        headers: { ...HOST, authorization: 'Bearer hrsi_bad', 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'x' }),
      });
      expect(r.status).toBe(401);
    }
    const rateLimited = await app.request('/api/share-intake', {
      method: 'POST',
      headers: { ...HOST, authorization: 'Bearer hrsi_bad', 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'x' }),
    });
    expect(rateLimited.status).toBe(429);

    // 4. Rejects token creation with 400 when no HTTPS/loopback serverUrl can be resolved.
    phoneUrl = undefined;
    const badServerUrl = await app.request('/api/share-intake/tokens', {
      method: 'POST',
      headers: { host: 'mac.tail1234.ts.net', cookie: browser.cookie, [AUTH_KEY_HEADER]: browser.key, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Bad Origin', serverUrl: 'http://192.168.1.5:8787' }),
    });
    expect(badServerUrl.status).toBe(400);

    // 5. External iCloud Shortcut URL returns 302 redirect for signed-in browsers.
    const settings2 = new SettingsStore(db);
    const hub2 = new Hub();
    const redirectApp = createApp({
      auth,
      store,
      settings: settings2,
      hub: hub2,
      orchestrator: new Orchestrator(store, hub2, settings2),
      providers: new ProviderService(settings2),
      shareIntake,
      iosShortcut: () => ({ signed: true, externalUrl: 'https://www.icloud.com/shortcuts/universal123' }),
    });
    const redir = await redirectApp.request('/api/share-intake/shortcut', { headers: { ...HOST, cookie: browser.cookie } });
    expect(redir.status).toBe(302);
    expect(redir.headers.get('location')).toBe('https://www.icloud.com/shortcuts/universal123');
  });

  it('handles Android POST /share-target fallback safely without reading the body', async () => {
    const badHost = await app.request('/share-target', { method: 'POST', headers: { host: 'evil.example' } });
    expect(badHost.status).toBe(403);

    const res = await app.request('/share-target', { method: 'POST', headers: HOST });
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('/?share_error=sw#/new');
  });
});

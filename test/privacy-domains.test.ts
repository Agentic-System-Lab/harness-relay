/*
 * Tests for Core PR C3 (dual storage domains: `src/server/privacy/domains.ts`) and
 * Core PR C4 (dedicated sealed listener & closed operation allowlist: `src/server/privacy/sealedListener.ts`,
 * plus main-listener 404 enforcement in `src/server/app.ts`).
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { PrivacyRefusal } from '../src/server/privacy/channels';
import {
  FORBIDDEN_SEALED_SERVICES,
  MIN_READER_VERSION,
  buildDomainPaths,
  checkReaderVersion,
  disabledChannelService,
  ensureSealedDir,
  generatePairId,
  instancePrivacyConstraints,
  isValidPairId,
  validateDomainSeparation,
} from '../src/server/privacy/domains';
import {
  SEALED_CSP,
  SEALED_FORBIDDEN_OPERATIONS,
  SEALED_M3_OPERATIONS,
  SEALED_MUTATION_OPERATIONS,
  SEALED_OPERATIONS,
  SEALED_READ_OPERATIONS,
  hasForwardedHeaders,
  isMainListenerSealedPath,
  sealedOperationAllowed,
  validateSealedBind,
} from '../src/server/privacy/sealedListener';

const tmpRoot = realpathSync(mkdtempSync(join(tmpdir(), 'relay-privacy-domains-')));
process.env.RELAY_DATA_DIR = join(tmpRoot, 'app-data');

const { createApp } = await import('../src/server/app');
const { openDatabase } = await import('../src/server/db');
const { Hub } = await import('../src/server/hub');
const { Orchestrator } = await import('../src/server/orchestrator');
const { ProviderService } = await import('../src/server/providers');
const { SettingsStore } = await import('../src/server/settings');
const { Store } = await import('../src/server/store');
const { removeTree } = await import('../src/server/fsRemove');

afterAll(() => removeTree(tmpRoot, { restore: true }));

describe('Core PR C3 — Dual Storage Domains', () => {
  it('builds deterministic DomainPaths for standard and sealed domains', () => {
    const stdRoot = join(tmpRoot, 'std');
    const sealedRoot = join(tmpRoot, 'sealed');

    const std = buildDomainPaths(stdRoot, false);
    expect(std).toEqual({
      root: resolve(stdRoot),
      db: join(resolve(stdRoot), 'relay.db'),
      repos: join(resolve(stdRoot), 'repos'),
      attachments: join(resolve(stdRoot), 'attachments'),
      worktrees: join(resolve(stdRoot), 'worktrees'),
      sessions: join(resolve(stdRoot), 'sessions'),
      agentHomes: join(resolve(stdRoot), 'agent-homes'),
      sealed: false,
    });
    expect(Object.isFrozen(std)).toBe(true);

    const sealed = buildDomainPaths(sealedRoot, true);
    expect(sealed.root).toBe(resolve(sealedRoot));
    expect(sealed.db).toBe(join(resolve(sealedRoot), 'sealed.db'));
    expect(sealed.repos).toBe(join(resolve(sealedRoot), 'repos'));
    expect(sealed.attachments).toBe(join(resolve(sealedRoot), 'attachments'));
    expect(sealed.worktrees).toBe(join(resolve(sealedRoot), 'worktrees'));
    expect(sealed.sessions).toBe(join(resolve(sealedRoot), 'sessions'));
    expect(sealed.agentHomes).toBe(join(resolve(sealedRoot), 'agent-homes'));
    expect(sealed.sealed).toBe(true);

    expect(() => buildDomainPaths('   ', true)).toThrow(PrivacyRefusal);
  });

  it('validates domain separation and rejects equal, nested, containing, or symlink-aliased paths', () => {
    const stdDir = join(tmpRoot, 'sep-standard');
    const sealedDir = join(tmpRoot, 'sep-sealed');
    mkdirSync(stdDir, { recursive: true });
    mkdirSync(sealedDir, { recursive: true });

    const valid = validateDomainSeparation(stdDir, sealedDir);
    expect(valid.standardRoot).toBe(realpathSync(stdDir));
    expect(valid.sealedRoot).toBe(realpathSync(sealedDir));

    // Equal
    expect(() => validateDomainSeparation(stdDir, stdDir)).toThrow(PrivacyRefusal);
    // Sealed inside standard
    expect(() => validateDomainSeparation(stdDir, join(stdDir, 'nested-sealed'))).toThrow(PrivacyRefusal);
    // Standard inside sealed
    expect(() => validateDomainSeparation(join(sealedDir, 'nested-std'), sealedDir)).toThrow(PrivacyRefusal);
    // Empty inputs
    expect(() => validateDomainSeparation('', sealedDir)).toThrow(PrivacyRefusal);
    expect(() => validateDomainSeparation(stdDir, '  ')).toThrow(PrivacyRefusal);

    // Symlink pointing into standardDir
    const linkToStd = join(tmpRoot, 'symlink-to-std');
    symlinkSync(stdDir, linkToStd);
    expect(() => validateDomainSeparation(stdDir, linkToStd)).toThrow(PrivacyRefusal);
    expect(() => validateDomainSeparation(stdDir, join(linkToStd, 'child'))).toThrow(PrivacyRefusal);
  });

  it('refuses storesDir override outside explicit non-production tests', () => {
    const stdDir = join(tmpRoot, 'stores-std');
    const sealedDir = join(tmpRoot, 'stores-sealed');
    const storesDir = join(tmpRoot, 'stores-override');

    // Refused by default
    expect(() => validateDomainSeparation(stdDir, sealedDir, { storesDir, nodeEnv: 'test' })).toThrow(PrivacyRefusal);
    expect(() => validateDomainSeparation(stdDir, sealedDir, { storesDir, allowTestStoresDir: false, nodeEnv: 'test' })).toThrow(
      PrivacyRefusal,
    );
    // Refused in production even if allowTestStoresDir is true
    expect(() => validateDomainSeparation(stdDir, sealedDir, { storesDir, allowTestStoresDir: true, nodeEnv: 'production' })).toThrow(
      PrivacyRefusal,
    );
    // Allowed only in non-production with explicit allowTestStoresDir: true
    expect(() => validateDomainSeparation(stdDir, sealedDir, { storesDir, allowTestStoresDir: true, nodeEnv: 'test' })).not.toThrow();
  });

  it('creates sealed directory with 0700 permissions and rejects overly permissive modes or symlinks', () => {
    const fresh = join(tmpRoot, 'fresh-sealed');
    const created = ensureSealedDir(fresh);
    expect(created).toBe(realpathSync(fresh));
    if (process.platform !== 'win32') {
      expect(statSync(fresh).mode & 0o777).toBe(0o700);
    }

    // Re-checking an existing 0700 directory succeeds
    expect(ensureSealedDir(fresh)).toBe(realpathSync(fresh));

    // Symlink is refused
    const link = join(tmpRoot, 'sealed-link');
    symlinkSync(fresh, link);
    expect(() => ensureSealedDir(link)).toThrow(PrivacyRefusal);

    // Regular file is refused
    const file = join(tmpRoot, 'not-a-dir');
    writeFileSync(file, 'x');
    expect(() => ensureSealedDir(file)).toThrow(PrivacyRefusal);

    // Overly permissive directory is refused on POSIX
    if (process.platform !== 'win32') {
      const loose = join(tmpRoot, 'loose-sealed');
      mkdirSync(loose, { mode: 0o755 });
      chmodSync(loose, 0o755);
      expect(() => ensureSealedDir(loose)).toThrow(PrivacyRefusal);
    }
  });

  it('checks min_reader_version and fails closed on newer or invalid versions', () => {
    expect(MIN_READER_VERSION).toBe(1);
    expect(checkReaderVersion(1)).toEqual({ ok: true });
    expect(checkReaderVersion(1, 2)).toEqual({ ok: true });
    expect(checkReaderVersion(2, 1)).toEqual({ ok: false, required: 2, current: 1 });
    expect(checkReaderVersion(0)).toEqual({ ok: false, required: 0, current: 1 });
    expect(checkReaderVersion(-1)).toEqual({ ok: false, required: -1, current: 1 });
    expect(checkReaderVersion(1.5)).toEqual({ ok: false, required: 1.5, current: 1 });
    expect(checkReaderVersion(Number.NaN)).toEqual({ ok: false, required: Number.NaN, current: 1 });
    expect(checkReaderVersion(1, 0)).toEqual({ ok: false, required: 1, current: 0 });
  });

  it('structurally closes every forbidden service channel in the sealed domain via Proxy', async () => {
    expect(FORBIDDEN_SEALED_SERVICES).toEqual([
      'suggestions',
      'memory',
      'push',
      'alerts',
      'agentsView',
      'meeting',
      'outbox',
      'gateway',
      'share',
      'scheduler',
      'jobs',
      'preview',
    ]);

    for (const name of FORBIDDEN_SEALED_SERVICES) {
      const svc = disabledChannelService<{ run: () => void; recall: (q: string) => void; extra?: number }>(name);
      expect(() => svc.run()).toThrow(PrivacyRefusal);
      expect(() => svc.recall('secret')).toThrow(PrivacyRefusal);
      expect(() => {
        svc.extra = 1;
      }).toThrow(PrivacyRefusal);
      // Must remain safely awaitable (not a broken thenable)
      const resolved = await Promise.resolve(svc);
      expect(resolved).toBe(svc);
    }
  });

  it('generates and validates 128-bit random hex pairIds', () => {
    const a = generatePairId();
    const b = generatePairId();
    expect(a).not.toBe(b);
    expect(isValidPairId(a)).toBe(true);
    expect(isValidPairId(b)).toBe(true);
    expect(isValidPairId('0123456789abcdef0123456789abcdef')).toBe(true);
    expect(isValidPairId('0123456789ABCDEF0123456789ABCDEF')).toBe(false); // uppercase rejected
    expect(isValidPairId('short')).toBe(false);
    expect(isValidPairId('g'.repeat(32))).toBe(false);
    expect(isValidPairId('a'.repeat(31))).toBe(false);
    expect(isValidPairId('a'.repeat(33))).toBe(false);
    expect(isValidPairId(null)).toBe(false);
    expect(isValidPairId(12345)).toBe(false);
  });

  it('enforces SPLIT §5.4 instance-wide constraints while a sealed domain exists', () => {
    expect(instancePrivacyConstraints(true)).toEqual({
      allowFullAccess: false,
      allowUnsandboxedCli: false,
    });
    expect(instancePrivacyConstraints(false)).toEqual({
      allowFullAccess: true,
      allowUnsandboxedCli: true,
    });
  });
});

describe('Core PR C4 — Dedicated Sealed Listener & Closed Operation Allowlist', () => {
  it('defines strict SEALED_CSP', () => {
    expect(SEALED_CSP).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
    );
  });

  it('validates sealed bind host (loopback only) and port (valid and distinct from mainPort)', () => {
    for (const host of ['127.0.0.1', '::1', '[::1]', 'localhost', 'LOCALHOST']) {
      expect(validateSealedBind(host, 8799, 8787)).toEqual({ ok: true, host: host.toLowerCase(), port: 8799 });
    }

    for (const badHost of ['0.0.0.0', '::', '[::]', '192.168.1.5', '10.0.0.1', 'my-host.ts.net', 'example.com', '']) {
      const res = validateSealedBind(badHost, 8799, 8787);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('non-loopback');
    }

    for (const badPort of [0, -1, 65536, 1.5, Number.NaN]) {
      const res = validateSealedBind('127.0.0.1', badPort, 8787);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.reason).toBe('invalid-port');
    }

    const samePort = validateSealedBind('127.0.0.1', 8787, 8787);
    expect(samePort.ok).toBe(false);
    if (!samePort.ok) expect(samePort.reason).toBe('same-port');
  });

  it('detects reverse-proxy and Tailscale forwarding headers case-insensitively', () => {
    expect(hasForwardedHeaders({})).toBe(false);
    expect(hasForwardedHeaders({ host: '127.0.0.1:8799', 'user-agent': 'test' })).toBe(false);
    expect(hasForwardedHeaders({ 'x-forwarded-for': undefined })).toBe(false);

    for (const header of [
      'x-forwarded-for',
      'X-Forwarded-For',
      'X-FORWARDED-HOST',
      'x-forwarded-proto',
      'X-Forwarded-Port',
      'x-forwarded-prefix',
      'X-Real-IP',
      'x-real-ip',
      'Forwarded',
      'VIA',
      'tailscale-user-login',
      'Tailscale-User-Name',
      'TAILSCALE-CAP',
    ]) {
      expect(hasForwardedHeaders({ [header]: 'value' }), header).toBe(true);
      expect(hasForwardedHeaders(new Headers({ [header]: 'value' })), `Headers:${header}`).toBe(true);
    }

    expect(hasForwardedHeaders(new Headers({ host: '127.0.0.1:8799' }))).toBe(false);
  });

  it('enforces the closed operation allowlist across all listener and capability combinations', () => {
    expect(SEALED_OPERATIONS.length).toBe(
      SEALED_READ_OPERATIONS.length + SEALED_MUTATION_OPERATIONS.length + SEALED_M3_OPERATIONS.length + SEALED_FORBIDDEN_OPERATIONS.length,
    );

    // Off sealed listener: EVERYTHING refused, even read ops
    for (const op of [...SEALED_OPERATIONS, 'unknown-op']) {
      expect(sealedOperationAllowed(op, { onSealedListener: false, runtimeReady: true, exportReady: true }), op).toBe(false);
    }

    // Read/nav ops: always allowed on sealed listener regardless of runtime/export state
    for (const op of SEALED_READ_OPERATIONS) {
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: false, exportReady: false }), op).toBe(true);
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: true, exportReady: false }), op).toBe(true);
    }

    // Mutation ops: require runtimeReady
    for (const op of SEALED_MUTATION_OPERATIONS) {
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: false, exportReady: true }), op).toBe(false);
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: true, exportReady: false }), op).toBe(true);
    }

    // M3 ops: require BOTH runtimeReady and exportReady
    for (const op of SEALED_M3_OPERATIONS) {
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: false, exportReady: false }), op).toBe(false);
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: true, exportReady: false }), op).toBe(false);
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: false, exportReady: true }), op).toBe(false);
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: true, exportReady: true }), op).toBe(true);
    }

    // Always forbidden ops + unknown ops: ALWAYS refused
    for (const op of [...SEALED_FORBIDDEN_OPERATIONS, 'admin-override', '']) {
      expect(sealedOperationAllowed(op, { onSealedListener: true, runtimeReady: true, exportReady: true }), op).toBe(false);
    }
  });

  it('matches /api/sealed and /api/sealed/* cleanly', () => {
    expect(isMainListenerSealedPath('/api/sealed')).toBe(true);
    expect(isMainListenerSealedPath('/api/sealed/')).toBe(true);
    expect(isMainListenerSealedPath('/api/sealed/status')).toBe(true);
    expect(isMainListenerSealedPath('/api/sealed/chats/123?foo=1')).toBe(true);
    expect(isMainListenerSealedPath('/API/SEALED/status')).toBe(true);
    expect(isMainListenerSealedPath('/api/sealed-other')).toBe(false);
    expect(isMainListenerSealedPath('/api/privacy')).toBe(false);
  });

  it('returns HTTP 404 on the main listener for /api/sealed and /api/sealed/* regardless of method or auth', async () => {
    const db = openDatabase(':memory:');
    try {
      const settings = new SettingsStore(db);
      const store = new Store(db);
      const hub = new Hub();
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({
        auth: null,
        store,
        settings,
        hub,
        orchestrator,
        providers: new ProviderService(settings),
        folderPicker: { available: () => false, pick: async () => [] },
      });

      const paths = ['/api/sealed', '/api/sealed/', '/api/sealed/status', '/api/sealed/chats/abc'];
      for (const path of paths) {
        const getRes = await app.request(path, { headers: { host: '127.0.0.1:8787' } });
        expect(getRes.status, `GET ${path}`).toBe(404);

        const postRes = await app.request(path, {
          method: 'POST',
          headers: { host: '127.0.0.1:8787' },
        });
        expect(postRes.status, `POST ${path}`).toBe(404);
      }

      // Main listener still serves normal endpoints
      const authRes = await app.request('/api/auth', { headers: { host: '127.0.0.1:8787' } });
      expect(authRes.status).toBe(200);
    } finally {
      db.close();
    }
  });

  it('upholds SPLIT §6.1 invariant: no module in src/server/privacy/ imports extensions/server', () => {
    const privacyDir = join(__dirname, '..', 'src', 'server', 'privacy');
    const files = readdirSync(privacyDir).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const src = readFileSync(join(privacyDir, file), 'utf8');
      expect(src, `${file} must never import extensions/server`).not.toMatch(/from\s+['"][^'"]*extensions\/server(?:\.js|\.ts)?['"]/);
    }
  });
});

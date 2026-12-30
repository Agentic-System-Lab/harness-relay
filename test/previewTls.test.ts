import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isTailscaleIpv4, isValidPreviewTlsPort, normalizeDuckDnsDomain, previewTlsBindAllowed } from '../src/shared/previewDomain';
import { acmeDns01Digest, buildWildcardCsrDer, obtainWildcardCertificate } from '../src/server/acme';
import { createApp } from '../src/server/app';
import { AppPreviews } from '../src/server/appPreviews';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { previewFramePolicy } from '../src/server/ports';
import {
  cloudflareCreateAcmeTxt,
  cloudflareDeleteRecord,
  cloudflareResolveZone,
  cloudflareUpsertWildcardA,
  duckDnsClearTxt,
  duckDnsSetIp,
  duckDnsSetTxt,
} from '../src/server/previewDns';
import { PreviewTlsManager, previewProbePathMatch, previewTlsRequestAllowed } from '../src/server/previewTls';
import { ProviderService } from '../src/server/providers';
import type { SecretStore } from '../src/server/secrets';
import { SettingsStore } from '../src/server/settings';
import { Store } from '../src/server/store';
import { parseStatus } from '../src/server/tailscale';
import { serveWebApp } from '../src/server/web';

function makeMemorySecrets(): SecretStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    storage: 'encrypted',
    map,
    get: (k) => map.get(k) ?? null,
    set: (k, v) => {
      map.set(k, v);
    },
    delete: (k) => {
      map.delete(k);
    },
  };
}

/** Generates a real self-signed wildcard X.509 cert (`*.<domain>`) using openssl for offline ACME mock tests. */
function makeSelfSignedWildcardCert(domain: string, privateKeyPem: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'relay-cert-test-'));
  try {
    const keyPath = join(dir, 'key.pem');
    const confPath = join(dir, 'ext.cnf');
    const certPath = join(dir, 'cert.pem');
    writeFileSync(keyPath, privateKeyPem);
    writeFileSync(
      confPath,
      [
        '[req]',
        'distinguished_name = dn',
        'x509_extensions = v3_ext',
        'prompt = no',
        '[dn]',
        `CN = *.${domain}`,
        '[v3_ext]',
        `subjectAltName = DNS:*.${domain},DNS:${domain}`,
      ].join('\n'),
    );
    execFileSync('openssl', ['req', '-x509', '-new', '-key', keyPath, '-out', certPath, '-days', '90', '-config', confPath]);
    return execFileSync('cat', [certPath], { encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function startMockServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => unknown,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      void Promise.resolve(handler(req, res, Buffer.concat(chunks).toString('utf8'))).catch((err) => {
        res.statusCode = 500;
        res.end((err as Error).message);
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

describe('Preview TLS: DuckDNS / Cloudflare one-click auto-setup, pure-Node ACME DNS-01 & 3-step check', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it('validates Tailscale CGNAT IPv4, unprivileged ports, DuckDNS normalization, and Tailscale status parsing', () => {
    expect(isTailscaleIpv4('100.64.0.1')).toBe(true);
    expect(isTailscaleIpv4('100.127.255.254')).toBe(true);
    expect(isTailscaleIpv4('100.63.0.1')).toBe(false);
    expect(isTailscaleIpv4('100.128.0.1')).toBe(false);
    expect(isTailscaleIpv4('0.0.0.0')).toBe(false);
    expect(isTailscaleIpv4('127.0.0.1')).toBe(false);
    expect(isTailscaleIpv4('8.8.8.8')).toBe(false);

    expect(isValidPreviewTlsPort(8444)).toBe(true);
    expect(isValidPreviewTlsPort(1024)).toBe(true);
    expect(isValidPreviewTlsPort(65535)).toBe(true);
    expect(isValidPreviewTlsPort(443)).toBe(false);
    expect(isValidPreviewTlsPort(80)).toBe(false);
    expect(isValidPreviewTlsPort(0)).toBe(false);
    expect(isValidPreviewTlsPort(70000)).toBe(false);

    expect(previewTlsBindAllowed('100.100.10.5', 8444)).toBe(true);
    expect(previewTlsBindAllowed('0.0.0.0', 8444)).toBe(false);
    expect(previewTlsBindAllowed('100.100.10.5', 443)).toBe(false);

    expect(normalizeDuckDnsDomain('My-Relay')).toEqual({ ok: true, label: 'my-relay', domain: 'my-relay.duckdns.org' });
    expect(normalizeDuckDnsDomain('my-relay.duckdns.org.')).toEqual({
      ok: true,
      label: 'my-relay',
      domain: 'my-relay.duckdns.org',
    });
    expect(normalizeDuckDnsDomain('a.b.duckdns.org')).toEqual({ ok: false });
    expect(normalizeDuckDnsDomain('https://my-relay.duckdns.org')).toEqual({ ok: false });
    expect(normalizeDuckDnsDomain('')).toEqual({ ok: false });

    const ts = parseStatus(
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['fd7a:115c:a1e0::1', '100.101.20.30'] },
      }),
    );
    expect(ts).toEqual({ running: true, dnsName: 'mac.tail1234.ts.net', tailscaleIpv4: '100.101.20.30' });

    expect(previewFramePolicy(8787, 'my-relay.duckdns.org', 8444)).toBe(
      'frame-src about: http://*.localhost:8787 https://*.my-relay.duckdns.org:8444',
    );
    expect(previewFramePolicy(8787, 'my-relay.duckdns.org', 443)).toBe(
      'frame-src about: http://*.localhost:8787 https://*.my-relay.duckdns.org',
    );
  });

  it('builds a valid PKCS#10 DER wildcard CSR verifiable by OpenSSL and computes RFC 8555 DNS-01 digest', () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const csrDer = buildWildcardCsrDer('preview.example.net', privateKey);
    const out = execFileSync('openssl', ['req', '-inform', 'DER', '-verify', '-text', '-noout'], {
      input: csrDer,
      encoding: 'utf8',
    });
    expect(out).toMatch(/CN\s*=\s*\*\.preview\.example\.net/);
    expect(out).toContain('DNS:*.preview.example.net');
    expect(out).toContain('DNS:preview.example.net');

    const jwk = publicKey.export({ format: 'jwk' });
    const d1 = acmeDns01Digest('token-123', jwk);
    const d2 = acmeDns01Digest('token-123', jwk);
    expect(d1).toBe(d2);
    expect(d1).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('exercises DuckDNS and Cloudflare DNS API clients against local mock HTTP servers', async () => {
    const duckCalls: string[] = [];
    const duck = await startMockServer((req, res) => {
      duckCalls.push(req.url ?? '');
      res.statusCode = 200;
      res.end('OK');
    });
    cleanups.push(duck.close);

    const res = await duckDnsSetIp('my-relay', 'secret-duck-token-999999', '100.88.1.2', { duckDnsOrigin: duck.url });
    expect(res).toEqual({ label: 'my-relay', domain: 'my-relay.duckdns.org' });
    await duckDnsSetTxt('my-relay', 'secret-duck-token-999999', 'txt-digest', { duckDnsOrigin: duck.url });
    await duckDnsClearTxt('my-relay', 'secret-duck-token-999999', { duckDnsOrigin: duck.url });
    expect(duckCalls).toHaveLength(3);
    expect(duckCalls[0]).toContain('domains=my-relay');
    expect(duckCalls[0]).toContain('ip=100.88.1.2');
    expect(duckCalls[1]).toContain('txt=txt-digest');
    expect(duckCalls[2]).toContain('clear=true');

    const cfCalls: Array<{ method: string; url: string; auth: string | undefined; body: unknown }> = [];
    const cf = await startMockServer((req, res, body) => {
      const parsedBody = body ? JSON.parse(body) : undefined;
      cfCalls.push({ method: req.method ?? '', url: req.url ?? '', auth: req.headers.authorization, body: parsedBody });
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/client/v4/zones?name=example.net')) {
        return res.end(JSON.stringify({ success: true, result: [{ id: 'zone-42', name: 'example.net' }] }));
      }
      if (req.url?.startsWith('/client/v4/zones?')) {
        return res.end(JSON.stringify({ success: true, result: [] }));
      }
      if (req.method === 'GET' && req.url?.includes('/dns_records?type=A')) {
        return res.end(JSON.stringify({ success: true, result: [] }));
      }
      if (req.method === 'POST' && req.url?.endsWith('/dns_records')) {
        return res.end(JSON.stringify({ success: true, result: { id: 'rec-99' } }));
      }
      if (req.method === 'DELETE' && req.url?.endsWith('/dns_records/rec-99')) {
        return res.end(JSON.stringify({ success: true, result: { id: 'rec-99' } }));
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false, errors: [{ message: 'not found' }] }));
    });
    cleanups.push(cf.close);

    const zone = await cloudflareResolveZone('preview.example.net', 'cf-token-abcdef1234567890', { cloudflareOrigin: cf.url });
    expect(zone).toEqual({ zoneId: 'zone-42', zoneName: 'example.net' });
    await cloudflareUpsertWildcardA('zone-42', 'preview.example.net', '100.88.1.2', 'cf-token-abcdef1234567890', {
      cloudflareOrigin: cf.url,
    });
    const txtId = await cloudflareCreateAcmeTxt('zone-42', 'preview.example.net', 'acme-val', 'cf-token-abcdef1234567890', {
      cloudflareOrigin: cf.url,
    });
    expect(txtId).toBe('rec-99');
    await cloudflareDeleteRecord('zone-42', txtId, 'cf-token-abcdef1234567890', { cloudflareOrigin: cf.url });

    // Verify Cloudflare wildcard A record was created strictly as DNS-only (`proxied: false`)
    const aCreate = cfCalls.find((c) => c.method === 'POST' && (c.body as { type?: string })?.type === 'A');
    expect(aCreate?.body).toMatchObject({ type: 'A', name: '*.preview.example.net', content: '100.88.1.2', proxied: false });
    expect(aCreate?.auth).toBe('Bearer cf-token-abcdef1234567890');
  });

  it('completes full DuckDNS one-click setup, real HTTPS preview listener, 3-step auto-check, renew, and disable without exposing tokens', async () => {
    let nonceCounter = 0;
    let authValid = false;
    let orderFinalized = false;
    let issuedCertPem = '';
    let publishedTxt = '';
    let clearedTxt = false;
    let badNonceInjected = false;

    const acme = await startMockServer((req, res, body) => {
      const origin = acme.url;
      res.setHeader('replay-nonce', `nonce-${++nonceCounter}`);
      if (req.url === '/directory') {
        res.setHeader('content-type', 'application/json');
        return res.end(
          JSON.stringify({
            newNonce: `${origin}/new-nonce`,
            newAccount: `${origin}/new-account`,
            newOrder: `${origin}/new-order`,
          }),
        );
      }
      if (req.url === '/new-nonce') {
        res.statusCode = 200;
        return res.end();
      }
      if (req.url === '/new-account') {
        if (!badNonceInjected) {
          badNonceInjected = true;
          res.statusCode = 400;
          return res.end(JSON.stringify({ type: 'urn:ietf:params:acme:error:badNonce' }));
        }
        res.statusCode = 201;
        res.setHeader('location', `${origin}/acct/1`);
        return res.end(JSON.stringify({ status: 'valid' }));
      }
      if (req.url === '/new-order') {
        authValid = false;
        orderFinalized = false;
        res.statusCode = 201;
        res.setHeader('location', `${origin}/order/1`);
        return res.end(
          JSON.stringify({
            status: 'pending',
            authorizations: [`${origin}/authz/1`],
            finalize: `${origin}/order/1/finalize`,
          }),
        );
      }
      if (req.url === '/authz/1') {
        return res.end(
          JSON.stringify({
            status: authValid ? 'valid' : 'pending',
            challenges: [{ type: 'dns-01', url: `${origin}/chall/1`, token: 'mock-dns01-token', status: authValid ? 'valid' : 'pending' }],
          }),
        );
      }
      if (req.url === '/chall/1') {
        authValid = true;
        return res.end(JSON.stringify({ status: 'valid' }));
      }
      if (req.url === '/order/1/finalize') {
        const jws = JSON.parse(body) as { payload: string };
        const payload = JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) as { csr: string };
        expect(payload.csr.length).toBeGreaterThan(20);
        orderFinalized = true;
        return res.end(JSON.stringify({ status: 'valid', certificate: `${origin}/cert/1` }));
      }
      if (req.url === '/order/1') {
        return res.end(JSON.stringify({ status: orderFinalized ? 'valid' : 'processing', certificate: `${origin}/cert/1` }));
      }
      if (req.url === '/cert/1') {
        res.setHeader('content-type', 'application/pem-certificate-chain');
        return res.end(issuedCertPem);
      }
      res.statusCode = 404;
      res.end('not found');
    });
    cleanups.push(acme.close);

    // Pre-test obtainWildcardCertificate cleanup behavior directly as well
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    issuedCertPem = makeSelfSignedWildcardCert('direct-test.duckdns.org', privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    const direct = await obtainWildcardCertificate(
      'direct-test.duckdns.org',
      {
        setTxt: async (v) => {
          publishedTxt = v;
        },
        clearTxt: async () => {
          clearedTxt = true;
        },
      },
      { directoryUrl: `${acme.url}/directory`, waitForTxt: async () => {}, pollIntervalMs: 10 },
    );
    expect(publishedTxt).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(clearedTxt).toBe(true);
    expect(direct.expiresAt).toBeGreaterThan(Date.now());

    // Now test full PreviewTlsManager + createApp + real HTTPS listener + 3-step auto-check
    const duck = await startMockServer((_req, res) => {
      res.statusCode = 200;
      res.end('OK');
    });
    cleanups.push(duck.close);

    // Use a self-signed cert whose private key matches what we intercept? Wait: obtainWildcardCertificate generates
    // a fresh domain key, so our mock ACME server signs a real cert for that exact CSR's public key using a test CA!
    const caDir = mkdtempSync(join(tmpdir(), 'relay-acme-ca-'));
    cleanups.push(() => rmSync(caDir, { recursive: true, force: true }));
    const caKeyPath = join(caDir, 'ca.key');
    const caCertPath = join(caDir, 'ca.crt');
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      caKeyPath,
      '-out',
      caCertPath,
      '-days',
      '10',
      '-subj',
      '/CN=Relay Test CA',
    ]);

    const realAcme = await startMockServer((req, res, body) => {
      const origin = realAcme.url;
      res.setHeader('replay-nonce', `n-${++nonceCounter}`);
      if (req.url === '/directory') {
        return res.end(
          JSON.stringify({
            newNonce: `${origin}/new-nonce`,
            newAccount: `${origin}/new-account`,
            newOrder: `${origin}/new-order`,
          }),
        );
      }
      if (req.url === '/new-nonce') return res.end();
      if (req.url === '/new-account') {
        res.statusCode = 201;
        res.setHeader('location', `${origin}/acct/1`);
        return res.end(JSON.stringify({ status: 'valid' }));
      }
      if (req.url === '/new-order') {
        authValid = false;
        res.statusCode = 201;
        res.setHeader('location', `${origin}/order/1`);
        return res.end(
          JSON.stringify({
            status: 'pending',
            authorizations: [`${origin}/authz/1`],
            finalize: `${origin}/order/1/finalize`,
          }),
        );
      }
      if (req.url === '/authz/1') {
        return res.end(
          JSON.stringify({
            status: authValid ? 'valid' : 'pending',
            challenges: [{ type: 'dns-01', url: `${origin}/chall/1`, token: 'tok', status: authValid ? 'valid' : 'pending' }],
          }),
        );
      }
      if (req.url === '/chall/1') {
        authValid = true;
        return res.end(JSON.stringify({ status: 'valid' }));
      }
      if (req.url === '/order/1/finalize') {
        const jws = JSON.parse(body) as { payload: string };
        const { csr } = JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) as { csr: string };
        const csrPath = join(caDir, 'req.der');
        const outPath = join(caDir, 'leaf.pem');
        const extPath = join(caDir, 'san.ext');
        writeFileSync(csrPath, Buffer.from(csr, 'base64url'));
        writeFileSync(extPath, 'subjectAltName=DNS:*.my-relay.duckdns.org,DNS:my-relay.duckdns.org\n');
        execFileSync('openssl', [
          'x509',
          '-req',
          '-inform',
          'DER',
          '-in',
          csrPath,
          '-CA',
          caCertPath,
          '-CAkey',
          caKeyPath,
          '-CAcreateserial',
          '-out',
          outPath,
          '-days',
          '90',
          '-extfile',
          extPath,
        ]);
        issuedCertPem = execFileSync('cat', [outPath], { encoding: 'utf8' });
        return res.end(JSON.stringify({ status: 'valid', certificate: `${origin}/cert/1` }));
      }
      if (req.url === '/cert/1') return res.end(issuedCertPem);
      res.statusCode = 404;
      res.end();
    });
    cleanups.push(realAcme.close);

    const db = openDatabase(':memory:');
    cleanups.push(() => db.close());
    const secrets = makeMemorySecrets();
    const settings = new SettingsStore(db, secrets);
    const store = new Store(db);
    const hub = new Hub();
    const previews = new AppPreviews('relay');
    cleanups.push(() => previews.close());
    const dir = mkdtempSync(join(tmpdir(), 'relay-tls-work-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const webDir = join(dir, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    writeFileSync(join(dir, 'index.html'), '<h1>Tailnet Preview</h1>');
    store.create({
      id: 'conv-auto-1',
      title: 'Auto TLS',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'edit', cwd: dir },
      messages: [],
      agentState: {},
      worktrees: {},
    });

    // Pick a free ephemeral unprivileged port for the real HTTPS preview listener
    const probeSrv = await startMockServer((_q, s) => s.end());
    const freePort = Number(new URL(probeSrv.url).port);
    await probeSrv.close();

    const previewTls = new PreviewTlsManager(db, settings, previews, {
      secrets,
      acme: { directoryUrl: `${realAcme.url}/directory`, waitForTxt: async () => {}, pollIntervalMs: 10 },
      dns: { duckDnsOrigin: duck.url },
      testHooks: {
        bindHost: '127.0.0.1',
        tailscaleIp: '100.100.20.30',
        resolve4: async () => ['100.100.20.30'],
        probeConnectHost: '127.0.0.1',
        rejectUnauthorized: false,
      },
    });
    cleanups.push(() => previewTls.stop());

    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator: new Orchestrator(store, hub, settings),
      providers: new ProviderService(settings),
      previews,
      previewTls,
      extraHosts: ['mac.tail1234.ts.net'],
      previewDomain: '',
    });
    serveWebApp(app, webDir, () => {
      const d = settings.previewDomain(undefined);
      return { domain: d, port: previewTls.activeHttpsPort(d) };
    });

    const remoteHeaders = {
      host: 'mac.tail1234.ts.net',
      origin: 'https://mac.tail1234.ts.net',
      'content-type': 'application/json',
    };

    // 1. Run one-click DuckDNS automatic setup
    const setupRes = await app.request('/api/settings/preview-domain/auto', {
      method: 'POST',
      headers: remoteHeaders,
      body: JSON.stringify({
        provider: 'duckdns',
        domain: 'my-relay',
        token: 'duck-secret-token-1234567890abcd',
        port: freePort,
      }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = await setupRes.text();
    // Raw token and private keys MUST NEVER appear in HTTP responses or plaintext app_settings!
    expect(setupBody).not.toContain('duck-secret-token-1234567890abcd');
    expect(setupBody).not.toContain('BEGIN PRIVATE KEY');
    const setupView = JSON.parse(setupBody);
    expect(setupView).toMatchObject({
      effective: 'my-relay.duckdns.org',
      httpsPort: freePort,
      source: 'saved',
      detectedTailscaleIp: '100.100.20.30',
      tailscaleRunning: true,
      auto: {
        provider: 'duckdns',
        domain: 'my-relay.duckdns.org',
        port: freePort,
        targetIp: '100.100.20.30',
        hasToken: true,
        tokenMasked: '••••abcd',
        listenerActive: true,
      },
    });
    // Secrets live strictly in SecretStore
    expect(secrets.map.get('preview:auto-token')).toBe('duck-secret-token-1234567890abcd');
    expect(secrets.map.get('preview:tls-key')).toContain('BEGIN PRIVATE KEY');
    const rawMetaRow = db.prepare("SELECT value FROM app_settings WHERE key = 'preview_auto_tls'").get() as { value: string };
    expect(rawMetaRow.value).not.toContain('duck-secret-token-1234567890abcd');
    expect(rawMetaRow.value).not.toContain('BEGIN PRIVATE KEY');

    // 2. HTML CSP dynamically includes https://*.my-relay.duckdns.org:<freePort>
    const htmlRes = await app.request('/', { headers: { host: 'mac.tail1234.ts.net' } });
    expect(htmlRes.headers.get('content-security-policy')).toContain(`https://*.my-relay.duckdns.org:${freePort}`);

    // 3. Starting a remote preview returns https://p-....my-relay.duckdns.org:<freePort>
    const previewRes = await app.request('/api/conversations/conv-auto-1/preview', {
      method: 'POST',
      headers: remoteHeaders,
      body: JSON.stringify({ mode: 'static', folder: '', entry: 'index.html' }),
    });
    expect(previewRes.status).toBe(200);
    const previewSession = (await previewRes.json()) as { origin: string; url: string };
    expect(previewSession.origin).toMatch(new RegExp(`^https://p-[a-f0-9]+\\.my-relay\\.duckdns\\.org:${freePort}$`));

    // 4. Built-in preview-only HTTPS listener refuses /api/* on non-preview host with 404
    const apiStatus = await new Promise<number>((resolve, reject) => {
      const r = httpsRequest(
        {
          host: '127.0.0.1',
          port: freePort,
          path: '/api/conversations',
          headers: { Host: `mac.tail1234.ts.net:${freePort}` },
          rejectUnauthorized: false,
        },
        (resp) => {
          resp.resume();
          resolve(resp.statusCode ?? 0);
        },
      );
      r.once('error', reject);
      r.end();
    });
    expect(apiStatus).toBe(404);

    // 5. Built-in preview-only HTTPS listener serves the active preview ticket URL
    const ticketUrl = new URL(previewSession.url);
    const ticketResp = await new Promise<{ status: number; cookies: string[] }>((resolve, reject) => {
      const r = httpsRequest(
        {
          host: '127.0.0.1',
          port: freePort,
          servername: ticketUrl.hostname,
          path: ticketUrl.pathname,
          headers: { Host: ticketUrl.host },
          rejectUnauthorized: false,
        },
        (resp) => {
          resp.resume();
          resolve({ status: resp.statusCode ?? 0, cookies: resp.headers['set-cookie'] ?? [] });
        },
      );
      r.once('error', reject);
      r.end();
    });
    expect(ticketResp.status).toBe(200);
    expect(ticketResp.cookies.some((c) => c.includes('Partitioned'))).toBe(true);

    // 6. 3-step automated verification passes all 3 steps (dns, tls, proxy)!
    const checkRes = await app.request('/api/settings/preview-domain/check', {
      method: 'POST',
      headers: remoteHeaders,
      body: JSON.stringify({}),
    });
    expect(checkRes.status).toBe(200);
    const check = (await checkRes.json()) as { ok: boolean; steps: Array<{ id: string; ok: boolean }> };
    expect(check.ok).toBe(true);
    expect(check.steps.map((s) => [s.id, s.ok])).toEqual([
      ['dns', true],
      ['tls', true],
      ['proxy', true],
    ]);

    // 7. Renew reuses saved token cleanly
    const renewRes = await app.request('/api/settings/preview-domain/auto/renew', {
      method: 'POST',
      headers: remoteHeaders,
      body: JSON.stringify({}),
    });
    expect(renewRes.status).toBe(200);

    // 8. Disable stops listener, removes secrets & domain, and updates CSP
    const disableRes = await app.request('/api/settings/preview-domain/auto', {
      method: 'DELETE',
      headers: remoteHeaders,
    });
    expect(disableRes.status).toBe(200);
    const afterDisable = (await disableRes.json()) as { source: string; auto?: unknown };
    expect(afterDisable.source).toBe('unset');
    expect(afterDisable.auto).toBeUndefined();
    expect(secrets.map.size).toBe(0);

    // Helper gate invariants
    expect(previewTlsRequestAllowed(false, false)).toBe(false);
    expect(previewTlsRequestAllowed(true, false)).toBe(true);
    expect(previewTlsRequestAllowed(false, true)).toBe(true);
    expect(
      previewProbePathMatch('/.well-known/relay-preview-check/abc', { nonce: 'abc', expectedHost: 'x', expiresAt: Date.now() + 5000 }),
    ).toBe(true);
    expect(
      previewProbePathMatch('/.well-known/relay-preview-check/xyz', { nonce: 'abc', expectedHost: 'x', expiresAt: Date.now() + 5000 }),
    ).toBe(false);
  });
});

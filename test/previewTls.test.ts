import { execFileSync } from 'node:child_process';
import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify, X509Certificate, type KeyObject } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect } from 'node:tls';
import { afterEach, describe, expect, it } from 'vitest';
import { isTailscaleIpv4, isValidPreviewTlsPort, normalizeDuckDnsDomain, previewTlsBindAllowed } from '../src/shared/previewDomain';
import { acmeDns01Digest, buildWildcardCsrDer } from '../src/server/acme';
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
import {
  isLocalhostPreviewHost,
  isManagedRemotePreviewHost,
  PreviewTlsManager,
  previewProbePathMatch,
  previewTlsRequestAllowed,
  probeHostMatches,
} from '../src/server/previewTls';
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

// --- Pure-Node ASN.1 DER reader & X.509 v3 certificate signer (100% Windows/Linux/macOS safe) ---

interface DerNode {
  tag: number;
  start: number;
  end: number;
  headerLen: number;
  content: Buffer;
}

function readDer(buf: Buffer, offset = 0): DerNode {
  const tag = buf[offset]!;
  let pos = offset + 1;
  let len = buf[pos++]!;
  if (len & 0x80) {
    const count = len & 0x7f;
    len = 0;
    for (let i = 0; i < count; i++) len = (len << 8) | buf[pos++]!;
  }
  return { tag, start: offset, end: pos + len, headerLen: pos - offset, content: buf.subarray(pos, pos + len) };
}

function readDerChildren(content: Buffer): DerNode[] {
  const out: DerNode[] = [];
  let off = 0;
  while (off < content.length) {
    const node = readDer(content, off);
    out.push(node);
    off = node.end;
  }
  return out;
}

function derLen(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
const derTag = (tag: number, content: Buffer) => Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
const derSeq = (...parts: Buffer[]) => derTag(0x30, Buffer.concat(parts));
const derSet = (...parts: Buffer[]) => derTag(0x31, Buffer.concat(parts));
const derOctet = (b: Buffer) => derTag(0x04, b);
const derBitString = (b: Buffer) => derTag(0x03, Buffer.concat([Buffer.from([0x00]), b]));
const derUtcTime = (d: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const s = `${pad(d.getUTCFullYear() % 100)}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
  return derTag(0x17, Buffer.from(s, 'ascii'));
};
function derOid(oid: string): Buffer {
  const parts = oid.split('.').map(Number);
  const out = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    let v = parts[i]!;
    if (v === 0) {
      out.push(0);
      continue;
    }
    const enc: number[] = [];
    while (v > 0) {
      enc.unshift(v & 0x7f);
      v >>= 7;
    }
    for (let j = 0; j < enc.length - 1; j++) enc[j]! |= 0x80;
    out.push(...enc);
  }
  return derTag(0x06, Buffer.from(out));
}

/** Parses a PKCS#10 DER CSR, verifies its ECDSA-SHA256 self-signature, and returns its Subject length, SPKI, and SAN dNSNames. */
function inspectAndVerifyCsrDer(csrDer: Buffer): { subjectLen: number; spkiDer: Buffer; dnsNames: string[] } {
  const top = readDer(csrDer, 0);
  expect(top.tag).toBe(0x30);
  const [criNode, , sigBitNode] = readDerChildren(top.content);
  const criRaw = csrDer.subarray(criNode!.start + top.headerLen, criNode!.end + top.headerLen);
  const [, subjectNode, spkiNode, attrsNode] = readDerChildren(criNode!.content);
  const spkiDer = Buffer.from(criNode!.content.subarray(spkiNode!.start, spkiNode!.end));

  // Verify CSR self-signature with the embedded public key
  const sigDer = sigBitNode!.content.subarray(1); // skip unused-bits byte
  const pubKey = createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
  expect(verify('sha256', criRaw, pubKey, sigDer)).toBe(true);

  // Extract dNSName [2] entries from extensionRequest -> subjectAltName
  const dnsNames: string[] = [];
  if (attrsNode && attrsNode.tag === 0xa0) {
    for (const attr of readDerChildren(attrsNode.content)) {
      const [, valsSet] = readDerChildren(attr.content);
      for (const extSeq of readDerChildren(valsSet!.content)) {
        for (const ext of readDerChildren(extSeq.content)) {
          const [, octet] = readDerChildren(ext.content);
          const sanSeq = readDer(octet!.content, 0);
          for (const entry of readDerChildren(sanSeq.content)) {
            if (entry.tag === 0x82) dnsNames.push(entry.content.toString('ascii'));
          }
        }
      }
    }
  }
  return { subjectLen: subjectNode!.content.length, spkiDer, dnsNames };
}

/** Creates a pure-Node self-signed ECDSA P-256 Root CA certificate so tests verify real TLS chains with rejectUnauthorized: true. */
function makeTestCa(): { caKey: KeyObject; caSubject: Buffer; caCertPem: string } {
  const { privateKey: caKey, publicKey: caPub } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const serialBytes = Buffer.concat([Buffer.from([0x01]), randomBytes(8)]);
  const caSubject = derSeq(derSet(derSeq(derOid('2.5.4.3'), derTag(0x0c, Buffer.from('Relay Test CA', 'utf8')))));
  const now = new Date();
  const validity = derSeq(derUtcTime(new Date(now.getTime() - 60_000)), derUtcTime(new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000)));
  const derTrue = Buffer.from([0x01, 0x01, 0xff]);
  const basicConstraints = derSeq(derOid('2.5.29.19'), derTrue, derOctet(derSeq(derTrue)));
  const keyUsage = derSeq(derOid('2.5.29.15'), derTrue, derOctet(derTag(0x03, Buffer.from([0x01, 0x06]))));
  const extensions = derTag(0xa3, derSeq(basicConstraints, keyUsage));
  const spkiDer = caPub.export({ type: 'spki', format: 'der' });
  const tbs = derSeq(
    derTag(0xa0, derTag(0x02, Buffer.from([0x02]))),
    derTag(0x02, serialBytes),
    sigAlg,
    caSubject,
    validity,
    caSubject,
    spkiDer,
    extensions,
  );
  const signature = sign('sha256', tbs, caKey);
  const certDer = derSeq(tbs, sigAlg, derBitString(signature));
  const b64 = certDer.toString('base64').replace(/.{1,64}/g, '$&\n');
  return { caKey, caSubject, caCertPem: `-----BEGIN CERTIFICATE-----\n${b64}-----END CERTIFICATE-----\n` };
}

/** Signs an RFC 5280 X.509 v3 leaf certificate in pure Node.js (ECDSA P-256) under `ca` matching the CSR's SPKI & SANs. */
function signCertFromCsrPureNode(csrDer: Buffer, expectedSans: string[], ca: { caKey: KeyObject; caSubject: Buffer }): string {
  const parsed = inspectAndVerifyCsrDer(csrDer);
  // RFC 8555 §7.4 strict check: CSR SANs must match newOrder identifiers exactly, with empty Subject!
  expect(parsed.subjectLen).toBe(0);
  expect(parsed.dnsNames).toEqual(expectedSans);

  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
  const serialBytes = Buffer.concat([Buffer.from([0x01]), randomBytes(8)]);
  const subject = derSeq();
  const now = new Date();
  const notBefore = new Date(now.getTime() - 60_000);
  const notAfter = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);
  const validity = derSeq(derUtcTime(notBefore), derUtcTime(notAfter));

  const sanEntries = parsed.dnsNames.map((n) => derTag(0x82, Buffer.from(n, 'ascii')));
  const sanExt = derSeq(derOid('2.5.29.17'), derOctet(derSeq(...sanEntries)));
  const extensions = derTag(0xa3, derSeq(sanExt));

  const tbs = derSeq(
    derTag(0xa0, derTag(0x02, Buffer.from([0x02]))), // version v3
    derTag(0x02, serialBytes),
    sigAlg,
    ca.caSubject,
    validity,
    subject,
    parsed.spkiDer,
    extensions,
  );
  const signature = sign('sha256', tbs, ca.caKey);
  const certDer = derSeq(tbs, sigAlg, derBitString(signature));
  const b64 = certDer.toString('base64').replace(/.{1,64}/g, '$&\n');
  return `-----BEGIN CERTIFICATE-----\n${b64}-----END CERTIFICATE-----\n`;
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

/** Starts a strict RFC 8555 mock ACME CA that verifies CSR SANs == newOrder identifiers and signs certs in pure Node. */
async function startMockAcmeServer(opts: { failChallenge?: boolean } = {}) {
  const testCa = makeTestCa();
  let nonceSeq = 1;
  let issuedCertPem = '';
  let orderIdentifiers: string[] = [];
  let finalizeCount = 0;

  const acmeServer = await startMockServer((req, res, body) => {
    res.setHeader('Replay-Nonce', `nonce-${nonceSeq++}`);
    const path = req.url ?? '/';
    if (path === '/directory') {
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          newNonce: `${acmeServer.url}/new-nonce`,
          newAccount: `${acmeServer.url}/new-account`,
          newOrder: `${acmeServer.url}/new-order`,
        }),
      );
      return;
    }
    if (path === '/new-nonce') {
      res.statusCode = 200;
      res.end();
      return;
    }
    if (path === '/new-account') {
      res.statusCode = 201;
      res.setHeader('Location', `${acmeServer.url}/acct/1`);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'valid' }));
      return;
    }
    if (path === '/new-order') {
      const jws = JSON.parse(body) as { payload: string };
      const payload = JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) as {
        identifiers?: Array<{ type: string; value: string }>;
      };
      orderIdentifiers = (payload.identifiers ?? []).map((i) => i.value);
      res.statusCode = 201;
      res.setHeader('Location', `${acmeServer.url}/order/1`);
      res.setHeader('Content-Type', 'application/json');
      res.end(
        JSON.stringify({
          status: 'pending',
          authorizations: [`${acmeServer.url}/authz/1`],
          finalize: `${acmeServer.url}/order/1/finalize`,
        }),
      );
      return;
    }
    if (path === '/authz/1') {
      res.setHeader('Content-Type', 'application/json');
      const status = opts.failChallenge ? 'invalid' : acmeTriggered ? 'valid' : 'pending';
      res.end(
        JSON.stringify({
          status,
          challenges: [
            {
              type: 'dns-01',
              url: `${acmeServer.url}/chall/1`,
              token: 'tok-acme-123456',
              status,
              ...(opts.failChallenge ? { error: { detail: 'Simulated DNS-01 mismatch' } } : {}),
            },
          ],
        }),
      );
      return;
    }
    if (path === '/chall/1') {
      acmeTriggered = true;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ type: 'dns-01', status: 'pending' }));
      return;
    }
    if (path === '/order/1/finalize') {
      finalizeCount += 1;
      const jws = JSON.parse(body) as { payload: string };
      const payload = JSON.parse(Buffer.from(jws.payload, 'base64url').toString('utf8')) as { csr: string };
      const csrDer = Buffer.from(payload.csr, 'base64url');
      issuedCertPem = signCertFromCsrPureNode(csrDer, orderIdentifiers, testCa);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'valid', certificate: `${acmeServer.url}/cert/1` }));
      return;
    }
    if (path === '/cert/1') {
      res.setHeader('Content-Type', 'application/pem-certificate-chain');
      res.end(issuedCertPem);
      return;
    }
    res.statusCode = 404;
    res.end('not found');
  });
  let acmeTriggered = false;
  return {
    url: acmeServer.url,
    caCertPem: testCa.caCertPem,
    close: acmeServer.close,
    resetTrigger: () => {
      acmeTriggered = false;
    },
    getFinalizeCount: () => finalizeCount,
    getOrderIdentifiers: () => orderIdentifiers,
  };
}

describe('Preview TLS: DuckDNS / Cloudflare one-click auto-setup, pure-Node ACME DNS-01 & 3-step check', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    while (cleanups.length) {
      await cleanups.pop()?.();
    }
  });

  it('validates Tailscale CGNAT IPv4, ports, DuckDNS, remote-only host gate, UTF-8 probes, and Tailscale status', () => {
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

    expect(previewTlsBindAllowed('100.88.12.34', 8444)).toBe(true);
    expect(previewTlsBindAllowed('0.0.0.0', 8444)).toBe(false);
    expect(previewTlsBindAllowed('100.88.12.34', 443)).toBe(false);

    expect(normalizeDuckDnsDomain('my-relay')).toEqual({ ok: true, label: 'my-relay', domain: 'my-relay.duckdns.org' });
    expect(normalizeDuckDnsDomain('My-Relay.DuckDNS.org.')).toEqual({
      ok: true,
      label: 'my-relay',
      domain: 'my-relay.duckdns.org',
    });
    expect(normalizeDuckDnsDomain('sub.my-relay.duckdns.org')).toEqual({ ok: false });
    expect(normalizeDuckDnsDomain('example.com')).toEqual({ ok: false });

    // Strict Tailscale listener host gate rejects *.localhost, @, wrong domain, wrong port
    expect(isLocalhostPreviewHost('p-abc123.localhost:8787')).toBe(true);
    expect(isManagedRemotePreviewHost('p-abc123.localhost:8444', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('user@p-abc123.my-relay.duckdns.org:8444', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('p-abc123.my-relay.duckdns.org:9999', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('p-abc123.other.duckdns.org:8444', 'my-relay.duckdns.org', 8444)).toBe(false);
    expect(isManagedRemotePreviewHost('p-abc123.my-relay.duckdns.org:8444', 'my-relay.duckdns.org', 8444)).toBe(true);

    // Strengthened request gate & probe helpers (multi-byte UTF-8 nonces must NEVER throw RangeError)
    expect(previewTlsRequestAllowed(true, true, false, false)).toBe(false);
    expect(previewTlsRequestAllowed(false, false, true, false)).toBe(false);
    expect(previewTlsRequestAllowed(false, false, true, true)).toBe(true);
    expect(previewTlsRequestAllowed(true, false, false, false)).toBe(true);

    const probe = { nonce: 'a'.repeat(32), expiresAt: Date.now() + 10_000 };
    expect(previewProbePathMatch(`/.well-known/relay-preview-check/${'a'.repeat(32)}`, probe)).toBe(true);
    expect(previewProbePathMatch(`/.well-known/relay-preview-check/${'é'.repeat(32)}`, probe)).toBe(false);
    expect(probeHostMatches('p-check-1.example.net:443', 'p-check-1.example.net', 443)).toBe(true);
    expect(probeHostMatches('evil.invalid:8444', 'p-check-1.example.net:8444', 8444)).toBe(false);

    // Tailscale status parser extracts first valid Tailscale IPv4 from Self.TailscaleIPs
    const parsed = parseStatus(
      JSON.stringify({
        BackendState: 'Running',
        Self: { DNSName: 'macbook.tail1234.ts.net.', TailscaleIPs: ['fd7a:115c:a1e0::1', '100.77.88.99'] },
      }),
    );
    expect(parsed.running).toBe(true);
    expect(parsed.tailscaleIpv4).toBe('100.77.88.99');

    // CSP previewFramePolicy includes :8444 only for non-443 valid ports
    expect(previewFramePolicy(8787, 'my-relay.duckdns.org', 8444)).toContain('https://*.my-relay.duckdns.org:8444');
    expect(previewFramePolicy(8787, 'my-relay.duckdns.org', 443)).not.toContain(':443');
  });

  it('builds a valid RFC 2986 / RFC 8555 wildcard-only CSR (empty Subject, safe >64-byte domains) and DNS-01 digest', () => {
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    // Domain > 64 bytes proves we don't violate RFC 5280's 64-byte CN limit
    const longDomain = `${'a'.repeat(35)}.${'b'.repeat(35)}.example.net`;
    const csrDer = buildWildcardCsrDer(longDomain, privateKey);
    const parsed = inspectAndVerifyCsrDer(csrDer);
    expect(parsed.subjectLen).toBe(0);
    expect(parsed.dnsNames).toEqual([`*.${longDomain}`]);

    // Optional cross-check with OpenSSL when installed (never fails on Windows without OpenSSL)
    const dir = mkdtempSync(join(tmpdir(), 'relay-csr-test-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const csrPath = join(dir, 'req.der');
    writeFileSync(csrPath, csrDer);
    try {
      const out = execFileSync('openssl', ['req', '-inform', 'DER', '-in', csrPath, '-noout', '-verify', '-text'], {
        encoding: 'utf8',
      });
      expect(out).toContain(`DNS:*.${longDomain}`);
      expect(out).not.toContain(`DNS:${longDomain}`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }

    const digest = acmeDns01Digest('test-token-abc', { kty: 'EC', crv: 'P-256', x: 'abc', y: 'def' });
    expect(digest).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('supports DuckDNS & Cloudflare clients (proxied:false, CNAME/AAAA/duplicate cleanup, strict Tailscale IP, token redaction)', async () => {
    // DuckDNS transport error MUST NEVER leak ?token=...
    const secretToken = 'duck-super-secret-xyz999';
    await expect(
      duckDnsSetIp('my-relay', secretToken, '100.77.88.99', {
        duckDnsOrigin: 'http://127.0.0.1:1',
        fetchImpl: async (input) => {
          throw new Error(`connect ECONNREFUSED ${String(input)}`);
        },
      }),
    ).rejects.toThrow(/DNS provider request to http:\/\/127\.0\.0\.1:1\/update failed/);
    try {
      await duckDnsSetIp('my-relay', secretToken, '100.77.88.99', {
        duckDnsOrigin: 'http://127.0.0.1:1',
        fetchImpl: async (input) => {
          throw new Error(`connect ECONNREFUSED ${String(input)}`);
        },
      });
    } catch (err) {
      expect((err as Error).message).not.toContain(secretToken);
    }

    // Non-Tailscale IP rejected unconditionally even with custom test origin
    await expect(duckDnsSetIp('my-relay', secretToken, '8.8.8.8', { duckDnsOrigin: 'http://127.0.0.1:1' })).rejects.toThrow(
      /Tailscale IPv4/,
    );
    await expect(
      cloudflareUpsertWildcardA('z1', 'preview.example.net', '1.2.3.4', 'cf-tok', { cloudflareOrigin: 'http://127.0.0.1:1' }),
    ).rejects.toThrow(/Tailscale IPv4/);

    // DuckDNS mock server
    const duckCalls: string[] = [];
    const duck = await startMockServer((req, res) => {
      duckCalls.push(req.url ?? '');
      res.setHeader('Content-Type', 'text/plain');
      res.end('OK');
    });
    cleanups.push(duck.close);

    const setRes = await duckDnsSetIp('my-relay.duckdns.org', 'duck-tok-1234', '100.77.88.99', { duckDnsOrigin: duck.url });
    expect(setRes).toEqual({ label: 'my-relay', domain: 'my-relay.duckdns.org' });
    await duckDnsSetTxt('my-relay', 'duck-tok-1234', 'txt-digest-1', { duckDnsOrigin: duck.url });
    await duckDnsClearTxt('my-relay', 'duck-tok-1234', { duckDnsOrigin: duck.url });
    expect(duckCalls[0]).toContain('domains=my-relay');
    expect(duckCalls[0]).toContain('ip=100.77.88.99');
    expect(duckCalls[1]).toContain('txt=txt-digest-1');
    expect(duckCalls[2]).toContain('clear=true');

    // Cloudflare mock server — test conflicting CNAME, AAAA, and duplicate A cleanup + proxied:false
    const cfLog: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
    const cf = await startMockServer((req, res, body) => {
      const parsed = body ? (JSON.parse(body) as Record<string, unknown>) : undefined;
      cfLog.push({ method: req.method ?? 'GET', url: req.url ?? '', ...(parsed ? { body: parsed } : {}) });
      expect(req.headers.authorization).toBe('Bearer cf-tok-9999');
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.startsWith('/client/v4/zones?name=preview.example.net')) {
        res.end(JSON.stringify({ success: true, result: [] }));
        return;
      }
      if (req.url?.startsWith('/client/v4/zones?name=example.net')) {
        res.end(JSON.stringify({ success: true, result: [{ id: 'zone-42', name: 'example.net' }] }));
        return;
      }
      if (req.method === 'GET' && req.url?.includes('/dns_records?')) {
        res.end(
          JSON.stringify({
            success: true,
            result: [
              { id: 'rec-cname', type: 'CNAME' },
              { id: 'rec-aaaa', type: 'AAAA' },
              { id: 'rec-a1', type: 'A' },
              { id: 'rec-a2', type: 'A' },
            ],
          }),
        );
        return;
      }
      if (req.method === 'PUT' || req.method === 'POST') {
        res.end(JSON.stringify({ success: true, result: { id: 'rec-new' } }));
        return;
      }
      if (req.method === 'DELETE') {
        res.end(JSON.stringify({ success: true, result: {} }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false }));
    });
    cleanups.push(cf.close);

    const zone = await cloudflareResolveZone('preview.example.net', 'cf-tok-9999', { cloudflareOrigin: cf.url });
    expect(zone).toEqual({ zoneId: 'zone-42', zoneName: 'example.net' });
    await cloudflareUpsertWildcardA(zone.zoneId, 'preview.example.net', '100.77.88.99', 'cf-tok-9999', {
      cloudflareOrigin: cf.url,
    });

    // Verify conflicting CNAME, AAAA, and duplicate A were deleted, and primary A was updated with proxied:false
    expect(cfLog.some((c) => c.method === 'DELETE' && c.url.endsWith('/rec-cname'))).toBe(true);
    expect(cfLog.some((c) => c.method === 'DELETE' && c.url.endsWith('/rec-aaaa'))).toBe(true);
    expect(cfLog.some((c) => c.method === 'DELETE' && c.url.endsWith('/rec-a2'))).toBe(true);
    const putA = cfLog.find((c) => c.method === 'PUT' && c.url.endsWith('/rec-a1'));
    expect(putA?.body).toMatchObject({ type: 'A', name: '*.preview.example.net', content: '100.77.88.99', proxied: false });

    const txtId = await cloudflareCreateAcmeTxt(zone.zoneId, 'preview.example.net', 'acme-digest-xyz', 'cf-tok-9999', {
      cloudflareOrigin: cf.url,
    });
    expect(txtId).toBe('rec-new');
    await cloudflareDeleteRecord(zone.zoneId, txtId, 'cf-tok-9999', { cloudflareOrigin: cf.url });
    expect(cfLog.some((c) => c.method === 'DELETE' && c.url.endsWith('/rec-new'))).toBe(true);
  });

  it('completes full DuckDNS setup, HTTPS isolation (rejects /api/* & *.localhost), SSE streaming, WebSocket upgrade, 3-step check, restart restore, renew, and disable', async () => {
    const duckLog: string[] = [];
    const duck = await startMockServer((req, res) => {
      duckLog.push(req.url ?? '');
      res.setHeader('Content-Type', 'text/plain');
      res.end('OK');
    });
    cleanups.push(duck.close);

    const acme = await startMockAcmeServer();
    cleanups.push(acme.close);

    const dir = mkdtempSync(join(tmpdir(), 'relay-preview-tls-e2e-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const webDir = join(dir, 'web');
    mkdirSync(webDir, { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
    const appDir = join(dir, 'demo-app');
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, 'index.html'), '<!doctype html><h1>Hello remote preview!</h1>');

    const db = openDatabase(join(dir, 'relay.db'));
    const secrets = makeMemorySecrets();
    const settings = new SettingsStore(db, secrets);
    const store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const previews = new AppPreviews('relay');

    store.create({
      id: 'conv-auto-1',
      title: 'Auto TLS',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      agents: [],
      settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'edit', cwd: appDir },
      messages: [],
      agentState: {},
      worktrees: {},
    });

    // Pick a free ephemeral port for the built-in HTTPS preview listener
    const probeSrv = createServer();
    await new Promise<void>((resolve) => probeSrv.listen(0, '127.0.0.1', resolve));
    const freePort = (probeSrv.address() as { port: number }).port;
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()));

    let resolvedDnsIps = ['100.88.77.66'];
    const previewTls = new PreviewTlsManager(db, settings, previews, {
      secrets,
      dns: { duckDnsOrigin: duck.url },
      acme: {
        directoryUrl: `${acme.url}/directory`,
        waitForTxt: async () => {},
        pollIntervalMs: 10,
      },
      testHooks: {
        bindHost: '127.0.0.1',
        tailscaleIp: '100.88.77.66',
        resolve4: async () => resolvedDnsIps,
        probeConnectHost: '127.0.0.1',
        ca: acme.caCertPem,
      },
    });
    cleanups.push(async () => {
      await previewTls.stop();
      await previews.close();
      db.close();
    });

    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers,
      previews,
      previewTls,
      extraHosts: ['mac.tail1234.ts.net'],
      previewDomain: 'fallback.env-preview.net',
    });
    serveWebApp(app, webDir, () => {
      const d = settings.previewDomain('fallback.env-preview.net');
      return { domain: d, port: previewTls.activeHttpsPort(d) };
    });

    const remoteHeaders = {
      host: 'mac.tail1234.ts.net',
      origin: 'https://mac.tail1234.ts.net',
      'content-type': 'application/json',
    };

    // 1. Run one-click DuckDNS automatic setup via HTTP API
    const setupRes = await app.request('/api/settings/preview-domain/auto', {
      method: 'POST',
      headers: remoteHeaders,
      body: JSON.stringify({ provider: 'duckdns', domain: 'my-relay', token: 'duck-secret-token-9876', port: freePort }),
    });
    expect(setupRes.status).toBe(200);
    const setupBody = (await setupRes.json()) as {
      effective?: string;
      httpsPort?: number;
      auto?: {
        provider: string;
        domain: string;
        port: number;
        hasToken: boolean;
        tokenMasked?: string;
        listenerActive: boolean;
        certExpiresAt?: number;
      };
    };
    expect(setupBody.effective).toBe('my-relay.duckdns.org');
    expect(setupBody.httpsPort).toBe(freePort);
    expect(setupBody.auto?.provider).toBe('duckdns');
    expect(setupBody.auto?.listenerActive).toBe(true);
    expect(setupBody.auto?.hasToken).toBe(true);
    expect(setupBody.auto?.tokenMasked).not.toContain('duck-secret-token');
    expect(acme.getOrderIdentifiers()).toEqual(['*.my-relay.duckdns.org']);

    // Verify dynamic HTML CSP includes https://*.my-relay.duckdns.org:<freePort>
    const htmlRes = await app.request('/', { headers: { host: 'mac.tail1234.ts.net' } });
    expect(htmlRes.headers.get('content-security-policy')).toContain(`https://*.my-relay.duckdns.org:${freePort}`);

    // Verify certificate is a valid X.509 cert matching *.my-relay.duckdns.org
    expect(secrets.map.get('preview:auto-token')).toBe('duck-secret-token-9876');
    expect(secrets.map.get('preview:tls-key')).toContain('BEGIN PRIVATE KEY');
    const rawSettingsRows = db.prepare('SELECT key, value FROM app_settings').all() as Array<{ key: string; value: string }>;
    const serializedDb = JSON.stringify(rawSettingsRows);
    expect(serializedDb).not.toContain('duck-secret-token-9876');
    expect(serializedDb).not.toContain('BEGIN PRIVATE KEY');
    const metaRow = rawSettingsRows.find((r) => r.key === 'preview_auto_tls');
    const x509 = new X509Certificate((JSON.parse(metaRow!.value) as { certChainPem: string }).certChainPem);
    expect(x509.subjectAltName).toBe('DNS:*.my-relay.duckdns.org');

    // Verify DuckDNS IP set, TXT set, and TXT cleared in finally
    expect(duckLog.some((u) => u.includes('ip=100.88.77.66'))).toBe(true);
    expect(duckLog.some((u) => u.includes('txt=') && !u.includes('clear=true'))).toBe(true);
    expect(duckLog.some((u) => u.includes('clear=true'))).toBe(true);

    // 2. Preview-only HTTPS listener MUST reject /api/* AND *.localhost (HTTP + WebSocket!)
    const fetchListener = (path: string, host: string, method = 'GET', servername = 'p-check.my-relay.duckdns.org') =>
      new Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined> }>((resolve, reject) => {
        const req = httpsRequest(
          { host: '127.0.0.1', port: freePort, servername, ca: acme.caCertPem, path, method, headers: { Host: host } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c: Buffer) => chunks.push(c));
            res.on('end', () =>
              resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), headers: res.headers }),
            );
          },
        );
        req.on('error', reject);
        req.end();
      });

    expect((await fetchListener('/api/settings/preview-domain', `my-relay.duckdns.org:${freePort}`)).status).toBe(404);
    expect((await fetchListener('/', `p-abc123.localhost:${freePort}`)).status).toBe(404);
    expect((await fetchListener('/', `user@p-abc123.my-relay.duckdns.org:${freePort}`)).status).toBe(404);

    // WebSocket upgrade rejected for /api/* and *.localhost (socket destroyed immediately)
    const testUpgrade = (host: string, path: string, servername = 'p-check.my-relay.duckdns.org'): Promise<string> =>
      new Promise((resolve) => {
        const sock = tlsConnect({ host: '127.0.0.1', port: freePort, servername, ca: acme.caCertPem }, () => {
          sock.write(
            `GET ${path} HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`,
          );
        });
        let data = '';
        sock.on('data', (c) => {
          data += c.toString('utf8');
        });
        sock.once('close', () => resolve(data));
        sock.once('error', () => resolve(data));
      });
    expect(await testUpgrade(`my-relay.duckdns.org:${freePort}`, '/api/events')).toBe('');
    expect(await testUpgrade(`p-abc123.localhost:${freePort}`, '/ws')).toBe('');

    // 3. Preview-only HTTPS listener serves real preview sessions + Partitioned cookie + SSE streaming + WS upgrade
    const previewRes = await app.request('/api/conversations/conv-auto-1/preview', {
      method: 'POST',
      headers: remoteHeaders,
      body: JSON.stringify({ mode: 'static', folder: '', entry: 'index.html' }),
    });
    expect(previewRes.status).toBe(200);
    const opened = (await previewRes.json()) as { origin: string; url: string };
    const ticketUrl = new URL(opened.url);
    const previewAddr = new URL(opened.origin);
    const served = await fetchListener(ticketUrl.pathname, previewAddr.host, 'GET', previewAddr.hostname);
    expect(served.status).toBe(200);
    const setCookie = Array.isArray(served.headers['set-cookie']) ? served.headers['set-cookie'].join('; ') : '';
    expect(setCookie).toContain('__Host-relay-preview=');
    expect(setCookie).toContain('Partitioned');

    // Verify SSE / chunked streaming through writeWebResponse does not hang waiting for stream end
    const origFetch = previews.fetch.bind(previews);
    let closeSse: (() => void) | undefined;
    previews.fetch = async (req, host, local) => {
      if (new URL(req.url).pathname === '/__sse_test') {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('data: chunk-1\n\n'));
            closeSse = () => {
              controller.enqueue(new TextEncoder().encode('data: chunk-2\n\n'));
              controller.close();
            };
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return origFetch(req, host, local);
    };
    const sseReceived = await new Promise<string>((resolve, reject) => {
      const req = httpsRequest(
        {
          host: '127.0.0.1',
          port: freePort,
          servername: previewAddr.hostname,
          ca: acme.caCertPem,
          path: '/__sse_test',
          headers: { Host: previewAddr.host },
        },
        (res) => {
          let buf = '';
          res.on('data', (c: Buffer) => {
            buf += c.toString('utf8');
            // First chunk MUST arrive BEFORE stream closes!
            if (buf.includes('chunk-1') && closeSse) {
              const fn = closeSse;
              closeSse = undefined;
              fn();
            }
          });
          res.on('end', () => resolve(buf));
        },
      );
      req.on('error', reject);
      req.end();
    });
    expect(sseReceived).toContain('data: chunk-1');
    expect(sseReceived).toContain('data: chunk-2');
    previews.fetch = origFetch;

    // Verify WebSocket upgrade passes through to previews.upgrade for valid remote preview host
    let wsUpgradedHost = '';
    const origUpgrade = previews.upgrade.bind(previews);
    previews.upgrade = async (_req, socket, _head, host) => {
      wsUpgradedHost = host;
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      socket.end();
    };
    const wsReply = await testUpgrade(previewAddr.host, '/ws');
    expect(wsReply).toContain('101 Switching Protocols');
    expect(wsUpgradedHost).toBe(previewAddr.host);
    previews.upgrade = origUpgrade;

    // 4. 3-step check detects wrong DNS IP when Auto HTTPS expects targetIp, then passes when IP matches
    resolvedDnsIps = ['100.99.99.99'];
    const badDnsRes = await app.request('http://127.0.0.1:8787/api/settings/preview-domain/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' },
      body: JSON.stringify({}),
    });
    const badDnsBody = (await badDnsRes.json()) as { ok: boolean; steps: Array<{ id: string; ok: boolean }> };
    expect(badDnsBody.ok).toBe(false);
    expect(badDnsBody.steps[0]).toMatchObject({ id: 'dns', ok: false });

    resolvedDnsIps = ['100.88.77.66'];
    const checkRes = await app.request('http://127.0.0.1:8787/api/settings/preview-domain/check', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' },
      body: JSON.stringify({}),
    });
    expect(checkRes.status).toBe(200);
    const checkBody = (await checkRes.json()) as { ok: boolean; steps: Array<{ id: string; ok: boolean }> };
    expect(checkBody.ok).toBe(true);
    expect(checkBody.steps.map((s) => `${s.id}:${s.ok}`)).toEqual(['dns:true', 'tls:true', 'proxy:true']);

    // 5. Simulate server restart: stop listener, create fresh manager, call startIfConfigured()
    await previewTls.stop();
    const restarted = new PreviewTlsManager(db, settings, previews, {
      secrets,
      testHooks: { bindHost: '127.0.0.1', tailscaleIp: '100.88.77.66' },
    });
    cleanups.push(() => restarted.stop());
    await restarted.startIfConfigured('fallback.env-preview.net');
    expect(restarted.view()?.listenerActive).toBe(true);
    await restarted.stop();
    await previewTls.startIfConfigured('fallback.env-preview.net');

    // 6. Renew reuses stored token without re-entering it
    acme.resetTrigger();
    const renewRes = await app.request('http://127.0.0.1:8787/api/settings/preview-domain/auto/renew', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' },
      body: JSON.stringify({}),
    });
    expect(renewRes.status).toBe(200);
    expect(acme.getFinalizeCount()).toBe(2);

    // 7. Disable clears secrets, stops listener, and falls back to RELAY_PREVIEW_DOMAIN env
    const delRes = await app.request('/api/settings/preview-domain/auto', {
      method: 'DELETE',
      headers: remoteHeaders,
    });
    expect(delRes.status).toBe(200);
    const delBody = (await delRes.json()) as { effective?: string; source: string; auto?: unknown };
    expect(delBody.auto).toBeUndefined();
    expect(delBody.effective).toBe('fallback.env-preview.net');
    expect(delBody.source).toBe('env');
    expect(secrets.map.size).toBe(0);
  });

  it('handles Cloudflare end-to-end setup/TXT cleanup on failure, manual PUT override cleanup, SEC-12 same-site rejection, 409 busy, and missing SecretStore 503', async () => {
    const cfDeletes: string[] = [];
    const cf = await startMockServer((req, res, body) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url?.includes('/zones?name=preview.example.net')) {
        res.end(JSON.stringify({ success: true, result: [] }));
        return;
      }
      if (req.url?.includes('/zones?name=example.net')) {
        res.end(JSON.stringify({ success: true, result: [{ id: 'cf-z1', name: 'example.net' }] }));
        return;
      }
      if (req.method === 'GET' && req.url?.includes('/dns_records?')) {
        res.end(JSON.stringify({ success: true, result: [] }));
        return;
      }
      if (req.method === 'POST' && req.url?.endsWith('/dns_records')) {
        const parsed = JSON.parse(body) as { type?: string };
        res.end(JSON.stringify({ success: true, result: { id: parsed.type === 'TXT' ? 'cf-txt-77' : 'cf-a-1' } }));
        return;
      }
      if (req.method === 'DELETE') {
        cfDeletes.push(req.url ?? '');
        res.end(JSON.stringify({ success: true, result: {} }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ success: false }));
    });
    cleanups.push(cf.close);

    const acmeOk = await startMockAcmeServer();
    cleanups.push(acmeOk.close);
    const acmeFail = await startMockAcmeServer({ failChallenge: true });
    cleanups.push(acmeFail.close);

    const dir = mkdtempSync(join(tmpdir(), 'relay-preview-cf-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const db = openDatabase(join(dir, 'relay.db'));
    const secrets = makeMemorySecrets();
    const settings = new SettingsStore(db, secrets);
    const store = new Store(db);
    const hub = new Hub();
    const providers = new ProviderService(settings);
    const orchestrator = new Orchestrator(store, hub, settings);
    const previews = new AppPreviews('relay');

    const probeSrv = createServer();
    await new Promise<void>((resolve) => probeSrv.listen(0, '127.0.0.1', resolve));
    const freePort = (probeSrv.address() as { port: number }).port;
    await new Promise<void>((resolve) => probeSrv.close(() => resolve()));

    // Fail-fast 503 when SecretStore is unavailable (must NOT call Cloudflare or ACME!)
    const noSecretsMgr = new PreviewTlsManager(db, settings, previews, {
      dns: { cloudflareOrigin: cf.url },
      acme: { directoryUrl: `${acmeOk.url}/directory`, waitForTxt: async () => {}, pollIntervalMs: 10 },
      testHooks: { bindHost: '127.0.0.1', tailscaleIp: '100.88.77.66' },
    });
    await expect(
      noSecretsMgr.setup({ provider: 'cloudflare', domain: 'preview.example.net', token: 'tok', port: freePort }),
    ).rejects.toMatchObject({ status: 503 });

    // ACME failure STILL cleans up the temporary Cloudflare _acme-challenge TXT record in finally
    const failMgr = new PreviewTlsManager(db, settings, previews, {
      secrets,
      dns: { cloudflareOrigin: cf.url },
      acme: { directoryUrl: `${acmeFail.url}/directory`, waitForTxt: async () => {}, pollIntervalMs: 10 },
      testHooks: { bindHost: '127.0.0.1', tailscaleIp: '100.88.77.66' },
    });
    await expect(
      failMgr.setup({ provider: 'cloudflare', domain: 'preview.example.net', token: 'cf-tok', port: freePort }),
    ).rejects.toMatchObject({ status: 502 });
    expect(cfDeletes.some((u) => u.endsWith('/cf-txt-77'))).toBe(true);
    cfDeletes.length = 0;

    // Full Cloudflare setup + SEC-12 same-site check + concurrent 409 + manual PUT override cleanup
    let holdWait: (() => void) | undefined;
    const previewTls = new PreviewTlsManager(db, settings, previews, {
      secrets,
      dns: { cloudflareOrigin: cf.url },
      acme: {
        directoryUrl: `${acmeOk.url}/directory`,
        waitForTxt: () =>
          new Promise<void>((resolve) => {
            if (holdWait) {
              const prev = holdWait;
              holdWait = () => {
                prev();
                resolve();
              };
            } else {
              resolve();
            }
          }),
        pollIntervalMs: 10,
      },
      testHooks: { bindHost: '127.0.0.1', tailscaleIp: '100.88.77.66' },
    });
    cleanups.push(async () => {
      await previewTls.stop();
      await previews.close();
      db.close();
    });

    const app = createApp({
      auth: null,
      store,
      settings,
      hub,
      orchestrator,
      providers,
      previews,
      previewTls,
      extraHosts: ['chat.example.net'],
    });

    // SEC-12: rejecting same-site preview domain against parent Host/Origin
    const sameSiteRes = await app.request('https://chat.example.net/api/settings/preview-domain/auto', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: 'chat.example.net', origin: 'https://chat.example.net' },
      body: JSON.stringify({ provider: 'cloudflare', domain: 'preview.example.net', token: 'cf-tok', port: freePort }),
    });
    expect(sameSiteRes.status).toBe(400);

    // Concurrent setup returns 409 busy
    holdWait = () => {};
    const firstPromise = app.request('http://127.0.0.1:8787/api/settings/preview-domain/auto', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' },
      body: JSON.stringify({ provider: 'cloudflare', domain: 'preview.example.net', token: 'cf-tok', port: freePort }),
    });
    // Wait a tick for setup to enter busy state
    await new Promise((r) => setTimeout(r, 40));
    const concurrentRes = await app.request('http://127.0.0.1:8787/api/settings/preview-domain/auto', {
      method: 'POST',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' },
      body: JSON.stringify({ provider: 'cloudflare', domain: 'preview.example.net', token: 'cf-tok', port: freePort }),
    });
    expect(concurrentRes.status).toBe(409);
    holdWait?.();
    holdWait = undefined;

    const okRes = await firstPromise;
    expect(okRes.status).toBe(200);
    expect(cfDeletes.some((u) => u.endsWith('/cf-txt-77'))).toBe(true);
    expect(previewTls.view()?.listenerActive).toBe(true);

    // Manual PUT /api/settings/preview-domain overrides away from Auto HTTPS -> MUST stop listener & clear auto state/secrets!
    const manualRes = await app.request('http://127.0.0.1:8787/api/settings/preview-domain', {
      method: 'PUT',
      headers: { 'content-type': 'application/json', host: '127.0.0.1:8787', origin: 'http://127.0.0.1:8787' },
      body: JSON.stringify({ domain: 'manual.other-site.org' }),
    });
    expect(manualRes.status).toBe(200);
    const manualBody = (await manualRes.json()) as { effective?: string; auto?: unknown; httpsPort?: number };
    expect(manualBody.effective).toBe('manual.other-site.org');
    expect(manualBody.auto).toBeUndefined();
    expect(manualBody.httpsPort).toBeUndefined();
    expect(previewTls.view()).toBeUndefined();
    expect(secrets.map.size).toBe(0);
  });
});

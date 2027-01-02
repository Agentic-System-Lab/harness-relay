/**
 * Pure Node.js RFC 8555 ACME v2 DNS-01 client for obtaining wildcard TLS certificates (`*.<domain>`)
 * without any external binary (no Caddy, certbot, or acme.sh) and without exposing port 80/443 publicly.
 *
 * Uses only `node:crypto` (ECDSA P-256 account + domain keys, IEEE P1363 ES256 JWS, minimal PKCS#10 DER CSR
 * with empty Subject and `subjectAltName` matching `*.<domain>` per RFC 8555 §7.4) and non-redirecting
 * HTTPS requests pinned to the ACME directory's origin.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, X509Certificate, type KeyObject } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { CONFIG } from './config';

export const LETS_ENCRYPT_DIRECTORY = 'https://acme-v02.api.letsencrypt.org/directory';
export const LETS_ENCRYPT_STAGING_DIRECTORY = 'https://acme-staging-v02.api.letsencrypt.org/directory';

const ACME_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 256 * 1024;
const ORDER_POLL_ATTEMPTS = 24;
const ORDER_POLL_INTERVAL_MS = 2500;
const TXT_PROPAGATION_ATTEMPTS = 12;
const TXT_PROPAGATION_INTERVAL_MS = 2500;

export interface AcmeDnsHook {
  /** Publish the `_acme-challenge.<domain>` TXT value for DNS-01 validation. */
  setTxt(value: string): Promise<void>;
  /** Remove the temporary `_acme-challenge.<domain>` TXT value (always called in `finally`). */
  clearTxt(): Promise<void>;
}

export interface AcmeFetchOptions {
  directoryUrl?: string;
  fetchImpl?: typeof fetch;
  /** Optional custom TXT propagation verifier (defaults to system `dns.resolveTxt`). */
  waitForTxt?: (domain: string, expected: string) => Promise<void>;
  /** Poll interval override for fast unit tests. */
  pollIntervalMs?: number;
}

export interface WildcardCertResult {
  accountKeyPem: string;
  privateKeyPem: string;
  certChainPem: string;
  expiresAt: number;
}

// --- Minimal ASN.1 DER encoder for PKCS#10 CSR (RFC 2986) ----------------------------------------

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

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLen(content.length), content]);
}

const derSeq = (...parts: Buffer[]) => derTag(0x30, Buffer.concat(parts));
const derSet = (...parts: Buffer[]) => derTag(0x31, Buffer.concat(parts));
const derInt = (n: number) => derTag(0x02, Buffer.from([n]));
const derOctet = (b: Buffer) => derTag(0x04, b);
const derBitString = (b: Buffer) => derTag(0x03, Buffer.concat([Buffer.from([0x00]), b]));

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

/**
 * Builds an RFC 2986 PKCS#10 DER Certificate Signing Request signed with an ECDSA P-256 private key
 * (`ecdsa-with-SHA256`, OID `1.2.840.10045.4.3.2`) with an empty Subject (avoiding RFC 5280's 64-byte
 * Common Name limit) and `subjectAltName` containing ONLY `*.<domain>` to match the `newOrder`
 * wildcard identifier per RFC 8555 §7.4.
 */
export function buildWildcardCsrDer(domain: string, privateKey: KeyObject): Buffer {
  const clean = domain.trim().toLowerCase().replace(/\.$/, '');
  const pubSpki = createPublicSpkiDer(privateKey);

  // Empty Subject (SEQUENCE {}) per RFC 8555 / CABF — identifiers live solely in subjectAltName.
  const subject = derSeq();

  // ExtensionRequest (1.2.840.113549.1.9.14) -> subjectAltName (2.5.29.17) -> dNSName [2]
  const dnsWildcard = derTag(0x82, Buffer.from(`*.${clean}`, 'ascii'));
  const sanExt = derSeq(derOid('2.5.29.17'), derOctet(derSeq(dnsWildcard)));
  const extReqAttr = derSeq(derOid('1.2.840.113549.1.9.14'), derSet(derSeq(sanExt)));
  const attributes = derTag(0xa0, extReqAttr);

  const cri = derSeq(derInt(0), subject, pubSpki, attributes);
  const signature = sign('sha256', cri, privateKey); // ASN.1 DER ECDSA signature (default dsaEncoding)
  const sigAlg = derSeq(derOid('1.2.840.10045.4.3.2'));
  return derSeq(cri, sigAlg, derBitString(signature));
}

function createPublicSpkiDer(privateKey: KeyObject): Buffer {
  return createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
}

// --- RFC 7638 JWK thumbprint & RFC 8555 JWS (ES256) ----------------------------------------------

function b64u(buf: Buffer | string): string {
  return Buffer.from(buf).toString('base64url');
}

export function jwkThumbprint(jwk: JsonWebKey): string {
  // RFC 7638 lexicographical order for EC keys: crv, kty, x, y
  const canonical = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  return createHash('sha256').update(canonical).digest('base64url');
}

/** Computes the RFC 8555 DNS-01 `_acme-challenge` TXT record value for `token` and account `jwk`. */
export function acmeDns01Digest(token: string, jwk: JsonWebKey): string {
  const keyAuth = `${token}.${jwkThumbprint(jwk)}`;
  return createHash('sha256').update(keyAuth).digest('base64url');
}

function signJws(
  url: string,
  nonce: string,
  payload: unknown | '',
  accountKey: KeyObject,
  keyHeader: { jwk: JsonWebKey } | { kid: string },
): string {
  const protectedHeader = b64u(JSON.stringify({ alg: 'ES256', nonce, url, ...keyHeader }));
  const encodedPayload = payload === '' ? '' : b64u(JSON.stringify(payload));
  const signingInput = `${protectedHeader}.${encodedPayload}`;
  const sig = sign('sha256', Buffer.from(signingInput, 'ascii'), { key: accountKey, dsaEncoding: 'ieee-p1363' });
  return JSON.stringify({
    protected: protectedHeader,
    payload: encodedPayload,
    signature: b64u(sig),
  });
}

/** Parses the leaf certificate's `validTo` timestamp in Unix ms via `crypto.X509Certificate`. */
export function parseCertExpiryMs(certChainPem: string): number {
  const x509 = new X509Certificate(certChainPem);
  const ts = Date.parse(x509.validTo);
  if (!Number.isFinite(ts)) throw new Error('Could not parse TLS certificate expiration');
  return ts;
}

// --- ACME v2 HTTP transport (origin-pinned, redirect-refused) ------------------------------------

interface AcmeDirectory {
  newNonce: string;
  newAccount: string;
  newOrder: string;
}

function assertSameOrigin(url: string, expectedOrigin: string): URL {
  const parsed = new URL(url);
  if (parsed.origin !== expectedOrigin) {
    throw new Error(`ACME URL origin mismatch: refused ${parsed.origin}`);
  }
  return parsed;
}

async function readBoundedText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BODY_BYTES) throw new Error('ACME response exceeded size limit');
    return buf.toString('utf8');
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > MAX_BODY_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error('ACME response exceeded size limit');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function defaultWaitForTxt(domain: string, expected: string, intervalMs: number): Promise<void> {
  const host = `_acme-challenge.${domain}`;
  // Brief initial delay so local stub resolvers do not negative-cache NXDOMAIN before provider propagation.
  await sleep(intervalMs);
  for (let i = 0; i < TXT_PROPAGATION_ATTEMPTS; i++) {
    try {
      const records = await resolveTxt(host);
      const flat = records.map((chunks) => chunks.join(''));
      if (flat.includes(expected)) return;
    } catch {
      /* not propagated yet */
    }
    if (i < TXT_PROPAGATION_ATTEMPTS - 1) await sleep(intervalMs);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Obtains a wildcard TLS certificate for `*.<domain>` via ACME v2 DNS-01.
 * Always cleans up the `_acme-challenge` TXT record via `dns.clearTxt()` in `finally`.
 */
export async function obtainWildcardCertificate(
  domain: string,
  dns: AcmeDnsHook,
  opts: AcmeFetchOptions & { existingAccountKeyPem?: string } = {},
): Promise<WildcardCertResult> {
  const cleanDomain = domain.trim().toLowerCase().replace(/\.$/, '');
  const directoryUrl = opts.directoryUrl || CONFIG.acmeDirectoryUrl || LETS_ENCRYPT_DIRECTORY;
  const parsedDir = new URL(directoryUrl);
  const isLoopback = /^(127\.0\.0\.1|localhost|\[::1\])$/.test(parsedDir.hostname);
  if (parsedDir.protocol !== 'https:' && !isLoopback) {
    throw new Error('ACME directory URL must use https (plain http only for loopback testing).');
  }
  const expectedOrigin = parsedDir.origin;
  const fetchFn = opts.fetchImpl ?? fetch;
  const pollMs = opts.pollIntervalMs ?? ORDER_POLL_INTERVAL_MS;

  const accountKey = opts.existingAccountKeyPem
    ? createPrivateKey(opts.existingAccountKeyPem)
    : generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  const accountKeyPem = accountKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const accountJwk = createPublicKey(accountKey).export({ format: 'jwk' });

  const domainKey = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
  const privateKeyPem = domainKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const rawFetch = async (url: string, init: RequestInit): Promise<Response> => {
    const parsed = assertSameOrigin(url, expectedOrigin);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ACME_TIMEOUT_MS);
    try {
      return await fetchFn(parsed.href, { ...init, redirect: 'error', signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  // 1. Fetch ACME directory
  const dirRes = await rawFetch(directoryUrl, { method: 'GET' });
  if (!dirRes.ok) throw new Error(`ACME directory request failed (${dirRes.status})`);
  const directory = JSON.parse(await readBoundedText(dirRes)) as Partial<AcmeDirectory>;
  if (!directory.newNonce || !directory.newAccount || !directory.newOrder) {
    throw new Error('ACME directory is missing required endpoints');
  }

  let nonce = '';
  const fetchNonce = async (): Promise<string> => {
    const r = await rawFetch(directory.newNonce!, { method: 'HEAD' });
    const next = r.headers.get('replay-nonce');
    if (!next) throw new Error('ACME server did not return a Replay-Nonce');
    nonce = next;
    return next;
  };

  let kid: string | undefined;
  const signedPost = async (url: string, payload: unknown | '', useJwk = false): Promise<{ res: Response; text: string }> => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const currentNonce = nonce || (await fetchNonce());
      nonce = '';
      const header = useJwk || !kid ? { jwk: accountJwk } : { kid };
      const body = signJws(url, currentNonce, payload, accountKey, header);
      const res = await rawFetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/jose+json' },
        body,
      });
      const nextNonce = res.headers.get('replay-nonce');
      if (nextNonce) nonce = nextNonce;
      const text = await readBoundedText(res);
      if (res.status === 400 && text.includes('badNonce') && attempt === 0) continue;
      return { res, text };
    }
    throw new Error('ACME request failed after nonce retry');
  };

  // 2. Register or retrieve ACME account
  const acc = await signedPost(directory.newAccount, { termsOfServiceAgreed: true }, true);
  if (acc.res.status !== 200 && acc.res.status !== 201) {
    throw new Error(`ACME account registration failed (${acc.res.status}): ${acc.text.slice(0, 240)}`);
  }
  kid = acc.res.headers.get('location') ?? undefined;
  if (!kid) throw new Error('ACME account response did not include Location header');

  // 3. Create wildcard order (`*.<domain>`)
  const orderResp = await signedPost(directory.newOrder, {
    identifiers: [{ type: 'dns', value: `*.${cleanDomain}` }],
  });
  if (orderResp.res.status !== 201 && orderResp.res.status !== 200) {
    throw new Error(`ACME order creation failed (${orderResp.res.status}): ${orderResp.text.slice(0, 240)}`);
  }
  const orderUrl = orderResp.res.headers.get('location');
  const order = JSON.parse(orderResp.text) as {
    status: string;
    authorizations?: string[];
    finalize?: string;
    certificate?: string;
  };
  if (!orderUrl || !order.authorizations?.length || !order.finalize) {
    throw new Error('ACME order response was incomplete');
  }

  let certUrl = order.status === 'valid' ? order.certificate : undefined;
  let orderStatus = order.status;

  if (!certUrl) {
    // 4. Fetch authorization and locate DNS-01 challenge
    const authzUrl = order.authorizations[0]!;
    const authzResp = await signedPost(authzUrl, '');
    if (!authzResp.res.ok) throw new Error(`ACME authorization fetch failed (${authzResp.res.status})`);
    const authz = JSON.parse(authzResp.text) as {
      status: string;
      challenges?: Array<{ type: string; url: string; token: string; status: string }>;
    };

    if (authz.status !== 'valid') {
      const dns01 = authz.challenges?.find((c) => c.type === 'dns-01');
      if (!dns01 || !dns01.url || !dns01.token) {
        throw new Error('ACME server did not offer a dns-01 challenge');
      }
      const digest = acmeDns01Digest(dns01.token, accountJwk);
      await dns.setTxt(digest);
      try {
        if (opts.waitForTxt) {
          await opts.waitForTxt(cleanDomain, digest);
        } else {
          await defaultWaitForTxt(cleanDomain, digest, Math.min(pollMs, TXT_PROPAGATION_INTERVAL_MS));
        }
        const trigger = await signedPost(dns01.url, {});
        if (!trigger.res.ok) {
          throw new Error(`ACME DNS-01 challenge trigger failed (${trigger.res.status}): ${trigger.text.slice(0, 240)}`);
        }
        // Poll authorization until valid
        let authStatus = authz.status;
        for (let i = 0; i < ORDER_POLL_ATTEMPTS; i++) {
          const check = await signedPost(authzUrl, '');
          if (!check.res.ok) throw new Error(`ACME authorization poll failed (${check.res.status})`);
          const parsed = JSON.parse(check.text) as { status: string; challenges?: Array<{ error?: { detail?: string } }> };
          authStatus = parsed.status;
          if (authStatus === 'valid') break;
          if (authStatus === 'invalid') {
            const detail = parsed.challenges?.find((c) => c.error?.detail)?.error?.detail ?? 'DNS-01 validation failed';
            throw new Error(`ACME DNS-01 validation failed: ${detail}`);
          }
          await sleep(pollMs);
        }
        if (authStatus !== 'valid') throw new Error('Timed out waiting for ACME DNS-01 validation');
      } finally {
        await dns.clearTxt().catch(() => {});
      }
    }

    // 5. Finalize order with wildcard CSR (unless order already became valid)
    const csrDer = buildWildcardCsrDer(cleanDomain, domainKey);
    const fin = await signedPost(order.finalize, { csr: b64u(csrDer) });
    if (!fin.res.ok) {
      throw new Error(`ACME order finalization failed (${fin.res.status}): ${fin.text.slice(0, 240)}`);
    }

    // 6. Poll order until certificate URL is ready
    const finParsed = JSON.parse(fin.text) as { certificate?: string; status?: string };
    certUrl = finParsed.certificate;
    orderStatus = finParsed.status ?? 'processing';
    for (let i = 0; !certUrl && i < ORDER_POLL_ATTEMPTS; i++) {
      if (orderStatus === 'invalid') throw new Error('ACME order became invalid during finalization');
      await sleep(pollMs);
      const poll = await signedPost(orderUrl, '');
      if (!poll.res.ok) throw new Error(`ACME order poll failed (${poll.res.status})`);
      const parsed = JSON.parse(poll.text) as { status?: string; certificate?: string };
      orderStatus = parsed.status ?? orderStatus;
      certUrl = parsed.certificate;
    }
  }
  if (!certUrl) throw new Error('Timed out waiting for ACME certificate issuance');

  // 7. Download PEM certificate chain
  const certResp = await signedPost(certUrl, '');
  if (!certResp.res.ok) throw new Error(`ACME certificate download failed (${certResp.res.status})`);
  const certChainPem = certResp.text.trim();
  if (!certChainPem.includes('-----BEGIN CERTIFICATE-----')) {
    throw new Error('ACME server returned an unexpected certificate payload');
  }
  const expiresAt = parseCertExpiryMs(certChainPem);
  return { accountKeyPem, privateKeyPem, certChainPem, expiresAt };
}

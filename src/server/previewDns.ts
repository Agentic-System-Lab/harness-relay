/**
 * Host-pinned HTTPS clients for DuckDNS and Cloudflare DNS APIs used by one-click remote preview setup.
 *
 * Security invariants:
 * - Tokens are sent ONLY to their provider's allowlisted HTTPS origin (`www.duckdns.org` or `api.cloudflare.com`),
 *   with `redirect: 'error'` so credentials can never follow a redirect elsewhere.
 * - Tokens never appear in returned errors or logs.
 * - Cloudflare wildcard `A` records are created as DNS-only (`proxied: false`) targeting the private Tailscale IPv4.
 */
import { isTailscaleIpv4, normalizeDuckDnsDomain, validatePreviewDomainSyntax } from '../shared/previewDomain';

const DUCKDNS_ORIGIN = 'https://www.duckdns.org';
const CLOUDFLARE_ORIGIN = 'https://api.cloudflare.com';
const DNS_TIMEOUT_MS = 15_000;
const MAX_BODY_BYTES = 128 * 1024;

export interface PreviewDnsTransport {
  fetchImpl?: typeof fetch;
  /** Override base origin ONLY in tests (default: provider's official HTTPS origin). */
  duckDnsOrigin?: string;
  cloudflareOrigin?: string;
}

async function readBoundedResponse(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BODY_BYTES) throw new Error('DNS provider response exceeded size limit');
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
          throw new Error('DNS provider response exceeded size limit');
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function safeFetchText(
  url: URL,
  expectedOrigin: string,
  init: RequestInit,
  fetchImpl: typeof fetch = fetch,
): Promise<{ status: number; ok: boolean; text: string }> {
  if (url.origin !== expectedOrigin) {
    throw new Error(`DNS provider URL origin mismatch: refused ${url.origin}`);
  }
  const safeTarget = `${url.origin}${url.pathname}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DNS_TIMEOUT_MS);
  try {
    let res: Response;
    try {
      res = await fetchImpl(url.href, { ...init, redirect: 'error', signal: controller.signal });
    } catch (err) {
      const name = err instanceof Error ? err.name : 'Error';
      const code =
        err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : undefined;
      // Never echo raw err.message because fetch/proxy errors can embed url.href (which carries DuckDNS ?token=...).
      const detail = name === 'AbortError' ? 'request timed out' : code || name;
      throw new Error(`DNS provider request to ${safeTarget} failed (${detail}).`);
    }
    const text = await readBoundedResponse(res);
    return { status: res.status, ok: res.ok, text };
  } finally {
    clearTimeout(timer);
  }
}

// --- DuckDNS -------------------------------------------------------------------------------------

async function duckDnsUpdate(params: Record<string, string>, token: string, transport: PreviewDnsTransport = {}): Promise<void> {
  const origin = transport.duckDnsOrigin ?? DUCKDNS_ORIGIN;
  const url = new URL('/update', origin);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('token', token.trim());
  const res = await safeFetchText(url, new URL(origin).origin, { method: 'GET' }, transport.fetchImpl);
  if (!res.ok || res.text.trim() !== 'OK') {
    throw new Error(`DuckDNS update failed (HTTP ${res.status}): check your DuckDNS subdomain and token.`);
  }
}

/** Points `<label>.duckdns.org` (and automatically `*.<label>.duckdns.org`) at `ip`. */
export async function duckDnsSetIp(
  rawDomain: string,
  token: string,
  ip: string,
  transport: PreviewDnsTransport = {},
): Promise<{ label: string; domain: string }> {
  const norm = normalizeDuckDnsDomain(rawDomain);
  if (!norm.ok) throw new Error('Invalid DuckDNS subdomain.');
  if (!token.trim()) throw new Error('DuckDNS token is required.');
  if (!isTailscaleIpv4(ip)) throw new Error('Target IP must be a private Tailscale IPv4.');
  await duckDnsUpdate({ domains: norm.label, ip }, token, transport);
  return { label: norm.label, domain: norm.domain };
}

/** Sets the `_acme-challenge.<label>.duckdns.org` TXT record for Let's Encrypt DNS-01 validation. */
export async function duckDnsSetTxt(label: string, token: string, txt: string, transport: PreviewDnsTransport = {}): Promise<void> {
  await duckDnsUpdate({ domains: label, txt }, token, transport);
}

/** Clears the temporary DuckDNS TXT record after ACME DNS-01 validation. */
export async function duckDnsClearTxt(label: string, token: string, transport: PreviewDnsTransport = {}): Promise<void> {
  await duckDnsUpdate({ domains: label, txt: '', clear: 'true' }, token, transport);
}

// --- Cloudflare ----------------------------------------------------------------------------------

interface CfResponse<T> {
  success: boolean;
  result?: T;
  errors?: Array<{ code?: number; message?: string }>;
}

async function cfApi<T>(
  path: string,
  token: string,
  init: { method: string; body?: unknown },
  transport: PreviewDnsTransport = {},
): Promise<T> {
  const origin = transport.cloudflareOrigin ?? CLOUDFLARE_ORIGIN;
  const url = new URL(`/client/v4${path}`, origin);
  const res = await safeFetchText(
    url,
    new URL(origin).origin,
    {
      method: init.method,
      headers: {
        Authorization: `Bearer ${token.trim()}`,
        'Content-Type': 'application/json',
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    },
    transport.fetchImpl,
  );
  let parsed: CfResponse<T> | undefined;
  try {
    parsed = JSON.parse(res.text) as CfResponse<T>;
  } catch {
    throw new Error(`Cloudflare API returned invalid JSON (HTTP ${res.status}).`);
  }
  if (!res.ok || !parsed.success) {
    const detail =
      parsed.errors
        ?.map((e) => e.message)
        .filter(Boolean)
        .join('; ') || `HTTP ${res.status}`;
    throw new Error(`Cloudflare API error: ${detail}`);
  }
  return parsed.result as T;
}

/** Resolves the active Cloudflare Zone ID owning `domain` by walking parent labels (`a.b.c` -> `b.c`). */
export async function cloudflareResolveZone(
  domain: string,
  token: string,
  transport: PreviewDnsTransport = {},
): Promise<{ zoneId: string; zoneName: string }> {
  const checked = validatePreviewDomainSyntax(domain);
  if (!checked.ok) throw new Error('Invalid Cloudflare preview domain.');
  if (!token.trim()) throw new Error('Cloudflare API token is required.');
  const labels = checked.domain.split('.');
  for (let i = 0; i <= labels.length - 2; i++) {
    const candidate = labels.slice(i).join('.');
    const zones = await cfApi<Array<{ id: string; name: string }>>(
      `/zones?name=${encodeURIComponent(candidate)}&status=active`,
      token,
      { method: 'GET' },
      transport,
    );
    const match = zones?.find((z) => z.name.toLowerCase() === candidate);
    if (match) return { zoneId: match.id, zoneName: match.name.toLowerCase() };
  }
  throw new Error(`No active Cloudflare zone found for ${checked.domain}. Check Zone:Read permission on the API token.`);
}

/**
 * Creates or updates a DNS-only (`proxied: false`) wildcard `A` record `*.<domain>` pointing to `ip`.
 * Removes conflicting `CNAME`/`AAAA` records and stale duplicate `A` records on `*.<domain>` so
 * IPv6-first phones and round-robin DNS do not break remote previews.
 */
export async function cloudflareUpsertWildcardA(
  zoneId: string,
  domain: string,
  ip: string,
  token: string,
  transport: PreviewDnsTransport = {},
): Promise<void> {
  if (!isTailscaleIpv4(ip)) {
    throw new Error('Target IP must be a private Tailscale IPv4.');
  }
  const name = `*.${domain.toLowerCase()}`;
  const existing =
    (await cfApi<Array<{ id: string; type?: string }>>(
      `/zones/${encodeURIComponent(zoneId)}/dns_records?name=${encodeURIComponent(name)}`,
      token,
      { method: 'GET' },
      transport,
    )) ?? [];

  // Remove conflicting CNAME/AAAA records on *.<domain> before writing the A record.
  const conflicting = existing.filter((r) => r.type === 'CNAME' || r.type === 'AAAA');
  for (const rec of conflicting) {
    await cloudflareDeleteRecord(zoneId, rec.id, token, transport);
  }

  const existingA = existing.filter((r) => !r.type || r.type === 'A');
  const payload = { type: 'A', name, content: ip, ttl: 120, proxied: false };
  if (existingA.length) {
    await cfApi(
      `/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(existingA[0]!.id)}`,
      token,
      { method: 'PUT', body: payload },
      transport,
    );
    for (const extra of existingA.slice(1)) {
      await cloudflareDeleteRecord(zoneId, extra.id, token, transport);
    }
  } else {
    await cfApi(`/zones/${encodeURIComponent(zoneId)}/dns_records`, token, { method: 'POST', body: payload }, transport);
  }
}

/** Creates a temporary `_acme-challenge.<domain>` TXT record and returns its Cloudflare record ID for cleanup. */
export async function cloudflareCreateAcmeTxt(
  zoneId: string,
  domain: string,
  txt: string,
  token: string,
  transport: PreviewDnsTransport = {},
): Promise<string> {
  const name = `_acme-challenge.${domain.toLowerCase()}`;
  const created = await cfApi<{ id: string }>(
    `/zones/${encodeURIComponent(zoneId)}/dns_records`,
    token,
    { method: 'POST', body: { type: 'TXT', name, content: txt, ttl: 60 } },
    transport,
  );
  return created.id;
}

/** Deletes a Cloudflare DNS record by ID (used to clean up `_acme-challenge` TXT records). */
export async function cloudflareDeleteRecord(
  zoneId: string,
  recordId: string,
  token: string,
  transport: PreviewDnsTransport = {},
): Promise<void> {
  await cfApi(`/zones/${encodeURIComponent(zoneId)}/dns_records/${encodeURIComponent(recordId)}`, token, { method: 'DELETE' }, transport);
}

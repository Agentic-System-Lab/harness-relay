import type { PreviewDomainSource, PreviewDomainValidationError, PreviewRemoteReason } from './types.ts';

/** Common multi-label public suffixes used to keep remote preview hosts on a distinct site from the chat UI. */
const MULTI_LABEL_PUBLIC_SUFFIXES = new Set([
  'ts.net',
  'co.uk',
  'org.uk',
  'gov.uk',
  'ac.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'or.jp',
  'ne.jp',
  'com.tw',
  'org.tw',
  'net.tw',
  'edu.tw',
  'gov.tw',
  'com.cn',
  'com.hk',
  'com.sg',
  'com.br',
  'co.in',
  'co.kr',
  'github.io',
  'pages.dev',
  'workers.dev',
  'duckdns.org',
  'dedyn.io',
]);

const PREVIEW_DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const DUCKDNS_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** Whether `ip` is a Tailscale CGNAT IPv4 address (`100.64.0.0/10`, RFC 6598). */
export function isTailscaleIpv4(ip: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip.trim());
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (a !== 100 || b < 64 || b > 127) return false;
  return c >= 0 && c <= 255 && d >= 0 && d <= 255;
}

/** Whether `port` is a valid unprivileged TCP port (`1024..65535`) for Relay's built-in preview TLS listener. */
export function isValidPreviewTlsPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

/**
 * Security gate for binding Relay's built-in preview-only HTTPS listener (`bend/security.bend`:
 * `preview_tls_bind_allowed`). Only binds to a validated private Tailscale IPv4 on an unprivileged port
 * (never `0.0.0.0`, never a public IP).
 */
export function previewTlsBindAllowed(ip: string, port: number): boolean {
  return isTailscaleIpv4(ip) && isValidPreviewTlsPort(port);
}

/**
 * Normalizes user input for DuckDNS (either bare subdomain `my-relay` or `my-relay.duckdns.org`) into
 * `{ label, domain }`, rejecting invalid labels, multi-level subdomains, URLs, or other hosts.
 */
export function normalizeDuckDnsDomain(raw: string): { ok: true; label: string; domain: string } | { ok: false } {
  const clean = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!clean) return { ok: false };
  const label = clean.endsWith('.duckdns.org') ? clean.slice(0, -'.duckdns.org'.length) : clean;
  if (!DUCKDNS_LABEL_RE.test(label)) return { ok: false };
  return { ok: true, label, domain: `${label}.duckdns.org` };
}

/** Extracts the lowercase hostname from a Host header or hostname string (preserving bare and bracketed IPv6). */
export function stripHostPort(host: string): string {
  const trimmed = host.trim().toLowerCase();
  if (!trimmed) return '';
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']');
    return close > 0 ? trimmed.slice(0, close + 1) : trimmed;
  }
  const firstColon = trimmed.indexOf(':');
  if (firstColon !== -1 && trimmed.indexOf(':', firstColon + 1) !== -1) return trimmed;
  return (firstColon === -1 ? trimmed : trimmed.slice(0, firstColon)).replace(/\.$/, '');
}

/** Whether `hostname` is a loopback host where local `p-….localhost` previews work without a dedicated HTTPS domain. */
export function isLocalPreviewHost(hostname: string): boolean {
  const clean = stripHostPort(hostname);
  return clean === 'localhost' || clean === '[::1]' || clean === '::1' || clean === '127.0.0.1';
}

/** Best-effort registrable domain (eTLD+1) used to keep preview hosts on a distinct site from the parent UI. */
export function registrableDomain(hostname: string): string {
  const labels = stripHostPort(hostname).split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_LABEL_PUBLIC_SUFFIXES.has(lastTwo)) return labels.slice(-3).join('.');
  return lastTwo;
}

/** Validates the bare DNS domain syntax of a remote preview domain (rejecting URLs, wildcards, ports, IPs, and `.localhost`). */
export function validatePreviewDomainSyntax(
  raw: string,
): { ok: true; domain: string } | { ok: false; error: Exclude<PreviewDomainValidationError, 'same-site'> } {
  const clean = raw.trim().toLowerCase();
  if (!clean) return { ok: false, error: 'invalid' };
  if (clean === 'localhost' || clean.endsWith('.localhost')) return { ok: false, error: 'localhost' };
  if (clean.length > 240 || !PREVIEW_DOMAIN_RE.test(clean)) return { ok: false, error: 'invalid' };
  return { ok: true, domain: clean };
}

/** Whether `domain` shares the same site (equal, parent/child, or same eTLD+1) as a non-local chat `host`. */
export function previewDomainSharesSite(domain: string, host: string): boolean {
  const cleanHost = stripHostPort(host);
  if (!cleanHost || isLocalPreviewHost(cleanHost)) return false;
  const cleanDomain = stripHostPort(domain);
  if (!cleanDomain) return false;
  return (
    cleanDomain === cleanHost ||
    cleanDomain.endsWith('.' + cleanHost) ||
    cleanHost.endsWith('.' + cleanDomain) ||
    registrableDomain(cleanDomain) === registrableDomain(cleanHost)
  );
}

/**
 * Full validation for saving a remote preview domain in Settings → Advanced (`bend/security.bend`:
 * `preview_domain_save_allowed`). Rejects invalid DNS syntax, `.localhost`, and any domain sharing a site
 * with a non-local `parentHost`.
 */
export function validatePreviewDomain(
  raw: string,
  parentHost?: string,
): { ok: true; domain: string } | { ok: false; error: PreviewDomainValidationError } {
  const syntax = validatePreviewDomainSyntax(raw);
  if (!syntax.ok) return syntax;
  if (parentHost && previewDomainSharesSite(syntax.domain, parentHost)) {
    return { ok: false, error: 'same-site' };
  }
  return syntax;
}

/**
 * Resolves the effective remote preview domain (`bend/security.bend`: `preview_domain_resolve`):
 * a valid saved override wins over startup `RELAY_PREVIEW_DOMAIN`; invalid stored values fail closed.
 */
export function resolvePreviewDomain(
  saved: string | undefined,
  env: string | undefined,
): { effective?: string; source: PreviewDomainSource } {
  if (typeof saved === 'string') {
    const ok = validatePreviewDomainSyntax(saved);
    if (ok.ok) return { effective: ok.domain, source: 'saved' };
  }
  if (typeof env === 'string') {
    const ok = validatePreviewDomainSyntax(env);
    if (ok.ok) return { effective: ok.domain, source: 'env' };
  }
  return { source: 'unset' };
}

/**
 * Whether a preview request from `parent` is allowed (`undefined`) or must be rejected with a specific reason
 * (`bend/security.bend`: `remote_preview_gate`).
 */
export function remotePreviewFailureReason(
  parent: { protocol: string; hostname: string },
  domain?: string,
): PreviewRemoteReason | undefined {
  if (isLocalPreviewHost(parent.hostname)) return undefined;
  if (parent.protocol !== 'https:') return 'not-https';
  if (!domain) return 'missing';
  const syntax = validatePreviewDomainSyntax(domain);
  if (!syntax.ok) return 'missing';
  if (previewDomainSharesSite(syntax.domain, parent.hostname)) return 'same-site';
  return undefined;
}

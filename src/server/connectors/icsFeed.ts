import { isLoopbackHost, localAddresses, relayPorts, isLocalHost } from '../relaySandbox';
import { checkedAddresses, pinnedSend, SYSTEM_NET, type McpNet } from '../oauth/net';
import { t } from '../i18n';
import { answerText, parseEvents, type CalendarEvent } from './caldav';
import type { CalendarBackend } from './calendar';

/*
 * Read-only iCalendar (.ics) subscription feeds (such as Google Calendar's private iCal link):
 * - Strictly HTTPS for remote feeds (plain HTTP only on loopback in offline tests).
 * - Never follows redirects, and checks/pins remote DNS addresses through `oauth/net.ts` so a feed
 *   URL can never reach loopback, private LAN, link-local or cloud metadata endpoints (SSRF guard).
 * - Secret feed URLs are stored in SecretStore (`calendar-<id>`) and masked before reaching `app_settings`
 *   or the UI (`maskIcsUrl()`).
 * - Strictly read-only: `add()` always refuses writes (mirrored in `bend/security.bend`).
 */

/** Maximum size of a fetched .ics calendar feed (4 MB). */
const MAX_ICS_BYTES = 4 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;

export interface IcsUrlCheck {
  ok: boolean;
  local: boolean;
  url?: URL;
}

/**
 * Pure URL safety check for an ICS subscription feed.
 * Mirrors `ics_url_allowed` in `bend/security.bend`:
 * - Remote URLs must be HTTPS without userinfo or fragments.
 * - Plain HTTP is refused for non-loopback hosts.
 * - Relay's own loopback/local ports are always refused.
 */
export function checkIcsUrl(raw: string, own: readonly string[] = localAddresses()): IcsUrlCheck {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { ok: false, local: false };
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || url.username || url.password || url.hash) return { ok: false, local: false };
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { ok: false, local: false };
  const local = isLoopbackHost(host);
  if (url.protocol === 'http:' && !local) return { ok: false, local: false };
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
  if (isLocalHost(host, own) && relayPorts().includes(port)) return { ok: false, local };
  return { ok: true, local, url };
}

/**
 * Masks sensitive path tokens and query values in a private iCal subscription URL so the
 * stored secret URL never leaks into `app_settings`, logs, or client views.
 * Mirrors `ics_view_exposes_raw_url` in `bend/security.bend`.
 */
export function maskIcsUrl(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const maskedPath = u.pathname
      .replace(/\/private-[^/]+/gi, '/private-••••')
      .replace(/\/([a-f0-9]{16,}|[A-Za-z0-9_-]{24,})(?=\/|$)/g, '/••••');
    const maskedQuery = u.search ? '?••••' : '';
    return `${u.origin}${maskedPath}${maskedQuery}`;
  } catch {
    return 'https://••••';
  }
}

/** Fetches an ICS subscription feed with SSRF protection (pinned public DNS, no redirects) and a 4 MB cap. */
export async function fetchIcsFeed(rawUrl: string, net: McpNet = SYSTEM_NET, own: readonly string[] = localAddresses()): Promise<string> {
  const checked = checkIcsUrl(rawUrl, own);
  if (!checked.ok || !checked.url) throw new Error(t().connectorBadUrl);
  const url = checked.url;
  const addresses = checked.local ? undefined : await checkedAddresses(url, net, own);
  const res = await (net.send ?? pinnedSend)(
    url,
    {
      method: 'GET',
      headers: { accept: 'text/calendar, text/plain;q=0.9', 'user-agent': 'Harness-Relay' },
      timeoutMs: FETCH_TIMEOUT_MS,
    },
    addresses,
  );
  if (res.status >= 300 && res.status < 400) {
    await res.body?.cancel();
    throw new Error(t().conn.icsRedirectRefused);
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(t().conn.calStatus(t().conn.calListFailed, `${res.status} ${res.statusText}`.trim()));
  }
  const body = await answerText(res, MAX_ICS_BYTES, t().appsTooLarge);
  if (!/BEGIN:VCALENDAR/i.test(body)) throw new Error(t().conn.icsInvalid);
  return body;
}

/** Parses an event's start/end day or timestamp to check overlap with `[from, to]`. */
function eventWindow(ev: CalendarEvent): { start: number; end: number } | undefined {
  if (ev.at !== undefined) {
    const end = parseShownTime(ev.end);
    return { start: ev.at, end: end !== undefined && end > ev.at ? end : ev.at + 1 };
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})\s+\(all day\)$/.exec(ev.start);
  if (!day) return undefined;
  const start = Date.UTC(+day[1]!, +day[2]! - 1, +day[3]!);
  const endDay = /^(\d{4})-(\d{2})-(\d{2})\s+\(all day\)$/.exec(ev.end ?? '');
  const end = endDay ? Date.UTC(+endDay[1]!, +endDay[2]! - 1, +endDay[3]! + 1) : start + 86_400_000;
  return { start, end: Math.max(end, start + 86_400_000) };
}

function parseShownTime(shown: string | undefined): number | undefined {
  if (!shown) return undefined;
  const m = /^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2})\s+UTC$/.exec(shown);
  if (!m) return undefined;
  return Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!);
}

/** Filters parsed iCalendar events to those overlapping `[from, to]` (sorted chronologically). */
export function icsEventsInRange(ics: string, from: number, to: number): CalendarEvent[] {
  const events = parseEvents(ics);
  return events
    .filter((ev) => {
      const w = eventWindow(ev);
      if (!w) return false;
      return w.start < to && w.end > from;
    })
    .sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}

/** Pure read-only guard: ICS subscription feeds NEVER permit writes (`bend/security.bend`: `ics_can_write`). */
export function icsCanWrite(): false {
  return false;
}

/** Read-only CalendarBackend backed by a private iCal (.ics) feed URL kept in SecretStore. */
export function icsFeedBackend(secretUrl: string, net: McpNet = SYSTEM_NET): CalendarBackend {
  return {
    events: async (from, to) => {
      if (!secretUrl) throw new Error(t().conn.icsMissingUrl);
      const ics = await fetchIcsFeed(secretUrl, net);
      return icsEventsInRange(ics, from, to);
    },
    add: async () => {
      if (!icsCanWrite()) throw new Error(t().conn.icsReadOnly);
    },
  };
}

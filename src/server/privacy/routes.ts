/*
 * The HTTP routes of a conversation that open a channel (`channels.ts`), refused for a private project's chat before
 * their handler runs (`app.ts`'s gate on `/api/conversations/:id/*`). Reading stays: what these routes would show
 * cannot exist for a private chat, and the page asks for it in every chat. Stopping what runs stays too.
 */
import type { Channel } from './channels';

/** What a write to a conversation's route opens, by the path after `/api/conversations/:id/`. */
const ROUTE_CHANNELS: { path: RegExp; channel: Channel; methods?: readonly string[] }[] = [
  { path: /^share(\/|$)/, channel: 'share' },
  { path: /^preview(\/|$)/, channel: 'preview' },
  { path: /^computer(\/|$)/, channel: 'computer' },
  { path: /^handovers\//, channel: 'gateway' },
  { path: /^outbox\//, channel: 'gateway' },
  // An automation, its webhook, a check of what it waits for, its design and a run now; removing one stays.
  { path: /^schedule(\/hook)?$/, channel: 'schedule', methods: ['PUT', 'POST', 'PATCH'] },
  { path: /^schedule\/(check|design|run)$/, channel: 'schedule' },
  { path: /^messages\/[^/]+\/schedule$/, channel: 'schedule' },
  { path: /^messages\/[^/]+\/(secrets|commands|interactive)\//, channel: 'commands' },
  { path: /^commands\/[^/]+\/(try|approve)$/, channel: 'commands' },
  { path: /^revise-team$/, channel: 'lead.team' },
  { path: /^lead-review$/, channel: 'lead.review' },
  { path: /^messages\/[^/]+\/review$/, channel: 'lead.review' },
  { path: /^group$/, channel: 'move' },
];

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The channel a request to `/api/conversations/:id/<rest>` opens, or undefined for one that opens none (a message,
 * the Files panel, a stop, any read).
 */
export function routeChannel(method: string, rest: string): Channel | undefined {
  const m = method.toUpperCase();
  if (READS.has(m)) return undefined;
  for (const r of ROUTE_CHANNELS) if (r.path.test(rest) && (!r.methods || r.methods.includes(m))) return r.channel;
  return undefined;
}

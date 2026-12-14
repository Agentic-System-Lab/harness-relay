/*
 * The channels by which a chat's words could leave it (docs/architecture.md, "Private projects"): every way
 * Harness Relay itself hands what a chat holds to a model, a service, another chat or another computer, other than
 * the chat's own members' turns. Each is registered here by name, and a private project's chat has every one of them
 * closed (mode M1): no lead member, no memory, no tools, no sharing. A new channel is added here first, closed to a
 * private chat, before it is wired in; `test/privacy-egress.test.ts` keeps the server's model calls behind this list.
 *
 * Not a setting: no switch, entitlement or option opens one for a private chat (the local-first design's I7).
 */
import { HttpError } from '../errors';
import { t } from '../i18n';
import type { PrivacyMode } from '../../shared/types';

export const CHANNELS = [
  // The lead member, which runs on the CLI and model the user chose for it, mostly a service elsewhere.
  'lead.title', // naming a chat by its first message, and sorting it into a sidebar group
  'lead.team', // designing or changing a chat's team (auto team)
  'lead.review', // reviewing the team's replies
  'lead.approvals', // Approve for me: reviewing each approval request with the user's messages
  'lead.skill', // the lead member's built-in skills (the doctor)
  'lead.drafts', // drafting a template, team checks or a schedule for an editor
  'lead.project', // planning a project's chats, and reviewing a project for adjustments
  'lead.organize', // suggesting how to organize the sidebar's groups
  // Models the server asks itself.
  'decision', // the decision model (Labs), and its examples from other chats
  'rlm', // RLM mode's sub-model and run_code (Labs)
  'voice.cloud', // voice input and meeting notes transcribed by a service
  // What reads across chats.
  'memory', // long-term memory: saving notes from a reply, and recalling them into a turn
  'suggestions', // suggestions to explore, which read the user's chats
  'agentsview', // the chat sent to AgentsView
  'notifications.text', // a reply's words in a push notification, which goes through the browser maker's service
  // Tools and services.
  'gateway', // Harness Relay's own tools (mail, calendar, documents, browser, GitHub, Slack, Teams, jobs, meetings)
  'mcp', // the tool library's MCP servers and skills, and each CLI's own
  'computer', // the Cua computer
  'preview', // app previews, and publishing them
  'commands', // secrets, fixed and interactive commands an agent proposes
  'schedule', // automations, their webhooks and events
  'share', // sharing a chat as a gist
  'branch', // branching a chat, which may take it out of the project
  'move', // moving a chat into or out of the project
] as const;

export type Channel = (typeof CHANNELS)[number];

/** Whether a channel is open for a chat of this privacy mode (none, a chat of no private project: all are). */
export function channelOpen(privacy: PrivacyMode | undefined, channel: Channel): boolean {
  // M1 closes every channel. M2 and M3 will open some of them to their cloud workspace only, here.
  void channel;
  return privacy === undefined;
}

/** A private chat's channel refused: what the user is told, and the channel, for the page and the tests. */
export class PrivacyRefusal extends HttpError {
  constructor(
    public channel: Channel | 'member' | 'not-ready' | 'sealed-domain' | 'sealed-listener' | 'sealed-runtime' | 'activation',
    message?: string,
  ) {
    super(409, message ?? t().privateRefused(channel as Channel), 'private');
  }
}

/** Refuses (throws `PrivacyRefusal`) when a channel is closed for a chat of this privacy mode. */
export function assertChannel(privacy: PrivacyMode | undefined, channel: Channel): void {
  if (!channelOpen(privacy, channel)) throw new PrivacyRefusal(channel);
}

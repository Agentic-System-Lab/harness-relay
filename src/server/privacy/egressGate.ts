/*
 * The one gate every model run and inference request Harness Relay starts goes through (docs/architecture.md,
 * "Private projects"): a chat member's turn, the lead member's runs, and the models the server asks itself. Each
 * names the chat or project it is about, by its privacy mode, and where it goes; a destination a private chat may not
 * reach throws `PrivacyRefusal` before anything is sent, so that a path that forgot a check fails rather than sends.
 *
 * `test/privacy-egress.test.ts` reads the server's code for every runner call and inference request and fails when
 * one has no `assertDestination()` before it, or no `// egress:` note saying why it needs none (a run that reads
 * no chat, or reads them with private chats left out first).
 */
import type { PermissionLevel, PrivacyMode, PrivacyReadiness, Provider } from '../../shared/types';
import type { PrivateEndpoint } from '../../shared/privacy';
import { assertChannel, type Channel } from './channels';
import { assertLevel, assertMember, assertReady } from './membership';

export type Destination =
  /** A run of the lead member's, on the CLI and model chosen for it. */
  | { kind: 'lead'; channel: Extract<Channel, `lead.${string}`> }
  /** A model the server asks itself, or one it asks through a CLI. */
  | { kind: 'model'; channel: Extract<Channel, 'decision' | 'rlm' | 'voice.cloud'> }
  /** A member's turn in the chat. */
  | {
      kind: 'member';
      member: { name: string; provider: Provider; model?: string };
      endpoints: readonly PrivateEndpoint[];
      level: PermissionLevel;
      readiness: PrivacyReadiness;
    };

/**
 * Refuses (throws `PrivacyRefusal`) a destination a chat of this privacy mode may not reach. A chat of no private
 * project (`privacy` undefined) reaches all of them.
 */
export function assertDestination(privacy: PrivacyMode | undefined, dest: Destination): void {
  if (!privacy) return;
  switch (dest.kind) {
    case 'lead':
    case 'model':
      // No lead member nor model of the server's runs in a private runtime yet (stage 2): none is reached.
      assertChannel(privacy, dest.channel);
      return;
    case 'member':
      // Modelled in `bend/privacy.bend` (`member_allowed`): ready, below full access and without Approve for me,
      // an open agent on a model connection on this computer.
      assertReady(privacy, dest.readiness);
      assertLevel(privacy, dest.level);
      assertMember(privacy, dest.member, dest.endpoints, dest.level);
      return;
  }
}

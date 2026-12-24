import { cwdSettings, levelSettings, type CheckList, type Permission, type PermissionLevel } from '../shared/types';
import { startingChecks } from './checks';
import type { Team } from './components/TeamEditor';

/** The level New chat and New automation start with: Approve for me, or read-only where the default folders refuse edit mode. */
export const startingLevel = (editRefused = false): PermissionLevel => (editRefused ? 'read-only' : 'auto');

/** The permission that level runs with: the one Common apps' answers are asked for before either page opens. */
export const startingPermission = (editRefused = false): Permission => levelSettings(startingLevel(editRefused), {}).permission;

/**
 * A new conversation's team, from New chat and New automation: the lead agent designs the team for each
 * question, so only the settings are chosen there. It starts in the default working directories (`cwds`,
 * the first where agents start), with Approve for me (Edit, the lead agent reviewing each request before
 * the user is asked), or read-only where edit mode is refused in those folders (`editRefused`: one holds
 * the home folder, say, as the desktop app's default does); with lead review off (the box unticked each
 * time: only the user turns it on, there or later in the chat), and with Settings' default team checks
 * (`checksDefault`), there to change or remove.
 */
export function autoTeam(
  cwds: string[],
  autoConfirm: boolean,
  checksDefault?: CheckList,
  editRefused = false,
  level?: PermissionLevel,
  leadReview = false,
): Team {
  const checks = startingChecks(checksDefault);
  const { permission, approvals } = levelSettings(level ?? startingLevel(editRefused), {});
  return {
    agents: [],
    settings: {
      mode: 'roundtable',
      rounds: 1,
      maxHops: 8,
      permission,
      ...(approvals ? { approvals } : {}),
      ...cwdSettings(cwds),
      autoTeam: true,
      ...(autoConfirm ? { autoConfirm } : {}),
      ...(leadReview ? { leadReview: true } : {}),
      ...(checks ? { checks } : {}),
    },
  };
}

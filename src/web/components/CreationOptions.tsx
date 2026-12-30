import type { ConversationSchedule, ProviderModels, ProviderStatus, TechDepth } from '../../shared/types';
import { useT } from '../i18n';
import { LeadReviewOption, TeamEditor, TechDepthOption, type Team } from './TeamEditor';

/**
 * The team's options under New chat's and New automation's "More settings" (the pages' own disclosure):
 * its permission, working directories and so on. Each page names its chat by itself (New chat by its first
 * question, then the lead member; New automation by its message's first line), so neither asks for a title.
 */
export function CreationOptions({
  team,
  onTeam,
  providers,
  catalog,
  schedule,
  onDrafting,
  checksApart,
  inProject,
}: {
  /** New chat in a project with a folder: it works in that folder, its team in its own worktree of it (Full access asks first). */
  inProject?: boolean;
  team: Team;
  onTeam: (team: Team) => void;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  schedule?: ConversationSchedule;
  /** Told while the lead agent writes the team checks: the page holds its submit button meanwhile. */
  onDrafting?: (busy: boolean) => void;
  /** The team checks left out, for the page to show them apart (`CreationChecks`), after its other options. */
  checksApart?: boolean;
}) {
  return (
    <TeamEditor
      value={team}
      onChange={onTeam}
      providers={providers}
      catalog={catalog}
      teamOptionsInEditor={false}
      checksInEditor={!checksApart}
      schedule={schedule}
      onDrafting={onDrafting}
      inProject={inProject}
    />
  );
}

/**
 * New chat's and New automation's team checks ("Advanced settings"), last under More settings: after the
 * team's confirmation, lead review, and optional soft budget limit (`CreationOptions` with `checksApart`).
 */
export function CreationChecks({
  team,
  onTeam,
  providers,
  catalog,
  schedule,
  onDrafting,
}: {
  team: Team;
  onTeam: (team: Team) => void;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  schedule?: ConversationSchedule;
  onDrafting?: (busy: boolean) => void;
}) {
  return (
    <TeamEditor
      only="checks"
      value={team}
      onChange={onTeam}
      providers={providers}
      catalog={catalog}
      teamOptionsInEditor={false}
      schedule={schedule}
      onDrafting={onDrafting}
    />
  );
}

export function CreationTeamOptions({
  team,
  onTeam,
  automaticLabel,
  defaultTechDepth,
}: {
  team: Team;
  onTeam: (team: Team) => void;
  automaticLabel: string;
  defaultTechDepth?: TechDepth;
}) {
  const t = useT();
  return (
    <div className="creation-team-options">
      <fieldset className="team-confirmation">
        <legend>{t.newChat.afterDesign}</legend>
        {[false, true].map((auto) => (
          <label key={String(auto)}>
            <input
              type="radio"
              name="team-confirmation"
              checked={Boolean(team.settings.autoConfirm) === auto}
              onChange={() => onTeam({ ...team, settings: { ...team.settings, autoConfirm: auto || undefined } })}
            />
            {auto ? automaticLabel : t.newChat.waitForMe}
          </label>
        ))}
      </fieldset>
      <LeadReviewOption
        enabled={Boolean(team.settings.leadReview)}
        onChange={(on) => onTeam({ ...team, settings: { ...team.settings, leadReview: on || undefined } })}
      />
      <TechDepthOption
        value={team.settings.techDepth}
        inherited={defaultTechDepth}
        onChange={(techDepth) => onTeam({ ...team, settings: { ...team.settings, techDepth } })}
      />
    </div>
  );
}

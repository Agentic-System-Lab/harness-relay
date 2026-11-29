import { cwdsOf, permissionLevel, type ConversationSchedule, type ProviderModels, type ProviderStatus } from '../../shared/types';
import { useT } from '../i18n';
import { LeadReviewOption, TeamEditor, type Team } from './TeamEditor';

export function CreationOptions({
  team,
  onTeam,
  providers,
  catalog,
  title,
  onTitle,
  titlePlaceholder,
  schedule,
  onDrafting,
  bare,
}: {
  team: Team;
  onTeam: (team: Team) => void;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  /** Its title field (New automation's); New chat has none: the first question names it, then the lead member. */
  title?: string;
  onTitle?: (title: string) => void;
  titlePlaceholder?: string;
  schedule?: ConversationSchedule;
  /** Told while the lead agent writes the team checks: the page holds its submit button meanwhile. */
  onDrafting?: (busy: boolean) => void;
  /** Inside a disclosure of the page's own (New chat's "More settings"): the fields alone. */
  bare?: boolean;
}) {
  const t = useT();
  const fields = (
    <>
      <TeamEditor
        value={team}
        onChange={onTeam}
        providers={providers}
        catalog={catalog}
        teamOptionsInEditor={false}
        schedule={schedule}
        onDrafting={onDrafting}
      />
      {onTitle && (
        <label className="field">
          <span>{t.newChat.optionalTitle}</span>
          <input className="title-input" value={title ?? ''} placeholder={titlePlaceholder} onChange={(e) => onTitle(e.target.value)} />
        </label>
      )}
    </>
  );
  if (bare) return fields;
  return (
    <details className="chat-options">
      <summary>
        <strong>{t.newChat.options}</strong>
        <span className="muted small">{[t.permissions[permissionLevel(team.settings)].label, ...cwdsOf(team.settings)].join(' · ')}</span>
      </summary>
      {fields}
    </details>
  );
}

export function CreationTeamOptions({
  team,
  onTeam,
  automaticLabel,
}: {
  team: Team;
  onTeam: (team: Team) => void;
  automaticLabel: string;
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
    </div>
  );
}

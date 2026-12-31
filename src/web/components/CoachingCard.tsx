import type { CoachingNudgeKind, CoachingPlaybookId, CoachingSnapshot } from '../../shared/types';
import { selectCoachingNudge } from '../../shared/coaching';
import { actionForCoachingStage, targetForCoachingNudge } from '../coaching';
import { useI18n } from '../i18n';
import { siteDocUrl } from '../siteDocs';
import { CoachingNudgeArt } from './CoachingNudgeArt';
import { CheckIcon, ExternalIcon, SparkleIcon } from './icons';

/**
 * Compact 4-stage AI collaboration milestone card shown on the Home page while coaching mode is on
 * and at least one behavioral milestone remains (`coachingHomeCardVisible()` in `src/shared/coaching.ts`).
 * Uses neutral surface tokens (never warn amber) so it stays calm and never competes with urgent
 * "Needs your decision" cues.
 */
export function CoachingCard({
  snapshot,
  dismissedNudges,
  onStartPlaybook,
  onStartProject,
  onOpenMindsetTour,
  onDismissCard,
  onDismissNudge,
}: {
  snapshot: CoachingSnapshot;
  dismissedNudges: ReadonlySet<CoachingNudgeKind>;
  onStartPlaybook: (playbook: CoachingPlaybookId) => void;
  onStartProject: () => void;
  onOpenMindsetTour: () => void;
  onDismissCard: () => void;
  onDismissNudge: (kind: CoachingNudgeKind) => void;
}) {
  const { t, lang } = useI18n();
  const c = t.coaching;
  const activeNudge = selectCoachingNudge({
    enabled: snapshot.enabled,
    running: false,
    hasPendingNeed: false,
    signals: snapshot.signals,
    dismissed: dismissedNudges,
  });
  const nudgeCopy = activeNudge ? c.nudges[activeNudge] : undefined;
  const nudgeTarget = activeNudge ? targetForCoachingNudge(activeNudge) : undefined;

  return (
    <section className="coaching-card" aria-label={c.card.title}>
      <header className="coaching-card-head">
        <div className="coaching-card-heading">
          <span className="coaching-card-icon" aria-hidden="true">
            <SparkleIcon size={16} />
          </span>
          <h2>{c.card.title}</h2>
          <span className="coaching-card-progress">{c.card.progress(snapshot.completedCount, snapshot.stages.length)}</span>
        </div>
        <div className="coaching-card-head-actions">
          <a
            className="ghost small-button button-link coaching-guide-link"
            href={siteDocUrl(lang, 'aiCollaboration')}
            target="_blank"
            rel="noreferrer"
          >
            <span>{c.card.openGuide}</span>
            <ExternalIcon size={12} />
          </a>
          <button
            type="button"
            className="icon-button coaching-card-dismiss"
            aria-label={c.card.dismiss}
            title={c.card.dismiss}
            onClick={onDismissCard}
          >
            ×
          </button>
        </div>
      </header>
      <p className="coaching-card-sub muted small">{c.card.subtitle}</p>
      <ol className="coaching-stages">
        {snapshot.stages.map((stage, index) => {
          const copy = c.stages[stage.id];
          const isNext = !stage.done && snapshot.nextStage === stage.id;
          const action = actionForCoachingStage(stage.id);
          return (
            <li key={stage.id} className={`coaching-stage${stage.done ? ' done' : ''}${isNext ? ' next' : ''}`}>
              <span className="coaching-stage-mark" aria-hidden="true">
                {stage.done ? <CheckIcon size={12} /> : index + 1}
              </span>
              <div className="coaching-stage-body">
                <div className="coaching-stage-title-row">
                  <strong className="coaching-stage-title">{copy.title}</strong>
                  {isNext && <span className="coaching-next-pill">{c.card.nextBadge}</span>}
                </div>
                <p className="coaching-stage-desc small muted">{copy.summary}</p>
                {!stage.done && (
                  <div className="coaching-stage-action">
                    {action.kind === 'playbook' ? (
                      <button type="button" className="ghost small-button" onClick={() => onStartPlaybook(action.playbook)}>
                        {copy.action}
                      </button>
                    ) : (
                      <button type="button" className="ghost small-button" onClick={onStartProject}>
                        {copy.action}
                      </button>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {activeNudge && nudgeCopy && nudgeTarget && (
        <div className={`coaching-nudge-strip${nudgeTarget.art ? ' has-art' : ''}`} role="note">
          <div className="coaching-nudge-main">
            <p className="coaching-nudge-text small">{nudgeCopy.text}</p>
            {nudgeTarget.art && <CoachingNudgeArt kind={nudgeTarget.art} />}
          </div>
          <div className="coaching-nudge-actions">
            {nudgeTarget.playbook ? (
              <button type="button" className="ghost small-button" onClick={() => onStartPlaybook(nudgeTarget.playbook!)}>
                {nudgeCopy.action}
              </button>
            ) : nudgeTarget.openTour ? (
              <button type="button" className="ghost small-button" onClick={onOpenMindsetTour}>
                {nudgeCopy.action}
              </button>
            ) : nudgeTarget.href ? (
              <a className="ghost small-button button-link" href={nudgeTarget.href}>
                {nudgeCopy.action}
              </a>
            ) : null}
            <button
              type="button"
              className="icon-button coaching-nudge-close"
              aria-label={c.nudgeDismiss}
              title={c.nudgeDismiss}
              onClick={() => onDismissNudge(activeNudge)}
            >
              ×
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

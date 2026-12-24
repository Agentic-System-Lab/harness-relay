import { Fragment } from 'react';
import type { ConversationSummary } from '../../shared/types';
import { fromHomeScreen } from '../alerts';
import { RECOMMENDED_TOOLS_ANCHOR, hashFor, revealAnchor, settingsHref } from '../route';
import { useT } from '../i18n';
import { useSeasonalTheme } from '../seasonal';
import { AnimatedLogo } from './Logo';
import { MenuButton } from './MenuButton';
import { CheckIcon, ChevronIcon } from './icons';
import { createItems } from './createMenu';

/**
 * The home page (#/): the mark in the middle and the tagline under it (in English on two lines). A new chat and a waiting team are reachable even with the sidebar closed.
 *
 * The mark is the Logo's drawing (Claude, Codex and Grok's dots) at 96px, its animation once on each
 * load: the dots spiral in and meet while the mark turns once (`AnimatedLogo`, styles.css `.logo-motion`).
 */
export function Home({
  waiting,
  mobile,
  welcome,
  kitSetup,
  members,
  onNewMeeting,
  onNewGroup,
}: {
  waiting?: ConversationSummary;
  mobile: boolean;
  /** A first visit: a first question (or a first member, with none ready), and the tour beside it. */
  welcome?: { onTour: () => void };
  /** First-run onboarding: offer scenario tool kits between adding the first member and asking a question. */
  kitSetup?: { onSkip: () => void };
  /** How many members can answer; undefined until known. */
  members?: number;
  /** Starts a fresh conversation ready for local meeting notes. */
  onNewMeeting?: () => void;
  /** New group, from the ▾: its name field opens in the sidebar. */
  onNewGroup: () => void;
}) {
  const t = useT();
  const seasonal = useSeasonalTheme();
  // No member can answer yet: adding one is the first step, not a question.
  const noMember = members === 0;
  const pickKitsStep = !noMember && Boolean(kitSetup);
  return (
    <div className="page-center">
      <div className="home-hero">
        <AnimatedLogo className="home-logo" seasonal />
        <h1 className="home-line">
          {t.home.tagline.split('\n').map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {line}
            </Fragment>
          ))}
        </h1>
        {seasonal && <p className="home-greeting">{t.settings.seasonal.greetings[seasonal]}</p>}
        {kitSetup && (
          <ol className="home-steps" aria-label={t.home.setupStepsLabel}>
            <li className={noMember ? 'home-step current' : 'home-step done'} aria-current={noMember ? 'step' : undefined}>
              <span className="home-step-num" aria-hidden="true">
                {noMember ? '1' : <CheckIcon size={12} />}
              </span>
              <span>{t.home.stepMember}</span>
            </li>
            <li className={pickKitsStep ? 'home-step current' : 'home-step'} aria-current={pickKitsStep ? 'step' : undefined}>
              <span className="home-step-num" aria-hidden="true">
                2
              </span>
              <span>{t.home.stepKits}</span>
            </li>
            <li className="home-step">
              <span className="home-step-num" aria-hidden="true">
                3
              </span>
              <span>{t.home.stepAsk}</span>
            </li>
          </ol>
        )}
        <div className="home-actions">
          {pickKitsStep ? (
            <>
              <a className="primary home-start-kits" href={settingsHref('apps')} onClick={() => revealAnchor(RECOMMENDED_TOOLS_ANCHOR)}>
                {t.home.pickKits}
              </a>
              <a className="ghost home-start" href={hashFor({ page: 'new' })} onClick={kitSetup?.onSkip}>
                {welcome ? t.home.tryQuestion : t.home.start}
              </a>
            </>
          ) : (
            /* New chat, and beside it the same ▾ as the sidebar's (design 8.4); adding a first member stands alone. */
            <span className={noMember ? 'home-split solo' : 'home-split'}>
              <a className="primary home-start" href={noMember ? settingsHref('overview') : hashFor({ page: 'new' })}>
                {noMember ? t.home.addMember : welcome ? t.home.tryQuestion : t.home.start}
              </a>
              {!noMember && (
                <MenuButton
                  className="primary home-more"
                  label={t.sidebar.moreToCreate}
                  items={createItems(t, { newMeeting: onNewMeeting, newGroup: onNewGroup })}
                >
                  <ChevronIcon size={15} />
                </MenuButton>
              )}
            </span>
          )}
          {welcome && (
            <button type="button" className="ghost home-tour" onClick={welcome.onTour}>
              {t.home.tour}
            </button>
          )}
        </div>
        {waiting && (
          <a className="home-waiting" href={hashFor({ page: 'chat', id: waiting.id })}>
            {t.home.waiting(waiting.title)}
          </a>
        )}
        {mobile && !fromHomeScreen() && (
          <a className="home-waiting" href={settingsHref('home-screen')}>
            {t.homeScreen.title}
          </a>
        )}
      </div>
    </div>
  );
}

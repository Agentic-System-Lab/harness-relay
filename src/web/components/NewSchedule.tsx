import { useEffect, useRef, useState } from 'react';
import {
  cwdSettings,
  cwdsOf,
  permissionLevel,
  type Conversation,
  type ConversationSchedule,
  type LeadAgentSettings,
  type ProviderModels,
  type ProviderStatus,
  type TechDepth,
} from '../../shared/types';
import { api, orCreateCwd } from '../api';
import { loadPart } from '../chunks';
import { useI18n } from '../i18n';
import { useLimits } from '../limits';
import { draftFrom, toUpdate, handOverHook, type ScheduleDraft } from '../schedule';
import { LAST_STEP, automationStarted, flowStep, newAutomationForm, scheduleStepProblems, type FlowStep } from '../flows';
import { leadLabel } from '../util';
import { routeFromHash } from '../route';
import { lastAutoConfirm, rememberAutoConfirm } from '../autoConfirm';
import { autoTeam } from '../autoTeam';
import { readUploads } from './MessageFiles';
import { ScheduleForm } from './ScheduleForm';
import type { DraftApp } from '../../shared/apps';
import { taskWithApps } from '../draftApps';
import type { DraftAppStatus } from '../draftAppStatus';
import { useDraftApps } from '../useDraftApps';
import { settingsHref } from '../route';
import { CreationPage } from './CreationPage';
import { CreationChecks, CreationOptions, CreationTeamOptions } from './CreationOptions';
import { FlowBack, FlowDraftNotice } from './Flow';
import { teamProblems, type Team } from './TeamEditor';
import { Loading } from './Loading';
import { newChatSkills } from './SkillMenu';
import { BudgetFields } from './BudgetFields';
import { budgetToDraft, formatBudgetSummary, parseBudgetDraft } from '../budget';

export interface NewAutomationDraft {
  apps?: DraftApp[];
  form: ScheduleDraft;
  withHook: boolean;
  team?: Team;
  /** The step of the flow it is at. */
  step?: FlowStep;
  /** Left for another page (not Settings, whose link comes back to it): the page offers to continue it, or start over. */
  away?: boolean;
  /** Optional working folder(s) and Lead review toggle carried over from a Lead coaching handoff. */
  pendingHandoff?: { cwds?: string[]; leadReview?: boolean };
}

export function createAutomationDraft(init?: {
  text?: string;
  files?: import('./MessageFiles').PendingFile[];
  pendingHandoff?: { cwds?: string[]; leadReview?: boolean };
}): NewAutomationDraft {
  const base = freshDraft();
  return {
    ...base,
    form: {
      ...base.form,
      ...(init?.text ? { text: init.text } : {}),
      ...(init?.files?.length ? { files: init.files } : {}),
    },
    ...(init?.pendingHandoff ? { pendingHandoff: init.pendingHandoff } : {}),
  };
}

interface Props {
  appStatus: DraftAppStatus;
  draft: NewAutomationDraft | null;
  onDraft: (draft: NewAutomationDraft) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  error: string;
  setError: (message: string) => void;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  onCreated: (c: Conversation) => void;
}

const freshDraft = (): NewAutomationDraft => ({ form: newAutomationForm(draftFrom(undefined, Date.now())), withHook: false });

/**
 * A new schedule (New automation in the sidebar), in three steps: what the team is sent, when, and the
 * summary to confirm, with the conversation's settings under its More settings. Once created, the lead
 * agent designs the team for the message; nothing runs until the schedule sends it. A draft left for
 * another page is kept, and offered again here.
 */
export function NewSchedule({
  appStatus,
  providers,
  catalog,
  onCreated,
  draft: savedDraft,
  onDraft,
  busy,
  setBusy,
  error,
  setError,
}: Props) {
  const { t, lang } = useI18n();
  const { maxTeamAgents } = useLimits();
  const [lead, setLead] = useState<LeadAgentSettings | null>(null);
  const [defaults, setDefaults] = useState<Team | null>(null);
  const [defaultTechDepth, setDefaultTechDepth] = useState<TechDepth>('plain');
  const [initial] = useState<NewAutomationDraft>(freshDraft);
  const current = savedDraft ?? initial;
  const { form: draft, withHook } = current;
  const step = flowStep(current.step);
  /** The draft now: what the lead agent writes (or its Undo) lands on it, not on the draft as it was when it was asked. */
  const latest = useRef(current);
  latest.current = current;
  const update = (patch: Partial<NewAutomationDraft>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    onDraft(next);
  };
  const team = current.team ?? defaults;
  const appChoices = useDraftApps(appStatus, current.apps ?? [], (apps) => onDraft({ ...current, apps }), team?.settings.permission);
  const [loadError, setLoadError] = useState('');
  /** The lead agent drafts the form, or the team checks: the automation cannot be created meanwhile. */
  const [drafting, setDrafting] = useState(false);
  const [checksDrafting, setChecksDrafting] = useState(false);
  /** "Fill it in for me" is open. */
  const [assist, setAssist] = useState(false);

  useEffect(() => {
    let live = true;
    api
      .getSettings()
      .then((settings) => {
        if (!live) return;
        setLead(settings.lead);
        setDefaultTechDepth(settings.techDepth ?? 'plain');
        // The default working directory from Settings; answering right away unless the last chat waited to be confirmed.
        setDefaults(
          autoTeam(
            cwdsOf({ cwd: settings.defaultCwd, extraCwds: settings.defaultExtraCwds }),
            lastAutoConfirm(),
            settings.checksDefault,
            settings.defaultEditRefused,
          ),
        );
      })
      .catch((e) => {
        if (live) setLoadError(String(e.message ?? e));
      });
    return () => {
      live = false;
    };
  }, [lang]);

  // Left for another page than Settings (whose link back resumes it): next time, the page offers the draft first.
  const created = useRef(false);
  useEffect(
    () => () => {
      const next = routeFromHash(window.location.hash).page;
      if (created.current || next === 'schedule' || next === 'settings') return;
      if (automationStarted(latest.current)) onDraft({ ...latest.current, away: true });
    },
    [],
  );

  useEffect(() => {
    if (!current.pendingHandoff || !defaults) return;
    const handoff = current.pendingHandoff;
    const baseTeam = current.team ?? defaults;
    const nextSettings = {
      ...baseTeam.settings,
      ...(handoff.cwds?.length ? cwdSettings(handoff.cwds) : {}),
      ...(handoff.leadReview ? { leadReview: true } : {}),
    };
    update({
      team: { ...baseTeam, settings: nextSettings },
      pendingHandoff: undefined,
    });
  }, [current.pendingHandoff, defaults]);

  if (!team || !lead) return <div className="page-center muted">{loadError || <Loading page />}</div>;

  const intro = (
    <>
      {t.newSchedule.intro(leadLabel(lead), Boolean(team.settings.autoConfirm))} <a href={settingsHref('lead')}>{t.newChat.changeLead}</a>
    </>
  );
  const f = t.schedule.flow;
  const titles = [f.whatTitle, f.whenTitle, f.confirmTitle];

  // Back on the page with a draft left unfinished: continue it, or start over.
  if (current.away && automationStarted(current)) {
    return (
      <CreationPage
        title={t.newSchedule.title}
        intro={intro}
        busy={false}
        automation
        kitsPrompt={false}
        onSubmit={() => update({ away: false })}
        submitLabel={t.flow.resume}
        disabled={false}
        actions={
          <button
            type="button"
            className="ghost"
            onClick={() => {
              if (!confirm(t.flow.confirmDiscard)) return;
              setError('');
              onDraft(freshDraft());
            }}
          >
            {t.flow.startOver}
          </button>
        }
      >
        <FlowDraftNotice what={draft.text.trim().split('\n')[0] || undefined} stoppedAt={t.flow.stoppedAt(step + 1, titles[step]!)} />
      </CreationPage>
    );
  }

  const edit = (patch: Partial<ScheduleDraft>) => {
    update({ form: { ...latest.current.form, ...patch } });
    setError('');
  };
  const goTo = (next: FlowStep) => {
    setError('');
    update({ step: next });
  };
  const task = { ...draft, text: taskWithApps(draft.text, current.apps ?? [], t) };
  const now = Date.now();
  const stepProblems = scheduleStepProblems(task, step, now, t);
  const problems = [...scheduleStepProblems(task, LAST_STEP, now, t), ...teamProblems(team, t, { maxAgents: maxTeamAgents })];
  // What the team editor warns about: the runs this schedule starts may have nobody watching.
  const { skills: _skills, ...settled } = toUpdate(task);
  const schedule: ConversationSchedule = { ...settled, lang, updatedAt: 0 };
  const holding = appChoices.checkingSelection || drafting || checksDrafting;

  const create = async () => {
    setBusy(true);
    setError('');
    try {
      // The drawer that shows a webhook's token, loaded before the token is made: in a page open across an
      // update it cannot be, and the page reloads for it (`loadPart`), which would lose a token made first.
      if (withHook) await loadPart(() => import('./ScheduleDrawer'));
      const attachments = await readUploads(draft.files, t.composer.readFailed);
      const { newHook, ...conv } = await orCreateCwd(
        async (createCwd) => {
          await appChoices.verify();
          // No title: the message's first line names it.
          return api.createSchedule({
            settings: team.settings,
            createCwd,
            schedule: { ...toUpdate(task), ...(attachments.length ? { attachments } : {}) },
            ...(withHook ? { hook: true } : {}),
          });
        },
        (missing) => confirm(t.newChat.confirmCreateCwd(missing)),
      );
      rememberAutoConfirm(team.settings.autoConfirm);
      if (newHook) handOverHook(conv.id, newHook);
      created.current = true;
      onCreated(conv);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const last = step === LAST_STEP;
  const budgetDraft = draft.budget ?? budgetToDraft(undefined);
  const parsedBudget = parseBudgetDraft(budgetDraft);
  const budgetSummary = formatBudgetSummary(parsedBudget.value, t.budget.title);
  return (
    <CreationPage
      title={t.newSchedule.title}
      intro={intro}
      busy={busy}
      error={error}
      // Once something is typed, what keeps this step from going on is said.
      problem={savedDraft ? (last ? problems[0] : stepProblems[0]) : undefined}
      automation
      onSubmit={last ? create : () => goTo((step + 1) as FlowStep)}
      submitLabel={last ? (busy ? t.newSchedule.creating : t.newSchedule.create) : t.flow.next}
      disabled={(last ? problems.length > 0 : stepProblems.length > 0) || holding}
      back={step > 0 ? <FlowBack disabled={busy} onClick={() => goTo((step - 1) as FlowStep)} /> : undefined}
    >
      <ScheduleForm
        draft={draft}
        disabled={busy}
        onEdit={edit}
        onDrafting={setDrafting}
        settings={team.settings}
        step={step}
        onStep={goTo}
        assist={assist}
        onAssist={setAssist}
        // A new chat's skills, each for a CLI: one's member is the chat's team; several, the lead member's to give.
        skillMenu={newChatSkills(team.settings, [], () => undefined, true, lead ? `${lead.provider}:${lead.account ?? ''}` : '')}
        creation={{
          apps: appChoices.selection,
          withHook,
          onHook: (checked) => update({ withHook: checked }),
        }}
        moreNote={[
          t.permissions[permissionLevel(team.settings)].label,
          ...cwdsOf(team.settings),
          team.settings.autoConfirm ? t.newSchedule.useTeam : t.newChat.waitForMe,
          team.settings.leadReview ? t.team.leadReviewLine.on : t.team.leadReviewLine.off,
          ...(budgetSummary ? [budgetSummary] : []),
        ].join(' · ')}
      >
        <CreationOptions
          team={team}
          onTeam={(next) => update({ team: next })}
          providers={providers}
          catalog={catalog}
          schedule={schedule}
          onDrafting={setChecksDrafting}
          checksApart
        />
        {/* How the team starts and its review, then soft budget, then team checks. */}
        <CreationTeamOptions
          team={team}
          onTeam={(next) => update({ team: next })}
          automaticLabel={t.newSchedule.useTeam}
          defaultTechDepth={defaultTechDepth}
        />
        <BudgetFields value={budgetDraft} onChange={(budget) => edit({ budget })} disabled={busy} error={parsedBudget.error} />
        <CreationChecks
          team={team}
          onTeam={(next) => update({ team: next })}
          providers={providers}
          catalog={catalog}
          schedule={schedule}
          onDrafting={setChecksDrafting}
        />
      </ScheduleForm>
    </CreationPage>
  );
}

import { lastAutoConfirm, rememberAutoConfirm } from '../autoConfirm';
import { useEffect, useRef, useState } from 'react';
import {
  COACHING_PLAYBOOK_IDS,
  cwdSettings,
  cwdsOf,
  permissionLevel,
  projectRootsOf,
  type CoachingPlaybookId,
  type CoachingSnapshot,
  type Conversation,
  type ConversationGroup,
  type LeadAgentSettings,
  type ProviderModels,
  type ProviderStatus,
  type TaskThreadRole,
  type TechDepth,
} from '../../shared/types';
import { coachingNewChatPlaybooksVisible } from '../../shared/coaching';
import { resolveTechDepth } from '../../shared/communication';
import { api, orCreateCwd } from '../api';
import type { DraftApp } from '../../shared/apps';
import { taskWithApps } from '../draftApps';
import type { DraftAppStatus } from '../draftAppStatus';
import { useDraftApps } from '../useDraftApps';
import { autoTeam } from '../autoTeam';
import { useI18n } from '../i18n';
import { useLimits } from '../limits';
import { settingsHref } from '../route';
import { leadLabel } from '../util';
import { readUploads, type PendingFile } from './MessageFiles';
import { TaskInput } from './TaskInput';
import { CreationPage } from './CreationPage';
import { CreationChecks, CreationOptions, CreationTeamOptions } from './CreationOptions';
import { teamProblems, type Team } from './TeamEditor';
import { Loading } from './Loading';
import { DependsPicker } from './TaskDepends';
import { newChatSkills } from './SkillMenu';
import { skillRequests, type SkillPick } from '../skills';
import { BudgetFields } from './BudgetFields';
import { budgetToDraft, formatBudgetSummary, parseBudgetDraft, type BudgetDraft } from '../budget';

/** Kept by the signed-in application while the user visits settings or another chat. */
export interface NewChatDraft {
  apps?: DraftApp[];
  files: PendingFile[];
  question: string;
  team?: Team;
  /** Optional soft spending limit draft for the new conversation. */
  budget?: BudgetDraft;
  /** The project's folder the team was set for (New chat in a project), or none: it is used only there. */
  teamFor?: string;
  /** New task in a project: the project's tasks it depends on (used only in that project). */
  dependsOn?: { project: string; ids: string[] };
  /** Whether a new task with dependencies waits for them to finish before sending its first message. */
  waitForDepends?: boolean;
  /** Skills picked with `/` in the question (those still typed are sent with it). */
  skills?: SkillPick[];
  /** Optional coaching playbook pre-selected from the Home 4-stage milestone card. */
  pendingPlaybook?: CoachingPlaybookId;
  /** Optional working folder(s) and Lead review toggle carried over from a Lead coaching handoff. */
  pendingHandoff?: { cwds?: string[]; leadReview?: boolean };
}
export const emptyChatDraft: NewChatDraft = { question: '', files: [] };

interface Props {
  appStatus: DraftAppStatus;
  draft: NewChatDraft;
  onDraft: (draft: NewChatDraft) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  error: string;
  setError: (message: string) => void;
  providers: ProviderStatus[];
  catalog: ProviderModels[];
  onCreated: (c: Conversation) => void;
  /** Started from a project's board: the chat joins it before its first turn. */
  project?: ConversationGroup;
  /** That project's tasks, in its order: the new one may depend on them. */
  tasks?: readonly { id: string; title: string; taskRole?: TaskThreadRole }[];
  /** Latest coaching snapshot from App (used for live updates while NewChat stays mounted). */
  coachingSnapshot?: CoachingSnapshot | null;
  /** Reports freshly loaded coaching snapshot (or null on error) back to App to keep Home/spotlight in sync and invalidate stale fetches. */
  onCoachingLoaded?: (snapshot: CoachingSnapshot | null) => void;
}

export function NewChat({
  appStatus,
  providers,
  catalog,
  draft,
  onDraft,
  busy,
  setBusy,
  error,
  setError,
  onCreated,
  project,
  tasks = [],
  coachingSnapshot,
  onCoachingLoaded,
}: Props) {
  const { t, lang } = useI18n();
  const { maxTeamAgents } = useLimits();
  const [lead, setLead] = useState<LeadAgentSettings | null>(null);
  const [globalTechDepth, setGlobalTechDepth] = useState<TechDepth>('plain');
  const [coachingMode, setCoachingMode] = useState(true);
  const [coaching, setCoaching] = useState<CoachingSnapshot | null>(null);
  const [defaults, setDefaults] = useState<Team | null>(null);
  const [loadError, setLoadError] = useState('');
  /** The lead agent writes the team checks: the chat cannot be started meanwhile. */
  const [drafting, setDrafting] = useState(false);
  /** The draft now: what the lead agent writes lands on it, not on the draft as it was when it was asked. */
  const latest = useRef(draft);
  latest.current = draft;
  const onCoachingLoadedRef = useRef(onCoachingLoaded);
  onCoachingLoadedRef.current = onCoachingLoaded;
  const lastPropCoaching = useRef(coachingSnapshot);
  useEffect(() => {
    if (coachingSnapshot === lastPropCoaching.current) return;
    lastPropCoaching.current = coachingSnapshot;
    if (coachingSnapshot) {
      setCoaching(coachingSnapshot);
      setCoachingMode(coachingSnapshot.enabled);
    }
  }, [coachingSnapshot]);
  const update = (patch: Partial<NewChatDraft>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    onDraft(next);
  };

  // In a project with a folder: its folder, with the project's default permission (Approve for me by default; edit
  // mode is allowed there: it was checked when the folder was set), its team in its own worktree of it. A team set
  // on another page (New chat's own, another project's) is not used here, nor one set here on those.
  const projectRoots = projectRootsOf(project?.task);
  const root = projectRoots[0];
  const projectRootsKey = projectRoots.join('\0');
  const projectId = project?.id;
  const projectPermission = project?.task?.permission;
  const projectLeadReview = Boolean(project?.task?.leadReview);
  const teamKey = projectId ? `${projectId}:${projectRootsKey}:${projectPermission ?? ''}:${projectLeadReview ? '1' : '0'}` : undefined;
  const team = draft.team && draft.teamFor === teamKey ? draft.team : defaults;
  const appChoices = useDraftApps(appStatus, draft.apps ?? [], (apps) => onDraft({ ...draft, apps }), team?.settings.permission);

  useEffect(() => {
    let current = true;
    Promise.all([api.getSettings(), api.coaching().catch(() => null)])
      .then(([settings, snap]) => {
        if (!current) return;
        setLead(settings.lead);
        setGlobalTechDepth(settings.techDepth);
        setCoachingMode(settings.coachingMode);
        setCoaching(snap);
        if (snap) lastPropCoaching.current = snap;
        onCoachingLoadedRef.current?.(snap);
        // The default working directory from Settings; answering right away unless the last chat waited to be confirmed.
        const editRefused = root ? false : settings.defaultEditRefused;
        setDefaults(
          autoTeam(
            projectRoots.length ? projectRoots : cwdsOf({ cwd: settings.defaultCwd, extraCwds: settings.defaultExtraCwds }),
            lastAutoConfirm(),
            settings.checksDefault,
            editRefused,
            projectId && !editRefused ? (projectPermission ?? (root ? 'auto' : undefined)) : undefined,
            projectId ? projectLeadReview : false,
          ),
        );
      })
      .catch((e) => {
        if (current) setLoadError(String(e.message ?? e));
      });
    return () => {
      current = false;
    };
  }, [lang, projectRootsKey, projectId, projectPermission, projectLeadReview]);

  useEffect(() => {
    if (!draft.pendingPlaybook || !defaults) return;
    const pbId = draft.pendingPlaybook;
    const pb = t.coaching.playbooks.items[pbId];
    const baseTeam = draft.team && draft.teamFor === teamKey ? draft.team : defaults;
    const nextTeam = pbId === 'brief-review' ? { ...baseTeam, settings: { ...baseTeam.settings, leadReview: true } } : baseTeam;
    update({
      question: pb.text,
      team: nextTeam,
      teamFor: teamKey,
      pendingPlaybook: undefined,
    });
    requestAnimationFrame(() => document.getElementById('first-question')?.focus());
  }, [draft.pendingPlaybook, defaults, teamKey, t]);

  useEffect(() => {
    if (!draft.pendingHandoff || !defaults) return;
    const handoff = draft.pendingHandoff;
    const baseTeam = draft.team && draft.teamFor === teamKey ? draft.team : defaults;
    const nextSettings = {
      ...baseTeam.settings,
      ...(handoff.cwds?.length ? cwdSettings(handoff.cwds) : {}),
      ...(handoff.leadReview ? { leadReview: true } : {}),
    };
    update({
      team: { ...baseTeam, settings: nextSettings },
      teamFor: teamKey,
      pendingHandoff: undefined,
    });
    requestAnimationFrame(() => document.getElementById('first-question')?.focus());
  }, [draft.pendingHandoff, defaults, teamKey]);

  if (!team || !lead) return <div className="page-center muted">{loadError || <Loading page />}</div>;

  const applyPlaybook = (pbId: CoachingPlaybookId) => {
    const pb = t.coaching.playbooks.items[pbId];
    const nextTeam = pbId === 'brief-review' ? { ...team, settings: { ...team.settings, leadReview: true } } : team;
    update({ question: pb.text, team: nextTeam, teamFor: teamKey });
    requestAnimationFrame(() => document.getElementById('first-question')?.focus());
  };

  const budgetDraft = draft.budget ?? budgetToDraft(undefined);
  const parsedBudget = parseBudgetDraft(budgetDraft);
  const budgetProblem =
    parsedBudget.error === 'costUsd' ? t.budget.invalidCost : parsedBudget.error === 'tokens' ? t.budget.invalidTokens : undefined;
  const budgetSummary = formatBudgetSummary(parsedBudget.value, t.budget.title);
  const problems = [...teamProblems(team, t, { maxAgents: maxTeamAgents }), ...(budgetProblem ? [budgetProblem] : [])];
  const leadText = leadLabel(lead);

  const firstMessage = taskWithApps(draft.question, draft.apps ?? [], t);
  const selectableTasks = tasks.filter((task) => task.taskRole !== 'discovery');
  // Those of the project's execution tasks still in it: a task may have left while the page was open.
  const dependsOn =
    project && draft.dependsOn?.project === project.id
      ? draft.dependsOn.ids.filter((id) => selectableTasks.some((task) => task.id === id))
      : [];
  const plannedSkills = skillRequests(firstMessage, draft.skills ?? []);
  const canDeferOpening = dependsOn.length > 0 && draft.files.length === 0 && !plannedSkills?.length;
  const waitForDepends = canDeferOpening && draft.waitForDepends === true;
  const canStart = Boolean(firstMessage) && !busy && !appChoices.checkingSelection && problems.length === 0;
  const start = async () => {
    if (!canStart) return;
    setBusy(true);
    setError('');
    try {
      const attachments = await readUploads(draft.files, t.composer.readFailed);
      const conv = await orCreateCwd(
        async (createCwd) => {
          await appChoices.verify();
          // No title: the first question names it, then the lead member (Settings → Lead member).
          const skills = skillRequests(firstMessage, draft.skills ?? []);
          return api.createConversation({
            firstMessage,
            ...(attachments.length ? { attachments } : {}),
            agents: [],
            settings: team.settings,
            createCwd,
            ...(project ? { groupId: project.id } : {}),
            ...(dependsOn.length ? { dependsOn } : {}),
            ...(waitForDepends && !attachments.length && !skills?.length ? { waitForDepends: true } : {}),
            ...(skills ? { skills } : {}),
            ...(parsedBudget.value ? { budget: parsedBudget.value } : {}),
          });
        },
        (missing) => confirm(t.newChat.confirmCreateCwd(missing)),
      );
      rememberAutoConfirm(team.settings.autoConfirm);
      onCreated(conv);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <CreationPage
      // Started from a project (its board's New task, its ⋯): the heading names the project it joins.
      title={project ? t.newChat.titleInProject(project.name) : t.newChat.title}
      intro={
        <>
          {t.newChat.intro(leadText, Boolean(team.settings.autoConfirm))} <a href={settingsHref('lead')}>{t.newChat.changeLead}</a>
        </>
      }
      busy={busy}
      error={error}
      problem={problems[0]}
      onSubmit={start}
      submitLabel={busy ? t.newChat.creating : t.newChat.sendQuestion}
      disabled={!canStart || drafting}
    >
      {/* The box asks by itself (its placeholder); the label is for screen readers. */}
      <label className="first-question visually-hidden" htmlFor="first-question">
        {t.newChat.question}
      </label>
      <TaskInput
        id="first-question"
        placeholder={t.newChat.question}
        creation
        apps={appChoices.selection}
        text={draft.question}
        onText={(question) => update({ question })}
        files={draft.files}
        onFiles={(files) => onDraft({ ...draft, files })}
        disabled={busy}
        skills={newChatSkills(
          team.settings,
          draft.skills ?? [],
          (skills) => update({ skills }),
          true,
          lead ? `${lead.provider}:${lead.account ?? ''}` : '',
        )}
      />
      {/* Examples while the box is empty: one click puts the whole sentence in it, to change or send; none in a
          project, whose chat is about its work. */}
      {!draft.question && !project && (
        <>
          <div className="example-pills" role="group" aria-label={t.newChat.examplesLabel}>
            {t.newChat.examples.map((example) => (
              <button
                key={example.label}
                type="button"
                className="example-pill"
                onClick={() => {
                  onDraft({ ...draft, question: example.text });
                  requestAnimationFrame(() => document.getElementById('first-question')?.focus());
                }}
              >
                {example.label}
              </button>
            ))}
          </div>
          {coachingNewChatPlaybooksVisible({
            enabled: coachingMode && Boolean(coaching?.enabled),
            snapshotLoaded: coaching !== null,
            completedCount: coaching?.completedCount ?? 0,
            hasQuestion: Boolean(draft.question),
            inProject: Boolean(project),
          }) && (
            <div className="coaching-playbooks" role="region" aria-label={t.coaching.playbooks.title}>
              <div className="coaching-playbooks-head">
                <span className="coaching-playbooks-title small">{t.coaching.playbooks.title}</span>
                <span className="small muted">{t.coaching.playbooks.hint}</span>
              </div>
              <div className="coaching-playbook-list">
                {COACHING_PLAYBOOK_IDS.map((pbId) => {
                  const pb = t.coaching.playbooks.items[pbId];
                  return (
                    <button key={pbId} type="button" className="coaching-playbook-btn" onClick={() => applyPlaybook(pbId)}>
                      <span className="coaching-playbook-label">{pb.label}</span>
                      <span className="coaching-playbook-badge">{pb.badge}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {/* A new task of a project: what it depends on, at once on the project's map and told to both sides. */}
      {project && selectableTasks.length > 0 && (
        <>
          <DependsPicker
            tasks={selectableTasks}
            value={dependsOn}
            onChange={(ids) => update({ dependsOn: { project: project.id, ids } })}
            legend={t.taskGroup.depends.legend}
            disabled={busy}
          />
          {dependsOn.length > 0 && (
            <div className="task-wait-depends">
              <label className="task-plan-rename">
                <span className="task-plan-box">
                  <input
                    type="checkbox"
                    checked={waitForDepends}
                    disabled={busy || !canDeferOpening}
                    onChange={(e) => update({ waitForDepends: e.target.checked })}
                  />
                </span>
                <span>{t.taskGroup.waitForDepends}</span>
              </label>
              {!canDeferOpening && <p className="muted small">{t.taskGroup.waitForDependsDisabled}</p>}
            </div>
          )}
        </>
      )}
      {/* The defaults answer a first question as it is: the rest waits here, folded. */}
      <details className="chat-options more-settings">
        <summary>
          <strong>{t.newChat.options}</strong>
          <span className="muted small" title={cwdsOf(team.settings).join('\n')}>
            {[
              t.permissions[permissionLevel(team.settings)].label,
              ...cwdsOf(team.settings),
              team.settings.autoConfirm ? t.newChat.startImmediately : t.newChat.waitForMe,
              team.settings.leadReview ? t.team.leadReviewLine.on : t.team.leadReviewLine.off,
              ...(team.settings.techDepth ? [t.techDepth.options[team.settings.techDepth].label] : []),
              ...(budgetSummary ? [budgetSummary] : []),
            ].join(' · ')}
          </span>
        </summary>
        <CreationOptions
          team={team}
          onTeam={(next) => update({ team: next, teamFor: teamKey })}
          providers={providers}
          catalog={catalog}
          onDrafting={setDrafting}
          checksApart
          inProject={Boolean(project?.task?.root)}
        />
        {/* How the team starts and its review, then soft budget, then team checks. */}
        <CreationTeamOptions
          team={team}
          onTeam={(next) => onDraft({ ...draft, team: next, teamFor: teamKey })}
          automaticLabel={t.newChat.startImmediately}
          defaultTechDepth={resolveTechDepth(undefined, project?.task?.techDepth, globalTechDepth)}
        />
        <BudgetFields value={budgetDraft} onChange={(budget) => update({ budget })} disabled={busy} error={parsedBudget.error} />
        <CreationChecks
          team={team}
          onTeam={(next) => update({ team: next, teamFor: teamKey })}
          providers={providers}
          catalog={catalog}
          onDrafting={setDrafting}
        />
      </details>
    </CreationPage>
  );
}

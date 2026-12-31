import { useEffect, useId, useRef, useState } from 'react';
import {
  GROUP_LIMITS,
  TASK_LIMITS,
  levelSettings,
  type PermissionLevel,
  type ProjectStart,
  type TaskReview,
  type TechDepth,
} from '../../shared/types';
import { resolveTechDepth } from '../../shared/communication';
import { coachingSafetyCueVisible } from '../../shared/coaching';
import type { DraftApp } from '../../shared/apps';
import { api, orCreateCwd } from '../api';
import { autoTeam } from '../autoTeam';
import { lastAutoConfirm, rememberAutoConfirm } from '../autoConfirm';
import { taskWithApps } from '../draftApps';
import type { DraftAppStatus } from '../draftAppStatus';
import { useI18n } from '../i18n';
import { settingsHref } from '../route';
import { siteDocUrl } from '../siteDocs';
import { skillRequests, typedPicks, withoutPicks, type SkillPick } from '../skills';
import { forgetsMadeGroup, normalizeProjectStart, projectGroupStep, projectStartOptions } from '../taskGroups';
import { useDraftApps } from '../useDraftApps';
import { ExternalIcon } from './icons';
import { CreationPage } from './CreationPage';
import { readUploads, type PendingFile } from './MessageFiles';
import { newChatSkills } from './SkillMenu';
import { PermissionField, ProjectFolderField, ReviewField, StartField } from './TaskDialogs';
import { LeadReviewOption, TechDepthOption } from './TeamEditor';
import { TaskInput } from './TaskInput';
import { BudgetFields } from './BudgetFields';
import { budgetToDraft, formatBudgetSummary, parseBudgetDraft, type BudgetDraft } from '../budget';
import '../taskBoard.css';

/** New project's form, kept by the signed-in application while the user visits another page. */
export interface NewProjectDraft {
  name: string;
  goal: string;
  files: PendingFile[];
  apps?: DraftApp[];
  /** The folder the user chose (none, once cleared); until then, the server's suggestion for the name. */
  root?: string[];
  permission: PermissionLevel;
  /** Whether new tasks started in this project default to having the lead member review the team's replies. */
  leadReview: boolean;
  /** Optional technical explanation depth override for this project (`plain` | `balanced` | `technical`). */
  techDepth?: TechDepth;
  /** Optional soft spending limit draft for the project. */
  budget?: BudgetDraft;
  /** How it starts: clarify requirements with the lead member first, by default. */
  start: ProjectStart;
  /** How its tasks go on once one finishes: automatically advancing (and auto-applying eligible task adjustments), by default. */
  review: TaskReview;
  /** Skills picked with `/` in the goal: it then starts with one task sending the goal with them, not a plan. */
  skills?: SkillPick[];
  /** Its group, once made, and the name it was given: a second try (the goal refused) does not make another. */
  made?: { id: string; name: string };
  /** Being made: kept with the draft, so that the page, left and opened again meanwhile, makes no second one. */
  creating?: boolean;
}
export const emptyProjectDraft: NewProjectDraft = {
  name: '',
  goal: '',
  files: [],
  permission: 'auto',
  leadReview: false,
  start: 'clarify',
  review: 'auto',
};

/**
 * New project (the ▾ beside New chat, here or on the home page), a page as New chat and New automation are (design
 * 10.1's creation pages): what a project is, its name, its goal, its folder, the file permission of its tasks, how it
 * starts and how its tasks go on once done. Its board (or, with skills picked, its first task) opens once it is made.
 */
export function NewProject({
  appStatus,
  draft,
  onDraft,
  onChanged,
  onCreated,
}: {
  appStatus: DraftAppStatus;
  draft: NewProjectDraft;
  /** Given a change, it lands on the draft as it is then (an answer coming back after the page was left included). */
  onDraft: (change: (draft: NewProjectDraft) => NewProjectDraft) => void;
  /** The sidebar's groups changed (the project made, or its group made before its goal was refused). */
  onChanged: () => void;
  /** Made: its page opens (`project`; with skills, its first chat), or, when the user left meanwhile, Settings offers it. */
  onCreated: (id: string, project: boolean) => void;
}) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const goalId = useId();
  /** The draft now: what an answer from the server changes lands on it, not on the draft as it was when it was asked. */
  const latest = useRef(draft);
  latest.current = draft;
  const update = (patch: Partial<NewProjectDraft>) => {
    latest.current = { ...latest.current, ...patch };
    onDraft((current) => ({ ...current, ...patch }));
  };
  const busy = Boolean(draft.creating);
  const setBusy = (creating: boolean) => update({ creating });
  const [error, setError] = useState('');
  const [globalTechDepth, setGlobalTechDepth] = useState<TechDepth>('plain');
  const [coachingMode, setCoachingMode] = useState(true);
  useEffect(() => {
    let live = true;
    api.getSettings().then(
      (s) => {
        if (!live) return;
        if (s.techDepth) setGlobalTechDepth(s.techDepth);
        setCoachingMode(s.coachingMode);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  const edit = (patch: Partial<NewProjectDraft>) => {
    update(patch);
    setError('');
  };
  const effectivePermission = levelSettings(draft.permission, {}).permission;
  const appChoices = useDraftApps(appStatus, draft.apps ?? [], (apps) => edit({ apps }), effectivePermission);
  const fullGoal = taskWithApps(draft.goal, draft.apps ?? [], t);
  const overLimit = fullGoal.length > TASK_LIMITS.goalChars;
  const picks = draft.skills ?? [];
  const typed = typedPicks(draft.goal, picks);
  const skilled = typed.length > 0;
  const keptGoal = skilled ? withoutPicks(fullGoal, typed).trim() : fullGoal;
  /** The server's suggestion for the name as typed (`GET /api/project-folder`), a moment after it stops changing. */
  const [suggestion, setSuggestion] = useState('');
  const named = draft.name.trim();
  const chosen = draft.root !== undefined;
  useEffect(() => {
    if (chosen || !named) return;
    let live = true;
    const wait = setTimeout(() => {
      api.projectFolder(named).then(
        (r) => live && setSuggestion(r.path),
        () => undefined,
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [named, chosen]);
  const folders = chosen ? draft.root! : suggestion ? [suggestion] : [];
  const folder = folders[0];
  const extraFolders = folders.slice(1);
  const budgetDraft = draft.budget ?? budgetToDraft(undefined);
  const parsedBudget = parseBudgetDraft(budgetDraft);
  const budgetProblem =
    parsedBudget.error === 'costUsd' ? t.budget.invalidCost : parsedBudget.error === 'tokens' ? t.budget.invalidTokens : undefined;
  const budgetSummary = formatBudgetSummary(parsedBudget.value, t.budget.title);
  const ready = Boolean(keptGoal && !overLimit && !parsedBudget.error && !appChoices.checkingSelection && named && folder);

  const made = (id: string, project: boolean) => {
    onDraft(() => emptyProjectDraft);
    onCreated(id, project);
  };
  const make = async () => {
    if (busy || !ready || !folder) return;
    setBusy(true);
    setError('');
    let id = latest.current.made?.id;
    try {
      const attachments = await readUploads(draft.files, t.composer.readFailed);
      const project = await orCreateCwd(
        async (create) => {
          await appChoices.verify();
          const step = projectGroupStep(latest.current.made, named);
          if (step === 'create' || !id) {
            id = (await api.createGroup(named)).id;
            update({ made: { id, name: named } });
          } else if (step === 'rename') {
            // Renamed before trying again: its group takes the new name.
            await api.renameGroup(id, named);
            update({ made: { id, name: named } });
          }
          return api.setTaskGroup(id, true, keptGoal, folder, create || !chosen, attachments, draft.permission, {
            ...(extraFolders.length ? { extraRoots: extraFolders } : {}),
            leadReview: draft.leadReview,
            ...(draft.techDepth ? { techDepth: draft.techDepth } : {}),
            review: draft.review,
            start: skilled ? 'manual' : draft.start,
            ...(parsedBudget.value ? { budget: parsedBudget.value } : {}),
          });
        },
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
      id = project.id;
    } catch (e) {
      setError(k.makeFailed((e as Error).message));
      // Its group deleted meanwhile: the next try makes another (never for the folder the user chose not to create).
      if (forgetsMadeGroup(e)) update({ made: undefined });
      setBusy(false);
      onChanged();
      return;
    }
    if (skilled) {
      // Its first task, in its folder(s) as New task starts one there, the goal sent with the skills picked.
      try {
        const settings = await api.getSettings();
        const team = autoTeam(folders, lastAutoConfirm(), settings.checksDefault, false, draft.permission, draft.leadReview);
        const skills = skillRequests(fullGoal, picks);
        const chat = await api.createConversation({
          firstMessage: fullGoal,
          agents: [],
          settings: team.settings,
          groupId: id,
          ...(skills ? { skills } : {}),
        });
        rememberAutoConfirm(team.settings.autoConfirm);
        made(chat.id, false);
      } catch (e) {
        setError(k.startFailed((e as Error).message));
        setBusy(false);
        onChanged();
      }
      return;
    }
    const start = normalizeProjectStart(draft.start, false);
    if (start === 'clarify') {
      try {
        const res = await api.startProjectClarification(id);
        made(res.conversationId, false);
      } catch (e) {
        setError(k.startFailed((e as Error).message));
        setBusy(false);
        onChanged();
      }
      return;
    }
    // The plan is made in the background; its board shows it (and a failure to start it, with Plan again).
    if (start !== 'manual') await api.planProject(id, start).catch(() => undefined);
    made(id, true);
  };

  return (
    <CreationPage
      title={t.sidebar.newProject}
      intro={
        <>
          {k.makeIntro} <a href={settingsHref('lead')}>{t.newChat.changeLead}</a>
        </>
      }
      busy={busy}
      error={error}
      problem={budgetProblem}
      onSubmit={() => void make()}
      submitLabel={k.create}
      disabled={!ready}
    >
      <div className="new-project-fields">
        <label className="task-dialog-field">
          <span className="task-dialog-label">{k.nameLabel}</span>
          <input autoFocus required value={draft.name} maxLength={GROUP_LIMITS.maxName} onChange={(e) => edit({ name: e.target.value })} />
        </label>
        <div className="task-dialog-field">
          <div className="task-dialog-label-row">
            <label className="task-dialog-label" htmlFor={goalId}>
              {k.goalLabel}
            </label>
            <a className="small task-goal-guide-link" href={siteDocUrl(lang, 'projectGoal')} target="_blank" rel="noreferrer">
              <span className="task-link-text">{k.goalExamplesLink}</span>
              <span className="task-link-icon" aria-hidden="true">
                <ExternalIcon size={13} />
              </span>
            </a>
          </div>
          <span className="muted small" id={goalId + '-help'}>
            {k.goalHelp}
          </span>
          <TaskInput
            id={goalId}
            aria-describedby={overLimit ? goalId + '-limit' : goalId + '-help'}
            aria-invalid={overLimit || undefined}
            creation
            disabled={busy}
            text={draft.goal}
            rows={3}
            maxLength={TASK_LIMITS.goalChars}
            placeholder={k.goalPlaceholder}
            onText={(goal) => edit({ goal })}
            files={draft.files}
            onFiles={(files) => edit({ files })}
            apps={appChoices.selection}
            skills={newChatSkills({ cwd: folder || undefined, extraCwds: extraFolders, permission: effectivePermission }, picks, (skills) =>
              update({ skills }),
            )}
          />
          {overLimit && (
            <p className="group-error" role="alert" id={goalId + '-limit'}>
              {k.goalTooLong(TASK_LIMITS.goalChars)}
            </p>
          )}
        </div>
        <ProjectFolderField id="project-root" value={folders} onChange={(root) => edit({ root })} />
        {coachingSafetyCueVisible({
          coachingMode,
          techDepth: resolveTechDepth(undefined, draft.techDepth, globalTechDepth),
          isSharePage: false,
        }) && <p className="coaching-safety-cue small muted">{t.coaching.safetyCue}</p>}
        <details className="chat-options more-settings">
          <summary>
            <strong>{t.newChat.options}</strong>
            <span className="muted small">
              {[
                t.permissions[draft.permission].label,
                draft.leadReview ? t.team.leadReviewLine.on : t.team.leadReviewLine.off,
                ...(draft.techDepth ? [t.techDepth.options[draft.techDepth].label] : []),
                ...(budgetSummary ? [budgetSummary] : []),
                ...(skilled ? [] : [k.start[draft.start].label]),
                k.review[draft.review].label,
              ].join(' · ')}
            </span>
          </summary>
          <div className="new-project-more-fields">
            <PermissionField value={draft.permission} disabled={busy} onChange={(permission) => edit({ permission })} />
            <LeadReviewOption enabled={draft.leadReview} disabled={busy} onChange={(leadReview) => edit({ leadReview })} />
            <TechDepthOption
              value={draft.techDepth}
              inherited={globalTechDepth}
              disabled={busy}
              help={t.techDepth.projectHelp}
              onChange={(techDepth) => edit({ techDepth })}
            />
            <BudgetFields value={budgetDraft} disabled={busy} error={parsedBudget.error} onChange={(budget) => edit({ budget })} />
            {skilled ? (
              <p className="muted small task-start-skills" role="note">
                {k.start.skills}
              </p>
            ) : (
              <StartField value={draft.start} options={projectStartOptions(false)} existing={false} onChange={(start) => edit({ start })} />
            )}
            <ReviewField value={draft.review} disabled={busy} onChange={(review) => edit({ review })} />
          </div>
        </details>
      </div>
    </CreationPage>
  );
}

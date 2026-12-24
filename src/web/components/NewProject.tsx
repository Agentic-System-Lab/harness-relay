import { useEffect, useId, useRef, useState } from 'react';
import {
  GROUP_LIMITS,
  TASK_LIMITS,
  levelSettings,
  type PermissionLevel,
  type PrivacyView,
  type ProjectStart,
  type TaskReview,
} from '../../shared/types';
import type { DraftApp } from '../../shared/apps';
import { api, orCreateCwd } from '../api';
import { autoTeam } from '../autoTeam';
import { lastAutoConfirm, rememberAutoConfirm } from '../autoConfirm';
import { taskWithApps } from '../draftApps';
import type { DraftAppStatus } from '../draftAppStatus';
import { useI18n } from '../i18n';
import { hasSealedWebExtensions } from '../extensions';
import { readinessProblems } from '../privacy';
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
import { LeadReviewOption } from './TeamEditor';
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
  /** Optional soft spending limit draft for the project. */
  budget?: BudgetDraft;
  /** How it starts: clarify requirements with the lead member first, by default. */
  start: ProjectStart;
  /** How its tasks go on once one finishes: the user reviews each one first, by default. */
  review: TaskReview;
  /** Made private (`M1`, docs/architecture.md, "Private projects"): local models only, no lead planning. */
  privateProject?: boolean;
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
  review: 'manual',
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
  const edit = (patch: Partial<NewProjectDraft>) => {
    update(patch);
    setError('');
  };
  const effectivePermission = levelSettings(draft.permission, {}).permission;
  const appChoices = useDraftApps(appStatus, draft.apps ?? [], (apps) => edit({ apps }), effectivePermission);
  const fullGoal = taskWithApps(draft.goal, draft.apps ?? [], t);
  const overLimit = fullGoal.length > TASK_LIMITS.goalChars;
  const hasCommercialSealed = hasSealedWebExtensions();
  const [privacy, setPrivacy] = useState<PrivacyView | null>(null);
  useEffect(() => {
    if (!hasCommercialSealed) return;
    let live = true;
    api.privacy().then(
      (view) => live && setPrivacy(view),
      () => live && setPrivacy(null),
    );
    return () => {
      live = false;
    };
  }, [hasCommercialSealed]);
  const privateWorkspaceEnabled = Boolean(hasCommercialSealed && privacy?.enabled);
  const privateProject = privateWorkspaceEnabled && Boolean(draft.privateProject);
  const notReady = privateProject ? readinessProblems(privacy?.readiness) : [];
  const picks = draft.skills ?? [];
  const typed = typedPicks(draft.goal, picks);
  const skilled = !privateProject && typed.length > 0;
  const keptGoal = skilled ? withoutPicks(fullGoal, typed).trim() : fullGoal;
  /**
   * The server's suggestion for the name as typed (`GET /api/project-folder`), a moment after it stops changing;
   * a private project's apart from every folder chats work in, the default ones included, or none where there is no such place.
   */
  const [suggestion, setSuggestion] = useState('');
  const named = draft.name.trim();
  const chosen = draft.root !== undefined;
  useEffect(() => {
    if (chosen || !named) return;
    let live = true;
    const wait = setTimeout(() => {
      api.projectFolder(named, privateProject).then(
        (r) => live && setSuggestion(r.path),
        () => undefined,
      );
    }, 250);
    return () => {
      live = false;
      clearTimeout(wait);
    };
  }, [named, chosen, privateProject]);
  const folder = chosen ? draft.root![0] : suggestion;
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
          return api.setTaskGroup(
            id,
            true,
            keptGoal,
            folder,
            create || !chosen,
            attachments,
            privateProject ? undefined : draft.permission,
            {
              ...(privateProject ? {} : { leadReview: draft.leadReview }),
              review: draft.review,
              start: skilled || privateProject ? 'manual' : draft.start,
              ...(parsedBudget.value ? { budget: parsedBudget.value } : {}),
              ...(privateProject ? { privacy: 'M1' } : {}),
            },
          );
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
      // Its first task, in its folder as New task starts one there, the goal sent with the skills picked.
      try {
        const settings = await api.getSettings();
        const team = autoTeam([folder], lastAutoConfirm(), settings.checksDefault, false, draft.permission, draft.leadReview);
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
    if (start !== 'manual' && !privateProject) await api.planProject(id, start).catch(() => undefined);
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
            apps={privateProject ? undefined : appChoices.selection}
            skills={
              privateProject
                ? undefined
                : newChatSkills({ cwd: folder || undefined, extraCwds: [], permission: effectivePermission }, picks, (skills) =>
                    update({ skills }),
                  )
            }
          />
          {overLimit && (
            <p className="group-error" role="alert" id={goalId + '-limit'}>
              {k.goalTooLong(TASK_LIMITS.goalChars)}
            </p>
          )}
        </div>
        <ProjectFolderField id="project-root" value={folder ? [folder] : []} onChange={(root) => edit({ root })} />
        {privateWorkspaceEnabled && (
          <div className="task-start-choice task-private-choice">
            <label>
              <input
                type="checkbox"
                checked={privateProject}
                disabled={busy}
                onChange={(e) => edit({ privateProject: e.target.checked })}
              />
              <span>
                <span className="task-start-label">{k.privacy.option}</span>
                <span className="muted small">{k.privacy.optionHint}</span>
                {privateProject && !folder && <span className="muted small">{k.privacy.needsFolder}</span>}
              </span>
            </label>
            {privateProject && notReady.length > 0 && (
              <div className="warn-line" role="note">
                <span>{k.privacy.notReady}</span>
                <ul>
                  {notReady.map((p) => (
                    <li key={p}>{k.privacy.problems[p]}</li>
                  ))}
                </ul>
              </div>
            )}
            {privateProject && privacy && !privacy.endpoints.length && (
              <p className="warn-line" role="note">
                {k.privacy.noLocalModel} <a href={settingsHref('backends')}>{k.privacy.modelConnections}</a>
              </p>
            )}
          </div>
        )}
        <details className="chat-options more-settings">
          <summary>
            <strong>{t.newChat.options}</strong>
            <span className="muted small">
              {[
                ...(!privateProject
                  ? [t.permissions[draft.permission].label, draft.leadReview ? t.team.leadReviewLine.on : t.team.leadReviewLine.off]
                  : []),
                ...(budgetSummary ? [budgetSummary] : []),
                ...(skilled || privateProject ? [] : [k.start[draft.start].label]),
                k.review[draft.review].label,
              ].join(' · ')}
            </span>
          </summary>
          <div className="new-project-more-fields">
            {!privateProject && (
              <>
                <PermissionField value={draft.permission} disabled={busy} onChange={(permission) => edit({ permission })} />
                <LeadReviewOption enabled={draft.leadReview} disabled={busy} onChange={(leadReview) => edit({ leadReview })} />
              </>
            )}
            <BudgetFields value={budgetDraft} disabled={busy} error={parsedBudget.error} onChange={(budget) => edit({ budget })} />
            {!privateProject &&
              (skilled ? (
                <p className="muted small task-start-skills" role="note">
                  {k.start.skills}
                </p>
              ) : (
                <StartField
                  value={draft.start}
                  options={projectStartOptions(false)}
                  existing={false}
                  onChange={(start) => edit({ start })}
                />
              ))}
            <ReviewField value={draft.review} disabled={busy} onChange={(review) => edit({ review })} />
          </div>
        </details>
      </div>
    </CreationPage>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import { GROUP_LIMITS, TASK_LIMITS, levelSettings, type PermissionLevel, type ProjectStart, type TaskReview } from '../../shared/types';
import type { DraftApp } from '../../shared/apps';
import { api, orCreateCwd } from '../api';
import { navigate } from '../App';
import { autoTeam } from '../autoTeam';
import { lastAutoConfirm, rememberAutoConfirm } from '../autoConfirm';
import { taskWithApps } from '../draftApps';
import type { DraftAppStatus } from '../draftAppStatus';
import { useI18n } from '../i18n';
import { siteDocUrl } from '../siteDocs';
import { skillRequests, typedPicks, withoutPicks, type SkillPick } from '../skills';
import { normalizeProjectStart, projectStartOptions } from '../taskGroups';
import { useDraftApps } from '../useDraftApps';
import { CreationPage } from './CreationPage';
import { readUploads, type PendingFile } from './MessageFiles';
import { newChatSkills } from './SkillMenu';
import { PermissionField, ProjectFolderField, ReviewField, StartField } from './TaskDialogs';
import { TaskInput } from './TaskInput';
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
  /** How it starts: the lead member plans its chats for review first, by default. */
  start: ProjectStart;
  /** How its tasks go on once one finishes: the user reviews each one first, by default. */
  review: TaskReview;
  /** Skills picked with `/` in the goal: it then starts with one task sending the goal with them, not a plan. */
  skills?: SkillPick[];
  /** Its group, once made: a second try (the goal refused) does not make another. */
  made?: string;
}
export const emptyProjectDraft: NewProjectDraft = { name: '', goal: '', files: [], permission: 'auto', start: 'review', review: 'manual' };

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
}: {
  appStatus: DraftAppStatus;
  draft: NewProjectDraft;
  onDraft: (draft: NewProjectDraft) => void;
  /** The sidebar's groups changed (the project made, or its group made before its goal was refused). */
  onChanged: () => void;
}) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const goalId = useId();
  /** The draft now: what an answer from the server changes lands on it, not on the draft as it was when it was asked. */
  const latest = useRef(draft);
  latest.current = draft;
  const update = (patch: Partial<NewProjectDraft>) => {
    const next = { ...latest.current, ...patch };
    latest.current = next;
    onDraft(next);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
  const folder = chosen ? draft.root![0] : suggestion;
  const ready = Boolean(keptGoal && !overLimit && !appChoices.checkingSelection && named && folder);

  const made = () => {
    onDraft(emptyProjectDraft);
    onChanged();
  };
  const make = async () => {
    if (busy || !ready || !folder) return;
    setBusy(true);
    setError('');
    let id = latest.current.made;
    try {
      const attachments = await readUploads(draft.files, t.composer.readFailed);
      const project = await orCreateCwd(
        async (create) => {
          await appChoices.verify();
          if (!id) {
            id = (await api.createGroup(named)).id;
            update({ made: id });
          }
          return api.setTaskGroup(id, true, keptGoal, folder, create || !chosen, attachments, draft.permission, {
            review: draft.review,
            start: skilled ? 'manual' : draft.start,
          });
        },
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
      id = project.id;
    } catch (e) {
      setError(k.makeFailed((e as Error).message));
      setBusy(false);
      if (latest.current.made) onChanged();
      return;
    }
    if (skilled) {
      // Its first task, in its folder as New task starts one there, the goal sent with the skills picked.
      try {
        const settings = await api.getSettings();
        const team = autoTeam([folder], lastAutoConfirm(), settings.checksDefault, false, draft.permission);
        const skills = skillRequests(fullGoal, picks);
        const chat = await api.createConversation({
          firstMessage: fullGoal,
          agents: [],
          settings: team.settings,
          groupId: id,
          ...(skills ? { skills } : {}),
        });
        rememberAutoConfirm(team.settings.autoConfirm);
        made();
        navigate({ page: 'chat', id: chat.id });
      } catch (e) {
        setError(k.startFailed((e as Error).message));
        setBusy(false);
        onChanged();
      }
      return;
    }
    const start = normalizeProjectStart(draft.start, false);
    // The plan is made in the background; its board shows it (and a failure to start it, with Plan again).
    if (start !== 'manual') await api.planProject(id, start).catch(() => undefined);
    made();
    navigate({ page: 'task', id });
  };

  return (
    <CreationPage
      title={t.sidebar.newProject}
      intro={k.makeIntro}
      busy={busy}
      error={error}
      onSubmit={() => void make()}
      submitLabel={k.create}
      disabled={!ready}
    >
      <div className="new-project-fields">
        <ul className="task-dialog-list new-project-effects">
          {k.makeEffects.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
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
              {k.goalExamplesLink}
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
            settingsInNewTab
            disabled={busy}
            text={draft.goal}
            rows={3}
            maxLength={TASK_LIMITS.goalChars}
            placeholder={k.goalPlaceholder}
            onText={(goal) => edit({ goal })}
            files={draft.files}
            onFiles={(files) => edit({ files })}
            apps={appChoices.selection}
            skills={newChatSkills({ cwd: folder || undefined, extraCwds: [], permission: effectivePermission }, picks, (skills) =>
              update({ skills }),
            )}
          />
          {overLimit && (
            <p className="group-error" role="alert" id={goalId + '-limit'}>
              {k.goalTooLong(TASK_LIMITS.goalChars)}
            </p>
          )}
        </div>
        <ProjectFolderField id="project-root" value={folder ? [folder] : []} onChange={(root) => edit({ root })} />
        <PermissionField value={draft.permission} disabled={busy} onChange={(permission) => edit({ permission })} />
        {skilled ? (
          <p className="muted small task-start-skills" role="note">
            {k.start.skills}
          </p>
        ) : (
          <StartField value={draft.start} options={projectStartOptions(false)} existing={false} onChange={(start) => edit({ start })} />
        )}
        <ReviewField value={draft.review} disabled={busy} onChange={(review) => edit({ review })} />
      </div>
    </CreationPage>
  );
}

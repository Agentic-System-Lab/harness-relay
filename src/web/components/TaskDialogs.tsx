import { useEffect, useId, useRef, useState } from 'react';
import {
  GROUP_LIMITS,
  PERMISSION_LEVELS,
  TASK_LIMITS,
  levelSettings,
  type ConversationGroup,
  type ConversationSummary,
  type PermissionLevel,
  type ProjectStart,
} from '../../shared/types';
import type { DraftApp } from '../../shared/apps';
import { api, orCreateCwd } from '../api';
import { autoTeam } from '../autoTeam';
import { lastAutoConfirm, rememberAutoConfirm } from '../autoConfirm';
import { skillRequests, typedPicks, withoutPicks, type SkillPick } from '../skills';
import { newChatSkills } from './SkillMenu';
import type { DraftAppStatus } from '../draftAppStatus';
import { taskWithApps } from '../draftApps';
import { useDraftApps } from '../useDraftApps';
import { readUploads, type PendingFile } from './MessageFiles';
import { TaskInput } from './TaskInput';
import { CwdInput } from './CwdInput';
import { navigate } from '../App';
import { useI18n, useT } from '../i18n';
import { siteDocUrl } from '../siteDocs';
import { normalizeProjectStart, projectStartOptions, type TaskMove } from '../taskGroups';
import { DialogShell } from './DialogShell';
import '../taskBoard.css';

interface ProjectDialogProps {
  appStatus: DraftAppStatus;
  onClose: () => void;
  onDone: () => void;
}

/** New project (the ▾ beside New chat, here or on the home page): a group made a project at once, named here. */
export function NewProjectDialog(props: ProjectDialogProps) {
  return <TaskGroupDialog {...props} />;
}

/**
 * Making a sidebar group a task group, a project (design §10.1), or a new project (no `group`: its name
 * first): what changes for the agents of its chats, what to keep out of it, and the goal, which it needs
 * (the one a group had before is offered again). Nothing changes until the user confirms; a new project's
 * board opens once it is made.
 */
export function TaskGroupDialog({
  group,
  existingChats = 0,
  appStatus,
  onClose,
  onDone,
}: ProjectDialogProps & { group?: ConversationGroup; existingChats?: number }) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const initial = group?.task?.goal ?? group?.keptGoal ?? '';
  const initialPermission: PermissionLevel = group?.task?.permission ?? group?.keptPermission ?? 'auto';
  const [name, setName] = useState('');
  const [goal, setGoal] = useState(initial);
  const [permission, setPermission] = useState<PermissionLevel>(initialPermission);
  const goalId = useId();
  const permId = useId();
  const effectivePermission = levelSettings(permission, {}).permission;
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [apps, setApps] = useState<DraftApp[]>([]);
  const [error, setError] = useState('');
  const appChoices = useDraftApps(
    appStatus,
    apps,
    (next) => {
      setApps(next);
      setError('');
    },
    effectivePermission,
  );
  const fullGoal = taskWithApps(goal, apps, t);
  const overLimit = fullGoal.length > TASK_LIMITS.goalChars;
  /**
   * A new project's skills, picked with `/` in its goal: it then starts with one task sending the goal with them (one
   * skill straight to its member; several to the team the lead member designs), instead of a plan; the goal is kept
   * without them.
   */
  const [picks, setPicks] = useState<SkillPick[]>([]);
  const skilled = !group && typedPicks(goal, picks).length > 0;
  const keptGoal = skilled ? withoutPicks(fullGoal, typedPicks(goal, picks)).trim() : fullGoal;
  const [busy, setBusy] = useState(false);
  /**
   * How a new or converted project starts: the lead member plans its chats (or reviews and adjusts existing
   * chats when converting a non-empty group), or the user manages tasks manually. Always review first.
   */
  const [start, setStart] = useState<ProjectStart>('review');
  const hasExistingChats = Boolean(group && existingChats > 0);
  const startOptions = projectStartOptions(hasExistingChats);
  const effectiveStart = normalizeProjectStart(start, hasExistingChats);
  /**
   * Its folder (one: the last chosen), required: the one it had as a project, else the server's suggestion
   * for its name (`GET /api/project-folder`), until the user chooses another (`chosen`); a suggested one is
   * made without asking.
   */
  const kept = group?.task?.root ?? group?.keptRoot;
  const [root, setRoot] = useState<string[]>(kept ? [kept] : []);
  const [chosen, setChosen] = useState(Boolean(kept));
  /** The server's suggestion for the name as typed, a moment after it stops changing. */
  const [suggestion, setSuggestion] = useState('');
  const named = name.trim() || group?.name || '';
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
  const folder = chosen ? root[0] : (root[0] ?? suggestion);
  /** A new project's group, once made: a second try (the goal refused) does not make another. */
  const made = useRef<string | undefined>(undefined);
  const ready = Boolean(keptGoal && !overLimit && !appChoices.checkingSelection && (group || name.trim()) && folder);

  const make = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    let id = group?.id ?? made.current;
    try {
      const attachments = await readUploads(files, t.composer.readFailed);
      const project = await orCreateCwd(
        async (create) => {
          await appChoices.verify();
          if (!id) {
            id = (await api.createGroup(name.trim())).id;
            made.current = id;
          }
          return api.setTaskGroup(id, true, keptGoal, folder, create || !chosen, attachments, permission);
        },
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
      id = project.id;
    } catch (e) {
      setError(k.makeFailed((e as Error).message));
      setBusy(false);
      if (made.current) onDone();
      return;
    }
    if (!group && skilled && folder) {
      // Its first task, in its folder as New task starts one there, the goal sent with the skills picked.
      try {
        const settings = await api.getSettings();
        const team = autoTeam([folder], lastAutoConfirm(), settings.checksDefault, false, permission);
        const skills = skillRequests(fullGoal, picks);
        const chat = await api.createConversation({
          firstMessage: fullGoal,
          agents: [],
          settings: team.settings,
          groupId: id,
          ...(skills ? { skills } : {}),
        });
        rememberAutoConfirm(team.settings.autoConfirm);
        onDone();
        onClose();
        navigate({ page: 'chat', id: chat.id });
      } catch (e) {
        setError(k.startFailed((e as Error).message));
        setBusy(false);
        onDone();
      }
      return;
    }
    // Re-check authoritative server-side thread count when converting a group, so concurrent moves
    // between opening the dialog and confirming cannot misroute planning vs initial adjustment review.
    let actualHasExisting = hasExistingChats;
    if (group) {
      const board = await api.taskBoard(id).catch(() => undefined);
      if (board) actualHasExisting = board.threads.length > 0;
    }
    const finalStart = normalizeProjectStart(effectiveStart, actualHasExisting);
    if (actualHasExisting) {
      // Converting a group with existing chats: the lead reviews the goal, current files and existing chats
      // to propose adjustments and new tasks for the user to select and apply.
      if (finalStart !== 'manual') await api.reviewProject(id, null, '', true).catch(() => undefined);
    } else if (finalStart !== 'manual') {
      // The plan is made in the background; its board shows it (and a failure to start it, with Plan again).
      await api.planProject(id, finalStart).catch(() => undefined);
    }
    onDone();
    onClose();
    navigate({ page: 'task', id, ...(actualHasExisting && finalStart !== 'manual' ? { adjustments: true } : {}) });
  };

  return (
    <DialogShell
      title={group ? k.makeTitle(group.name) : t.sidebar.newProject}
      onClose={onClose}
      dirty={
        goal.trim() !== initial ||
        Boolean(name.trim() || files.length || apps.length) ||
        root[0] !== kept ||
        permission !== initialPermission ||
        effectiveStart !== 'review'
      }
      closeDisabled={busy}
      portal
      className="task-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy || !ready} onClick={() => void make()}>
            {group ? k.make : k.create}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{k.makeIntro}</p>
      <ul className="task-dialog-list">
        {k.makeEffects.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <p className="task-dialog-risk" role="note">
        {k.makeRisk}
      </p>
      {!group && (
        <label className="task-dialog-field">
          <span className="task-dialog-label">{k.nameLabel}</span>
          <input
            data-autofocus
            required
            value={name}
            maxLength={GROUP_LIMITS.maxName}
            onChange={(e) => {
              setName(e.target.value);
              setError('');
            }}
          />
        </label>
      )}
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
          data-autofocus={group ? true : undefined}
          aria-describedby={overLimit ? goalId + '-limit' : goalId + '-help'}
          aria-invalid={overLimit || undefined}
          creation
          settingsInNewTab
          disabled={busy}
          text={goal}
          rows={3}
          maxLength={TASK_LIMITS.goalChars}
          placeholder={k.goalPlaceholder}
          onText={(next) => {
            setGoal(next);
            setError('');
          }}
          files={files}
          onFiles={(next) => {
            setFiles(next);
            setError('');
          }}
          apps={appChoices.selection}
          skills={
            group ? undefined : newChatSkills({ cwd: folder || undefined, extraCwds: [], permission: effectivePermission }, picks, setPicks)
          }
        />
        {overLimit && (
          <p className="group-error" role="alert" id={goalId + '-limit'}>
            {k.goalTooLong(TASK_LIMITS.goalChars)}
          </p>
        )}
      </div>
      <ProjectFolderField
        id="project-root"
        value={folder ? [folder] : []}
        onChange={(next) => {
          setRoot(next);
          setChosen(true);
          setError('');
        }}
      />
      <div className="task-dialog-field">
        <span className="task-dialog-label" id={permId}>
          {t.team.permission}
        </span>
        <div className="segmented wide levels" role="group" aria-labelledby={permId}>
          {PERMISSION_LEVELS.map((p) => (
            <button
              key={p}
              type="button"
              disabled={busy}
              className={`${permission === p ? 'on' : ''} ${p === 'full' ? 'danger' : ''}`}
              aria-pressed={permission === p}
              onClick={() => {
                if (p === 'full' && permission !== 'full' && !confirm(t.team.fullInProject)) return;
                setPermission(p);
                setError('');
              }}
            >
              {t.permissions[p].label}
            </button>
          ))}
        </div>
        <span className={`small ${permission === 'full' ? 'danger-text' : 'muted'}`}>{t.permissions[permission].hint}</span>
        {permission !== 'read-only' && <span className="small muted">{t.team.gitInitNote}</span>}
      </div>
      {!group && skilled && (
        <p className="muted small task-start-skills" role="note">
          {k.start.skills}
        </p>
      )}
      {!skilled && (
        <fieldset className="task-start-choice">
          <legend className="task-dialog-label">{k.start.legend}</legend>
          {startOptions.map((s) => {
            const copy = hasExistingChats ? (s === 'review' ? k.start.convertReview : k.start.convertManual) : k.start[s];
            return (
              <label key={s}>
                <input type="radio" name="project-start" checked={effectiveStart === s} onChange={() => setStart(s)} />
                <span>
                  <span className="task-start-label">{copy.label}</span>
                  <span className="muted small">{copy.hint}</span>
                </span>
              </label>
            );
          })}
        </fieldset>
      )}
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}

/**
 * The warning before a move takes a chat (and its branches) into or out of a task group: what its agents
 * will see and share, or stop seeing, and what is left behind. Cancel is the safe answer and takes the focus.
 */
export function TaskMoveDialog({ move, onCancel, onConfirm }: { move: TaskMove; onCancel: () => void; onConfirm: () => Promise<void> }) {
  const t = useT();
  const k = t.taskGroup;
  const [busy, setBusy] = useState(false);
  const { leaves, joins } = move;
  const title =
    leaves && joins
      ? k.moveAcrossTitle(move.title, leaves.name, joins.name)
      : joins
        ? k.moveIntoTitle(move.title, joins.name)
        : k.moveOutTitle(move.title, leaves!.name);
  const action = leaves && joins ? k.moveAcross : joins ? k.moveInto : k.moveOut;

  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return (
    <DialogShell
      title={title}
      onClose={onCancel}
      closeDisabled={busy}
      portal
      className="task-dialog task-move-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" data-autofocus onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy} onClick={() => void confirm()}>
            {action}
          </button>
        </>
      )}
    >
      {leaves && (
        <ul className="task-dialog-list" aria-label={k.moveOut}>
          {k.outRisks(leaves.name).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {joins && (
        <ul className="task-dialog-list" aria-label={k.moveInto}>
          {k.intoRisks(joins.name).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
      {(move.family > 1 || move.running) && (
        <p className="task-dialog-risk" role="note">
          {[move.family > 1 ? k.familyNote(move.family) : '', move.running ? k.runningNote : ''].filter(Boolean).join(' ')}
        </p>
      )}
    </DialogShell>
  );
}

/**
 * Deleting a group or a project (its ⋯ menu's last item): what goes with it (a project's board and messages),
 * and whether its chats go too (unticked: they go back to Chats). Ticked, the chats are deleted with what
 * their worktrees hold that was not applied or shared, those at work stopped first; the files of their
 * folders stay. `onDone` gets the ids of the chats deleted.
 */
export function DeleteGroupDialog({
  group,
  chats,
  onClose,
  onDone,
}: {
  group: ConversationGroup;
  chats: readonly ConversationSummary[];
  onClose: () => void;
  onDone: (deleted: string[]) => void;
}) {
  const t = useT();
  const s = t.sidebar;
  const project = Boolean(group.task);
  const [withChats, setWithChats] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const running = chats.filter((c) => c.running).length;

  const remove = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await api.deleteGroup(group.id, withChats && chats.length > 0);
      onDone(withChats ? chats.map((c) => c.id) : []);
    } catch (e) {
      setError(s.deleteGroupFailed((e as Error).message));
      setBusy(false);
    }
  };

  return (
    <DialogShell
      title={project ? s.deleteProjectTitle(group.name) : s.deleteGroupTitle(group.name)}
      onClose={onClose}
      closeDisabled={busy}
      portal
      className="task-dialog delete-group-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" data-autofocus onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy} onClick={() => void remove()}>
            {busy
              ? s.deleting
              : withChats && chats.length
                ? (project ? s.deleteProjectWithChats : s.deleteGroupWithChats)(chats.length)
                : project
                  ? s.deleteProject
                  : s.deleteGroup}
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{project ? s.deleteProjectBody : s.deleteGroupBody}</p>
      {chats.length > 0 && (
        <div className="checks-flags delete-group-chats">
          <label className="check-row">
            <input type="checkbox" checked={withChats} disabled={busy} onChange={(e) => setWithChats(e.target.checked)} />
            <span>
              {s.deleteChatsToo(chats.length)}
              <span className="small muted checks-flag-hint">{withChats ? s.deleteChatsHint : s.keepChatsHint}</span>
            </span>
          </label>
        </div>
      )}
      {withChats && running > 0 && (
        <p className="task-dialog-risk" role="note">
          {s.deleteChatsRunning(running)}
        </p>
      )}
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}

function ProjectFolderField({ id, value, onChange }: { id: string; value: string[]; onChange: (value: string[]) => void }) {
  const k = useT().taskGroup;
  const helpId = id + '-help';
  return (
    <div className="task-dialog-field">
      <label className="task-dialog-label" htmlFor={id}>
        {k.rootLabel}
      </label>
      <span className="muted small" id={helpId}>
        {k.rootHelp}
      </span>
      <CwdInput
        single
        id={id}
        ariaDescribedBy={helpId}
        value={value}
        placeholder={k.rootPlaceholder}
        onChange={(next) => onChange(next.slice(-1))}
      />
    </div>
  );
}

/** Sets the folder of a project made before projects had folders (its board's "Set the project folder"). */
export function ProjectFolderDialog({ groupId, onClose, onDone }: { groupId: string; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const k = t.taskGroup;
  const [root, setRoot] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (busy || !root[0]) return;
    setBusy(true);
    setError('');
    try {
      await orCreateCwd(
        (create) => api.setTaskGroup(groupId, true, undefined, root[0], create),
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
      return;
    }
    onDone();
    onClose();
  };
  return (
    <DialogShell
      title={k.setRoot}
      onClose={onClose}
      dirty={root.length > 0}
      closeDisabled={busy}
      portal
      className="task-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy || !root[0]} onClick={() => void save()}>
            {t.common.save}
          </button>
        </>
      )}
    >
      <ProjectFolderField id="project-root-set" value={root} onChange={setRoot} />
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}

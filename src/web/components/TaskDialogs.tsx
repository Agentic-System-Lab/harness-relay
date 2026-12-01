import { useEffect, useRef, useState } from 'react';
import {
  GROUP_LIMITS,
  PROJECT_STARTS,
  TASK_LIMITS,
  type ConversationGroup,
  type ConversationSummary,
  type ProjectStart,
} from '../../shared/types';
import { api, orCreateCwd } from '../api';
import { CwdInput } from './CwdInput';
import { navigate } from '../App';
import { useT } from '../i18n';
import type { TaskMove } from '../taskGroups';
import { DialogShell } from './DialogShell';
import '../taskBoard.css';

/** New project (the ▾ beside New chat, here or on the home page): a group made a project at once, named here. */
export function NewProjectDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  return <TaskGroupDialog onClose={onClose} onDone={onDone} />;
}

/**
 * Making a sidebar group a task group, a project (design §10.1), or a new project (no `group`: its name
 * first): what changes for the agents of its chats, what to keep out of it, and the goal, which it needs
 * (the one a group had before is offered again). Nothing changes until the user confirms; a new project's
 * board opens once it is made.
 */
export function TaskGroupDialog({ group, onClose, onDone }: { group?: ConversationGroup; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const k = t.taskGroup;
  const initial = group?.task?.goal ?? group?.keptGoal ?? '';
  const [name, setName] = useState('');
  const [goal, setGoal] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  /**
   * How a new project starts: the lead member plans its chats (for the user's review, or started at once), or
   * the user starts them. Always the review first, whatever the last project chose.
   */
  const [start, setStart] = useState<ProjectStart>('review');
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
  const ready = Boolean(goal.trim() && (group || name.trim()) && folder);

  const make = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    let id = group?.id ?? made.current;
    try {
      if (!id) {
        id = (await api.createGroup(name.trim())).id;
        made.current = id;
      }
      const target = id;
      await orCreateCwd(
        (create) => api.setTaskGroup(target, true, goal.trim(), folder, create || !chosen),
        (missing) => confirm(k.confirmCreateRoot(missing)),
      );
    } catch (e) {
      setError(k.makeFailed((e as Error).message));
      setBusy(false);
      if (made.current) onDone();
      return;
    }
    if (!group) {
      // The plan is made in the background; its board shows it (and a failure to start it, with Plan again).
      if (start !== 'manual') await api.planProject(id, start).catch(() => undefined);
    }
    onDone();
    onClose();
    if (!group) navigate({ page: 'task', id });
  };

  return (
    <DialogShell
      title={group ? k.makeTitle(group.name) : t.sidebar.newProject}
      onClose={onClose}
      dirty={goal.trim() !== initial || Boolean(name.trim())}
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
      <label className="task-dialog-field">
        <span className="task-dialog-label">{k.goalLabel}</span>
        <textarea
          data-autofocus={group ? true : undefined}
          required
          value={goal}
          rows={3}
          maxLength={TASK_LIMITS.goalChars}
          placeholder={k.goalPlaceholder}
          onChange={(e) => {
            setGoal(e.target.value);
            setError('');
          }}
        />
        <span className="muted small">{k.goalHelp}</span>
      </label>
      <div className="task-dialog-field">
        <label className="task-dialog-label" htmlFor="project-root">
          {k.rootLabel}
        </label>
        <CwdInput
          single
          id="project-root"
          value={folder ? [folder] : []}
          placeholder={k.rootPlaceholder}
          onChange={(v) => {
            setRoot(v.slice(-1));
            setChosen(true);
            setError('');
          }}
        />
        <span className="muted small">{k.rootHelp}</span>
      </div>
      {!group && (
        <fieldset className="task-start-choice">
          <legend className="task-dialog-label">{k.start.legend}</legend>
          {PROJECT_STARTS.map((s) => (
            <label key={s}>
              <input type="radio" name="project-start" checked={start === s} onChange={() => setStart(s)} />
              <span>
                <span className="task-start-label">{k.start[s].label}</span>
                <span className="muted small">{k.start[s].hint}</span>
              </span>
            </label>
          ))}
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
      <div className="task-dialog-field">
        <label className="task-dialog-label" htmlFor="project-root-set">
          {k.rootLabel}
        </label>
        <CwdInput single id="project-root-set" value={root} placeholder={k.rootPlaceholder} onChange={(v) => setRoot(v.slice(-1))} />
        <span className="muted small">{k.rootHelp}</span>
      </div>
      {error && (
        <p className="group-error" role="alert">
          {error}
        </p>
      )}
    </DialogShell>
  );
}

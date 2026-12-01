import { useState } from 'react';
import { TASK_LIMITS, type ConversationGroup } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import type { TaskMove } from '../taskGroups';
import { DialogShell } from './DialogShell';
import '../taskBoard.css';

/**
 * Making a sidebar group a task group (design §10.1): what changes for the agents of its chats, what to
 * keep out of it, and the task's goal, which it needs (the one it had before is offered again). Nothing
 * changes until the user confirms.
 */
export function TaskGroupDialog({ group, onClose, onDone }: { group: ConversationGroup; onClose: () => void; onDone: () => void }) {
  const t = useT();
  const k = t.taskGroup;
  const initial = group.task?.goal ?? group.keptGoal ?? '';
  const [goal, setGoal] = useState(initial);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const make = async () => {
    if (busy || !goal.trim()) return;
    setBusy(true);
    setError('');
    try {
      await api.setTaskGroup(group.id, true, goal.trim());
    } catch (e) {
      setError(k.makeFailed((e as Error).message));
      setBusy(false);
      return;
    }
    onDone();
    onClose();
  };

  return (
    <DialogShell
      title={k.makeTitle(group.name)}
      onClose={onClose}
      dirty={goal.trim() !== initial}
      closeDisabled={busy}
      portal
      className="task-dialog"
      footer={(close) => (
        <>
          <button type="button" className="ghost" onClick={close} disabled={busy}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary" disabled={busy || !goal.trim()} onClick={() => void make()}>
            {k.make}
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
      <label className="task-dialog-field">
        <span className="task-dialog-label">{k.goalLabel}</span>
        <textarea
          data-autofocus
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

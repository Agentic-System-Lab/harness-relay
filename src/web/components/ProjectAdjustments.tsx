import { Suspense, lazy, useCallback, useEffect, useId, useRef, useState } from 'react';
import { REVISE_REQUEST_MAX, type ProjectAdjustment, type ProjectAdjustmentPlan, type TaskThread } from '../../shared/types';
import {
  adjustmentCanRequest,
  adjustmentClearedSubmittedRequest,
  adjustmentEditableKind,
  adjustmentProposalId,
  adjustmentRestoredRequest,
  adjustmentShowsRequestForm,
  allAdjustmentsSelected,
  toggleAllAdjustments,
} from '../adjustmentEdit';
import { api } from '../api';
import { useT } from '../i18n';
import { AdjustmentItemEditor, type AdjustmentSavePayload } from './AdjustmentItemEditor';
import { ChevronIcon, PencilIcon } from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

export function ProjectAdjustmentToggle({
  id,
  plan,
  open,
  toggle,
}: {
  id: string;
  plan?: ProjectAdjustmentPlan;
  open: boolean;
  toggle: () => void;
}) {
  const k = useT().taskGroup.adjustments;
  const working = plan?.state === 'planning' || plan?.state === 'applying';
  const count = plan?.items?.length ?? 0;
  let label = k.toggle;
  if (plan?.state === 'proposed') label = plan.retryIds ? k.needsRetry : count ? k.count(count) : k.noSuggestions;
  else if (plan) label = k.state[plan.state];
  return (
    <button
      type="button"
      className="project-adjustment-toggle"
      aria-expanded={open && (!working || Boolean(plan?.error))}
      aria-controls={`${id}-adjustments`}
      onClick={toggle}
    >
      <span aria-live="polite">{label}</span>
      <ChevronIcon size={13} />
    </button>
  );
}

export function ProjectAdjustments({
  id,
  visible,
  plan,
  clarificationPending = false,
  threads,
  reload,
}: {
  id: string;
  visible: boolean;
  plan?: ProjectAdjustmentPlan;
  clarificationPending?: boolean;
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[];
  reload: () => Promise<void>;
}) {
  const t = useT();
  const k = t.taskGroup.adjustments;
  const heading = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [context, setContext] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error>();
  const [notice, setNotice] = useState('');
  const working = plan?.state === 'planning' || plan?.state === 'applying';
  const canRequest = adjustmentCanRequest(plan, clarificationPending);

  // Restore a failed manual review's saved request once per failed version (e.g. after page reload or server restart),
  // clear the fulfilled submitted request once per newly proposed version, and reset local input if reused across projects.
  const restoredRequestVersion = useRef<string | undefined>(undefined);
  const clearedProposalVersion = useRef<string | undefined>(undefined);
  const prevProjectId = useRef(id);
  useEffect(() => {
    if (prevProjectId.current !== id) {
      prevProjectId.current = id;
      restoredRequestVersion.current = undefined;
      clearedProposalVersion.current = undefined;
      setContext('');
    }
    if (!plan) return;
    if (plan.state === 'failed') {
      if (restoredRequestVersion.current === plan.version) return;
      restoredRequestVersion.current = plan.version;
      setContext((prev) => adjustmentRestoredRequest(prev, plan) ?? prev);
      return;
    }
    if (plan.state === 'proposed') {
      if (clearedProposalVersion.current === plan.version) return;
      clearedProposalVersion.current = plan.version;
      setContext((prev) => (adjustmentClearedSubmittedRequest(prev, plan) ? '' : prev));
    }
  }, [id, plan]);

  // Track whether any suggestion editor is open so that if the proposal is replaced, applied, or dismissed
  // from elsewhere, we inform the user that unsaved edits were not kept.
  const editingRef = useRef(false);
  const onEditing = useCallback((on: boolean) => {
    editingRef.current = on;
  }, []);
  const proposalKey = plan?.state === 'proposed' && !plan.retryIds ? adjustmentProposalId(plan) : undefined;
  const shownProposal = useRef(proposalKey);
  useEffect(() => {
    if (proposalKey === shownProposal.current) return;
    shownProposal.current = proposalKey;
    if (!editingRef.current) return;
    editingRef.current = false;
    setError(new Error(k.editLost));
  }, [proposalKey, k.editLost]);

  async function change(action: () => Promise<unknown>, success = '', onError?: () => void) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice('');
    try {
      await action();
      if (success) {
        setNotice(success);
        setContext('');
      }
    } catch (e) {
      onError?.();
      setError(e instanceof Error ? e : new Error(String(e)));
    } finally {
      await reload();
      setBusy(false);
      requestAnimationFrame(() => {
        if (document.activeElement !== document.body) return;
        if (title.current && !title.current.closest('[hidden]')) title.current.focus({ preventScroll: true });
        else document.querySelector<HTMLElement>('.task-plan-sticky .task-plan.working button')?.focus({ preventScroll: true });
      });
    }
  }

  async function saveEdit(itemId: string, edit: AdjustmentSavePayload, version: string): Promise<string | undefined> {
    setError(undefined);
    try {
      await api.editProjectAdjustment(id, itemId, version, edit);
      return undefined;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      await reload();
    }
  }

  // While planning or applying, `AdjustmentWorkingBanner` stays pinned at the top of the project page, so avoid
  // rendering a duplicate spinner + Stop block inside the lower Tasks section unless there is an error to show.
  return (
    <section
      id={`${id}-adjustments`}
      hidden={!visible || (working && !error && !plan?.error)}
      className="project-adjustments"
      aria-labelledby={heading}
    >
      <h3 id={heading} ref={title} tabIndex={-1}>
        {k.title}
      </h3>
      <div role="status" className="project-adjustment-status muted small">
        {working && (
          <>
            <LogoSpinner size={16} />
            {plan.state === 'planning' ? k.planning : k.applying}
          </>
        )}
        {plan?.state === 'proposed' && (plan.retryIds ? k.openingsPending : plan.items?.length ? k.choose : k.none)}
        {!plan && (notice || k.help)}
      </div>
      {(error || plan?.error || plan?.state === 'failed') && (
        <div className="group-error" role="alert">
          {(plan?.state === 'failed' || plan?.error) && (
            <p>
              {plan.state === 'failed' && <>{k.failed} </>}
              {plan.error}
            </p>
          )}
          {error && error.message !== plan?.error && <p>{error.message}</p>}
        </div>
      )}
      {adjustmentShowsRequestForm(plan) && (
        <form
          className="project-adjustment-request"
          onSubmit={(e) => {
            e.preventDefault();
            if (!canRequest) return;
            const wasEditing = editingRef.current;
            onEditing(false);
            void change(
              () => api.reviewProject(id, plan?.version ?? null, context.trim(), Boolean(plan?.state === 'failed' && plan.initial)),
              '',
              () => {
                if (wasEditing) onEditing(true);
              },
            );
          }}
        >
          <input
            aria-label={k.context}
            placeholder={k.context}
            maxLength={REVISE_REQUEST_MAX}
            value={context}
            onChange={(e) => setContext(e.target.value)}
            disabled={busy || !canRequest}
          />
          <button type="submit" className="ghost small-button" disabled={busy || !canRequest}>
            {plan?.state === 'failed' ? t.dialogs.retry : plan ? k.again : k.ask}
          </button>
        </form>
      )}
      {clarificationPending && <p className="muted small task-plan-note">{t.taskGroup.discovery.planBlockedByClarify}</p>}
      {plan && plan.state !== 'applying' && (
        <AdjustmentChoices
          key={`${adjustmentProposalId(plan)}:${plan.retryIds ? 'retry' : 'open'}`}
          projectId={id}
          plan={plan}
          clarificationPending={clarificationPending}
          threads={threads}
          busy={busy}
          onEditing={onEditing}
          onEdit={saveEdit}
          apply={(ids) => change(() => api.applyProjectAdjustments(id, plan.version, ids), k.applied(ids.length))}
          discard={() => {
            const wasEditing = editingRef.current;
            onEditing(false);
            return change(
              () => api.discardProjectAdjustments(id, plan.version),
              k.dismissed,
              () => {
                if (wasEditing) onEditing(true);
              },
            );
          }}
        />
      )}
    </section>
  );
}

/** Keep the user's choices across board refreshes and edits, and start a fresh selection for each new proposal. */
function AdjustmentChoices({
  projectId,
  plan,
  clarificationPending = false,
  threads,
  busy,
  onEditing,
  onEdit,
  apply,
  discard,
}: {
  projectId: string;
  plan: ProjectAdjustmentPlan;
  clarificationPending?: boolean;
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[];
  busy: boolean;
  onEditing: (editing: boolean) => void;
  onEdit: (itemId: string, edit: AdjustmentSavePayload, version: string) => Promise<string | undefined>;
  apply: (ids: string[]) => Promise<void>;
  discard: () => Promise<void>;
}) {
  const t = useT();
  const k = t.taskGroup.adjustments;
  const pencil = useId();
  const proposalId = adjustmentProposalId(plan);
  // One draft per project in this tab. Only IDs belonging to the current proposal can be restored.
  const key = `relay:project-adjustments:${projectId}`;
  const [selected, setSelected] = useState<string[]>(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      if ((draft?.proposalId === proposalId || draft?.version === plan.version) && Array.isArray(draft.ids)) {
        return (plan.items ?? []).filter((item) => draft.ids.includes(item.id)).map((item) => item.id);
      }
    } catch {
      /* storage unavailable */
    }
    return [];
  });
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (plan.state !== 'proposed' || plan.retryIds) setEditing(new Set());
  }, [plan.state, plan.retryIds]);
  useEffect(() => onEditing(editing.size > 0), [editing.size, onEditing]);

  const setEdit = (itemId: string, on: boolean) =>
    setEditing((was) => {
      const next = new Set(was);
      if (on) next.add(itemId);
      else next.delete(itemId);
      return next;
    });

  const closeEditor = (itemId: string) => {
    setEdit(itemId, false);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) document.getElementById(`${pencil}-${itemId}`)?.focus();
    });
  };

  function persistSelection(next: string[]) {
    setSelected(next);
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify({ proposalId, ids: next }));
      else sessionStorage.removeItem(key);
    } catch {
      /* the choices still stay while this board is open */
    }
  }

  function toggle(id: string, checked: boolean) {
    persistSelection(checked ? [...selected, id] : selected.filter((i) => i !== id));
  }

  const ids = plan.retryIds ?? selected;
  const items = plan.state === 'proposed' ? (plan.items ?? []) : [];
  const allSelected = allAdjustmentsSelected(items, ids);
  // A new task the user leaves out is no longer depended on (as on the plan's card).
  const leftOut = new Set(items.filter((item) => item.kind === 'add' && !ids.includes(item.id)).map((item) => item.title));
  return (
    <>
      {items.length > 0 && !plan.retryIds && (
        <div className="project-adjustment-select-bar">
          <button
            type="button"
            className="ghost small-button"
            disabled={busy}
            onClick={() => persistSelection(toggleAllAdjustments(items, selected))}
          >
            {allSelected ? k.deselectAll : k.selectAll}
          </button>
        </div>
      )}
      {items.length > 0 && (
        <ul className="project-adjustment-list">
          {items.map((item) =>
            editing.has(item.id) && !plan.retryIds && adjustmentEditableKind(item) ? (
              <li key={item.id} className="editing">
                <AdjustmentItemEditor
                  items={items}
                  item={item}
                  version={plan.version}
                  threads={threads}
                  onSave={(edit, version) => onEdit(item.id, edit, version)}
                  onClose={() => closeEditor(item.id)}
                />
              </li>
            ) : (
              <li key={item.id}>
                <AdjustmentChoice
                  item={item}
                  dependsOn={item.kind === 'add' ? (item.dependsOn ?? []).filter((title) => !leftOut.has(title)) : []}
                  checked={ids.includes(item.id)}
                  disabled={busy || !!plan.retryIds}
                  canEdit={!plan.retryIds && adjustmentEditableKind(item)}
                  editButtonId={`${pencil}-${item.id}`}
                  onEdit={() => setEdit(item.id, true)}
                  toggle={(checked) => toggle(item.id, checked)}
                />
              </li>
            ),
          )}
        </ul>
      )}
      {editing.size > 0 && <p className="muted small project-adjustment-note">{k.finishEditing}</p>}
      <div className="project-adjustment-actions">
        {!plan.retryIds && (
          <button
            type="button"
            className="ghost small-button"
            disabled={busy}
            onClick={() => {
              setEditing(new Set());
              void discard();
            }}
          >
            {plan.state === 'planning' ? t.taskGroup.plan.stop : k.discard}
          </button>
        )}
        {items.length > 0 && (
          <button
            type="button"
            className="primary small-button"
            disabled={busy || !ids.length || editing.size > 0 || (clarificationPending && !plan.retryIds)}
            onClick={() => void apply(ids)}
          >
            {plan.retryIds ? k.retryOpenings : k.apply(ids.length)}
          </button>
        )}
      </div>
    </>
  );
}

function AdjustmentChoice({
  item,
  dependsOn,
  checked,
  disabled,
  canEdit,
  editButtonId,
  onEdit,
  toggle,
}: {
  item: ProjectAdjustment;
  /** What a new task depends on, among the tasks it would have. */
  dependsOn: string[];
  checked: boolean;
  disabled: boolean;
  canEdit: boolean;
  editButtonId: string;
  onEdit: () => void;
  toggle: (checked: boolean) => void;
}) {
  const t = useT();
  const k = t.taskGroup.adjustments;
  const reason = useId();
  const editLabel = item.kind === 'goal' ? k.editGoal : item.kind === 'brief' ? k.editBrief : k.edit(item.title);
  return (
    <>
      <div className="project-adjustment-head">
        <label className="project-adjustment-pick">
          <input
            type="checkbox"
            checked={checked}
            disabled={disabled}
            aria-describedby={reason}
            onChange={(e) => toggle(e.target.checked)}
          />
          <span>
            <span className="project-adjustment-kind">{k.action[item.kind]}</span> <strong>{item.title}</strong>
          </span>
        </label>
        {canEdit && (
          <div className="project-adjustment-tools">
            <button
              id={editButtonId}
              type="button"
              className="icon-button"
              aria-label={editLabel}
              title={editLabel}
              disabled={disabled}
              onClick={onEdit}
            >
              <PencilIcon size={14} />
            </button>
          </div>
        )}
      </div>
      <div className="project-adjustment-detail">
        {item.kind === 'purpose' && (
          <p>
            <span className="muted">{k.previous}</span> {item.previous || t.taskGroup.noPurpose}
          </p>
        )}
        {((item.kind === 'add' && item.purpose) || item.kind === 'purpose') && (
          <p>
            <span className="muted">{k.purpose}</span> {item.purpose}
          </p>
        )}
        {item.kind === 'goal' && (
          <>
            <p>
              <span className="muted">{k.previousGoal}</span> {item.previous}
            </p>
            <p>
              <span className="muted">{k.goal}</span> {item.goal}
            </p>
          </>
        )}
        {dependsOn.length > 0 && <p className="task-depends-line muted small">{t.taskGroup.depends.line(dependsOn)}</p>}
        <p id={reason}>
          <span className="muted">{k.reason}</span> {item.reason}
        </p>
        {item.kind === 'add' && (
          <details className="task-plan-message">
            <summary>{t.taskGroup.plan.firstMessage}</summary>
            <p>{item.message}</p>
          </details>
        )}
        {item.kind === 'message' && (
          <details className="task-plan-message" open>
            <summary>{k.message}</summary>
            <p>{item.message}</p>
          </details>
        )}
        {item.kind === 'relay' && (
          <details className="task-plan-message" open>
            <summary>
              {k.message} · {t.taskGroup.crossProject.intentShort[item.intent]}
            </summary>
            <p>{item.message}</p>
          </details>
        )}
        {item.kind === 'brief' && (
          <>
            {item.previous && (
              <details className="task-plan-message">
                <summary>{k.previousBrief}</summary>
                <div className="project-brief-preview" role="region" aria-label={k.previousBrief}>
                  <Suspense fallback={<Loading />}>
                    <Markdown text={item.previous} />
                  </Suspense>
                </div>
              </details>
            )}
            <details className="task-plan-message" open>
              <summary>{k.brief}</summary>
              <div className="project-brief-preview" role="region" aria-label={k.brief}>
                <Suspense fallback={<Loading />}>
                  <Markdown text={item.brief} />
                </Suspense>
              </div>
            </details>
          </>
        )}
      </div>
    </>
  );
}

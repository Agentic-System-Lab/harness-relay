import { useId, useRef, useState } from 'react';
import { REVISE_REQUEST_MAX, type ProjectAdjustment, type ProjectAdjustmentPlan } from '../../shared/types';
import { api, ApiError } from '../api';
import { useT } from '../i18n';
import { ChevronIcon } from './icons';
import { LogoSpinner } from './Logo';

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
  reload,
}: {
  id: string;
  visible: boolean;
  plan?: ProjectAdjustmentPlan;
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

  async function change(action: () => Promise<unknown>, success = '') {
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
      {(!plan ||
        plan.state === 'failed' ||
        (plan.state === 'proposed' && error instanceof ApiError && error.code === 'adjustment-target-changed')) && (
        <form
          className="project-adjustment-request"
          onSubmit={(e) => {
            e.preventDefault();
            void change(() =>
              api.reviewProject(id, plan?.version ?? null, context.trim(), Boolean(plan?.state === 'failed' && plan.initial)),
            );
          }}
        >
          <input
            aria-label={k.context}
            placeholder={k.context}
            maxLength={REVISE_REQUEST_MAX}
            value={context}
            onChange={(e) => setContext(e.target.value)}
            disabled={busy}
          />
          <button type="submit" className="ghost small-button" disabled={busy}>
            {plan?.state === 'failed' ? t.dialogs.retry : plan ? k.again : k.ask}
          </button>
        </form>
      )}
      {plan && plan.state !== 'applying' && (
        <AdjustmentChoices
          key={plan.version}
          projectId={id}
          plan={plan}
          busy={busy}
          apply={(ids) => change(() => api.applyProjectAdjustments(id, plan.version, ids), k.applied(ids.length))}
          discard={() => change(() => api.discardProjectAdjustments(id, plan.version), k.dismissed)}
        />
      )}
    </section>
  );
}

/** Keep the user's choices across board refreshes, and start a fresh selection for each new proposal. */
function AdjustmentChoices({
  projectId,
  plan,
  busy,
  apply,
  discard,
}: {
  projectId: string;
  plan: ProjectAdjustmentPlan;
  busy: boolean;
  apply: (ids: string[]) => Promise<void>;
  discard: () => Promise<void>;
}) {
  const t = useT();
  const k = t.taskGroup.adjustments;
  // One draft per project in this tab. Only IDs belonging to the current proposal can be restored.
  const key = `relay:project-adjustments:${projectId}`;
  const [selected, setSelected] = useState<string[]>(() => {
    try {
      const draft = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      if (draft?.version === plan.version && Array.isArray(draft.ids)) {
        return (plan.items ?? []).filter((item) => draft.ids.includes(item.id)).map((item) => item.id);
      }
    } catch {
      /* storage unavailable */
    }
    return [];
  });
  function toggle(id: string, checked: boolean) {
    const next = checked ? [...selected, id] : selected.filter((i) => i !== id);
    setSelected(next);
    try {
      if (next.length) sessionStorage.setItem(key, JSON.stringify({ version: plan.version, ids: next }));
      else sessionStorage.removeItem(key);
    } catch {
      /* the choices still stay while this board is open */
    }
  }
  const ids = plan.retryIds ?? selected;
  const items = plan.state === 'proposed' ? (plan.items ?? []) : [];
  // A new task the user leaves out is no longer depended on (as on the plan's card).
  const leftOut = new Set(items.filter((item) => item.kind === 'add' && !ids.includes(item.id)).map((item) => item.title));
  return (
    <>
      {items.length > 0 && (
        <ul className="project-adjustment-list">
          {items.map((item) => (
            <li key={item.id}>
              <AdjustmentChoice
                item={item}
                dependsOn={item.kind === 'add' ? (item.dependsOn ?? []).filter((title) => !leftOut.has(title)) : []}
                checked={ids.includes(item.id)}
                disabled={busy || !!plan.retryIds}
                toggle={(checked) => toggle(item.id, checked)}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="project-adjustment-actions">
        {!plan.retryIds && (
          <button type="button" className="ghost small-button" disabled={busy} onClick={() => void discard()}>
            {plan.state === 'planning' ? t.taskGroup.plan.stop : k.discard}
          </button>
        )}
        {items.length > 0 && (
          <button type="button" className="primary small-button" disabled={busy || !ids.length} onClick={() => void apply(ids)}>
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
  toggle,
}: {
  item: ProjectAdjustment;
  /** What a new task depends on, among the tasks it would have. */
  dependsOn: string[];
  checked: boolean;
  disabled: boolean;
  toggle: (checked: boolean) => void;
}) {
  const t = useT();
  const k = t.taskGroup.adjustments;
  const reason = useId();
  return (
    <>
      <label className="project-adjustment-pick">
        <input type="checkbox" checked={checked} disabled={disabled} aria-describedby={reason} onChange={(e) => toggle(e.target.checked)} />
        <span>
          <span className="project-adjustment-kind">{k.action[item.kind]}</span> <strong>{item.title}</strong>
        </span>
      </label>
      <div className="project-adjustment-detail">
        {item.kind === 'purpose' && (
          <p>
            <span className="muted">{k.previous}</span> {item.previous || t.taskGroup.noPurpose}
          </p>
        )}
        {(item.kind === 'add' || item.kind === 'purpose') && (
          <p>
            <span className="muted">{k.purpose}</span> {item.purpose}
          </p>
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
      </div>
    </>
  );
}

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { FLOW_STEPS, type FlowStep } from '../flows';
import { useT } from '../i18n';
import { scrollInContainer } from '../scroll';
import '../flows.css';

/*
 * The parts the three-step creation flows share (New automation and the automation window, a team
 * template, team checks): the step's counter and title, its choices, examples and summary, and the
 * buttons that move between the steps. Each flow places them in its own page, dialog or editor.
 */

/**
 * The top of a step: "1 / 3" and its title, which takes the focus when the step changes, and beside them
 * the step's secondary action (its "Fill it in for me").
 */
export function FlowHead({ step, title, level = 2, action }: { step: FlowStep; title: string; level?: 2 | 3 | 4; action?: ReactNode }) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    heading.current?.focus({ preventScroll: true });
    scrollInContainer(heading.current, { block: 'nearest' });
  }, [step]);
  const Heading = `h${level}` as 'h2';
  return (
    <div className="flow-head">
      <span className="flow-counter" aria-hidden="true">
        {t.flow.counter(step + 1, FLOW_STEPS)}
      </span>
      <Heading ref={heading} tabIndex={-1} className="flow-title">
        <span className="visually-hidden">{t.flow.stepOf(step + 1, FLOW_STEPS)} </span>
        {title}
      </Heading>
      {action && <div className="flow-head-action">{action}</div>}
    </div>
  );
}

/** Back, on the left of the step's buttons. */
export function FlowBack({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const t = useT();
  return (
    <button type="button" className="ghost flow-back" disabled={disabled} onClick={onClick}>
      {t.flow.back}
    </button>
  );
}

/** "Fill it in for me": opens the lead member's draft for the flow (an editable draft, never saved by itself). */
export function FlowFill({ open, onClick, disabled }: { open: boolean; onClick: () => void; disabled?: boolean }) {
  const t = useT();
  return (
    <button type="button" className="ghost small-button flow-fill" aria-expanded={open} disabled={disabled} onClick={onClick}>
      {t.flow.fill}
    </button>
  );
}

/** Next, the primary button until the last step (secondary beside Save when an existing item is edited). */
export function FlowNext({ onClick, disabled, secondary }: { onClick: () => void; disabled?: boolean; secondary?: boolean }) {
  const t = useT();
  return (
    <button type="button" className={secondary ? 'ghost flow-next' : 'primary flow-next'} disabled={disabled} onClick={onClick}>
      {t.flow.next}
    </button>
  );
}

export interface FlowChoice<T extends string> {
  value: T;
  label: string;
  hint: string;
}

/** Up to four options as cards: a title and what it does, one chosen (a radio group). */
export function FlowChoices<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  /** None of them may be chosen (another one, under More settings, is). */
  value: T | undefined;
  options: readonly FlowChoice<T>[];
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="flow-choices" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <label key={o.value} className={`flow-choice ${value === o.value ? 'on' : ''}`}>
          <input
            type="radio"
            name={id}
            checked={value === o.value}
            aria-labelledby={`${id}-${o.value}`}
            aria-describedby={`${id}-${o.value}-hint`}
            onChange={() => onChange(o.value)}
          />
          <span className="flow-choice-text">
            <strong id={`${id}-${o.value}`}>{o.label}</strong>
            <span className="small muted" id={`${id}-${o.value}-hint`}>
              {o.hint}
            </span>
          </span>
        </label>
      ))}
    </div>
  );
}

/** Examples under a box: one click puts the whole of one in (or adds it), to change after. */
export function FlowPills({ label, items }: { label: string; items: { key: string; label: string; onClick: () => void }[] }) {
  if (!items.length) return null;
  return (
    <div className="example-pills flow-pills" role="group" aria-label={label}>
      {items.map((item) => (
        <button key={item.key} type="button" className="example-pill" onClick={item.onClick}>
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** The last step's summary: a row for each step's answer, with Change to go back to that step. */
export function FlowSummary({ rows }: { rows: { label: string; value: ReactNode; onChange?: () => void }[] }) {
  const t = useT();
  return (
    <dl className="flow-summary">
      {rows.map((r) => (
        <div key={r.label} className="flow-summary-row">
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
          {r.onChange && (
            <button type="button" className="link-button flow-change" aria-label={`${t.flow.change} ${r.label}`} onClick={r.onChange}>
              {t.flow.change}
            </button>
          )}
        </div>
      ))}
    </dl>
  );
}

/** What a step needs only now and then, folded: "More settings" (or "Detailed settings"). */
export function FlowMore({
  label,
  note,
  open,
  className = '',
  children,
}: {
  label?: string;
  /** A line beside the summary that says what is set inside. */
  note?: ReactNode;
  /** Open at first (it holds what is set now). */
  open?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <details className={`flow-more ${className}`} open={open}>
      <summary>
        <strong>{label ?? t.flow.more}</strong>
        {note && <span className="muted small">{note}</span>}
      </summary>
      <div className="flow-more-body">{children}</div>
    </details>
  );
}

/** Where a flow starts again with a draft left unfinished: what it holds, and Continue or Discard. */
export function FlowDraftNotice({
  what,
  stoppedAt,
  onResume,
  onDiscard,
  discardLabel,
}: {
  what?: string;
  stoppedAt?: string;
  /** Its own buttons (none where the page's buttons continue it or start over). */
  onResume?: () => void;
  onDiscard?: () => void;
  discardLabel?: string;
}) {
  const t = useT();
  return (
    <section className="flow-draft" aria-label={t.flow.draftKept}>
      <div className="flow-draft-text">
        <strong>{t.flow.draftKept}</strong>
        {what && <span className="flow-draft-what">{what}</span>}
        {stoppedAt && <span className="small muted">{stoppedAt}</span>}
      </div>
      {onResume && (
        <div className="flow-draft-actions">
          {onDiscard && (
            <button type="button" className="ghost small-button" onClick={onDiscard}>
              {discardLabel ?? t.flow.discard}
            </button>
          )}
          <button type="button" className="primary small-button" onClick={onResume}>
            {t.flow.resume}
          </button>
        </div>
      )}
    </section>
  );
}

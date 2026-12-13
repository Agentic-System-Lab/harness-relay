import { useId, type RefObject } from 'react';
import { BUDGET_LIMITS, type BudgetStatus } from '../../shared/types';
import { formatBudgetBadge, type BudgetDraft } from '../budget';
import { useT } from '../i18n';

/**
 * Reusable soft budget inputs (USD cap + total token cap) for Conversation / Team settings,
 * New chat, New project, Project settings, and Automation forms.
 */
export function BudgetFields({
  value,
  onChange,
  disabled,
  error,
  costInputRef,
}: {
  value: BudgetDraft;
  onChange: (next: BudgetDraft) => void;
  disabled?: boolean;
  error?: 'costUsd' | 'tokens';
  costInputRef?: RefObject<HTMLInputElement | null>;
}) {
  const t = useT();
  const b = t.budget;
  const costId = useId();
  const tokensId = useId();
  return (
    <div className="field budget-fields">
      <span className="task-dialog-label">{b.title}</span>
      <span className="small muted">{b.hint}</span>
      <div className="budget-inputs">
        <label className="field" htmlFor={costId}>
          <span>{b.costLabel}</span>
          <input
            ref={costInputRef}
            id={costId}
            type="number"
            min={BUDGET_LIMITS.minCostUsd}
            max={BUDGET_LIMITS.maxCostUsd}
            step="0.01"
            disabled={disabled}
            placeholder={b.costPlaceholder}
            value={value.maxCostUsd}
            onChange={(e) => onChange({ ...value, maxCostUsd: e.target.value })}
          />
        </label>
        <label className="field" htmlFor={tokensId}>
          <span>{b.tokensLabel}</span>
          <input
            id={tokensId}
            type="number"
            min={BUDGET_LIMITS.minTokens}
            max={BUDGET_LIMITS.maxTokens}
            step="1000"
            disabled={disabled}
            placeholder={b.tokensPlaceholder}
            value={value.maxTokens}
            onChange={(e) => onChange({ ...value, maxTokens: e.target.value })}
          />
        </label>
      </div>
      {error && (
        <span className="error-line small" role="alert">
          {error === 'costUsd' ? b.invalidCost : b.invalidTokens}
        </span>
      )}
      <span className="small muted">{b.coverageNote}</span>
    </div>
  );
}

/** Compact header badge showing cumulative spend against configured soft budget cap(s). */
export function BudgetBadge({ status, onClick }: { status: BudgetStatus; onClick?: () => void }) {
  const t = useT();
  const b = t.budget;
  const label = `${b.scope[status.scope]}: ${formatBudgetBadge(status)}`;
  const gap =
    status.limit.maxCostUsd !== undefined && status.usage.costUnreportedReplies > 0
      ? ` · ${b.unreportedGap(status.usage.costUnreportedReplies)}`
      : '';
  const title = `${label}${status.exceeded ? ` (${b.exceeded})` : ''}${gap}`;
  const cls = `badge budget-badge ${status.exceeded ? 'warn' : ''}`;
  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick} title={title}>
        {label}
      </button>
    );
  }
  return (
    <span className={cls} title={title}>
      {label}
    </span>
  );
}

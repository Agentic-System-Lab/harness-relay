import { useState, type ReactNode } from 'react';
import { compactionCacheStatus, estimateCompactionSavedTokens } from '../../shared/compaction';
import { providerLabel, type ChatMessage, type DecisionUsage, type ReportedUsage } from '../../shared/types';
import { useI18n } from '../i18n';
import {
  formatDecisionPercent,
  reportedSubtotal,
  totalEstimatedSavedTokens,
  usageRows,
  type CompactionUsageRow,
  type UsageRow,
} from '../questionUsage';

export function QuestionUsage({ messages }: { messages: ChatMessage[] }) {
  const { t, lang } = useI18n();
  const labels = t.questionUsage;
  const [open, setOpen] = useState(false);
  const rows = open ? usageRows(messages) : [];
  const decisionStage = (row: DecisionUsage): ReactNode => {
    const gateLabel = row.gate === 'passGate' && row.round ? labels.decisionPassGateRound(row.round) : labels.decisionGate[row.gate];
    const probText =
      row.probability !== undefined
        ? formatDecisionPercent(row.probability, row.passed ? undefined : row.threshold)
        : row.abstain
          ? labels.decisionAbstained
          : labels.decisionNoResponse;
    const detail = row.passed
      ? row.outcome
        ? labels.decisionOutcome[row.outcome]
        : undefined
      : row.abstain && row.probability !== undefined
        ? labels.decisionAbstained
        : undefined;
    const thresholdText = labels.decisionThreshold(formatDecisionPercent(row.threshold));
    return (
      <>
        {labels.decisionStage(gateLabel)} · {probText} ·{' '}
        <span className={row.passed ? 'question-usage-decision-pass' : 'question-usage-decision-miss'}>
          {row.passed ? labels.decisionPassed : labels.decisionMissed}
        </span>
        {detail ? ` · ${detail}` : ''}
        {thresholdText}
      </>
    );
  };
  const compactionStage = (row: CompactionUsageRow): ReactNode => {
    const blockDetail =
      row.compactedBlocks > 0
        ? row.pointerHits > 0
          ? labels.compactionBlocksWithPointers(row.compactedBlocks, row.pointerHits)
          : labels.compactionBlocks(row.compactedBlocks)
        : labels.compactionCachedPatches;
    const cacheStatus = compactionCacheStatus(row);
    return (
      <>
        {labels.compactionStage(row.name)} · {blockDetail}
        {cacheStatus === 'stable' && (
          <>
            {' · '}
            <span className="question-usage-compaction-saved">{labels.compactionCacheStable}</span>
          </>
        )}
        {cacheStatus === 'drift' && (
          <>
            {' · '}
            <span className="question-usage-compaction-drift">{labels.compactionCacheDrift(row.prefixDriftTurns)}</span>
          </>
        )}
      </>
    );
  };
  const stage = (row: UsageRow): ReactNode => {
    if (row.kind === 'decision') return decisionStage(row);
    if (row.kind === 'compaction') return compactionStage(row);
    if (row.kind === 'member') return `@${row.name}${row.round ? ` · ${t.message.round(row.round)}` : ''}`;
    if (row.kind === 'modelCheck') return `${labels.modelCheck} · ${providerLabel(row.provider)}${row.model ? ` / ${row.model}` : ''}`;
    return labels[row.kind];
  };
  const number = (value: number | undefined, key: keyof ReportedUsage, emptyLabel = labels.unknown) => {
    if (value === undefined) return emptyLabel;
    return key === 'costUsd'
      ? value.toLocaleString(lang, { style: 'currency', currency: 'USD', currencyDisplay: 'narrowSymbol', maximumFractionDigits: 6 })
      : value.toLocaleString(lang);
  };
  const cell = (row: UsageRow, key: keyof ReportedUsage): ReactNode => {
    if (row.kind === 'compaction') {
      if (key === 'inputTokens') {
        const saved = estimateCompactionSavedTokens(row.requestSavedChars);
        return <span className="question-usage-compaction-saved">{labels.compactionSaved(saved.toLocaleString(lang))}</span>;
      }
      return labels.notApplicable;
    }
    return number((row as ReportedUsage)[key], key, row.kind === 'decision' ? labels.notApplicable : labels.unknown);
  };
  const decisionOnly = rows.length > 0 && rows.every((r) => r.kind === 'decision');
  const savedTotal = totalEstimatedSavedTokens(rows);
  const metrics = ['inputTokens', 'outputTokens', 'costUsd'] as const;
  return (
    <details className="question-usage" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{labels.title}</summary>
      {open && (
        <div className="question-usage-body">
          <table aria-label={labels.title}>
            <thead>
              <tr>
                <th scope="col">{labels.stage}</th>
                {metrics.map((k) => (
                  <th scope="col" key={k}>
                    {labels[k]}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className={row.kind === 'compaction' ? 'question-usage-compaction-row' : undefined}>
                  <th scope="row">{stage(row)}</th>
                  {metrics.map((k) => (
                    <td key={k}>{cell(row, k)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">{labels.subtotal}</th>
                {metrics.map((k) => (
                  <td key={k}>{number(reportedSubtotal(rows, k), k, decisionOnly ? labels.notApplicable : labels.unknown)}</td>
                ))}
              </tr>
              {savedTotal > 0 && (
                <tr className="question-usage-saved-subtotal">
                  <th scope="row">{labels.compactionSubtotal}</th>
                  <td>
                    <span className="question-usage-compaction-saved">
                      {labels.compactionSubtotalValue(savedTotal.toLocaleString(lang))}
                    </span>
                  </td>
                  <td>{labels.notApplicable}</td>
                  <td>{labels.notApplicable}</td>
                </tr>
              )}
            </tfoot>
          </table>
        </div>
      )}
    </details>
  );
}

import { useId, useRef, useState } from 'react';
import { suggestedAdjustments } from '../../shared/notify';
import { proposalUpdate } from '../../shared/scheduleProposal';
import type {
  ConversationSummary,
  ProjectAdjustmentPlan,
  ProjectLedgerEntry,
  TaskMessage,
  TaskScheduleProposal,
  TaskThread,
} from '../../shared/types';
import { useI18n } from '../i18n';
import { hashFor } from '../route';
import { browserTimeZone, describeRepeat } from '../schedule';
import { awaitsReview, awaitsShare, offersReadNow, pendingMessagesExpanded, type TaskDecision } from '../taskGroups';
import { ArrowUpRightIcon, ClockIcon, SparkleIcon } from './icons';

const PREVIEW = 3;

/**
 * The board's For me to handle: suggested project task adjustments (when the lead proposed changes waiting for
 * review), the tasks that wait for the user's decision (an approval, a team to confirm, a question, a goal
 * held up, or a team handed back at one of Relay's limits), proposed automations waiting to be created or
 * dismissed, pending project working state ledger entries awaiting user approval, and the messages members
 * addressed to the user, the oldest three first, each marked as handled here.
 */
export function PendingProjectMessages({
  heading,
  adjustments,
  onReviewAdjustments,
  decisions,
  openingFailed = [],
  stalledBlockers = [],
  scheduleProposals = [],
  pendingLedger = [],
  highlightedLedgerId,
  waiting,
  messages,
  targetSeq,
  jumpToken,
  highlightedSeq,
  threads,
  formatTime,
  onHandle,
  onApproveLedger,
  onDeleteLedger,
  onReadNow,
  onApprove,
  onShare,
  onStartNow,
  onPrioritize,
  prioritizing = false,
}: {
  heading: string;
  adjustments?: ProjectAdjustmentPlan;
  onReviewAdjustments?: () => void;
  decisions: { conv: ConversationSummary; status: TaskDecision }[];
  /** Held tasks whose automatic opening delivery failed (`TaskThread.openingError`). */
  openingFailed?: TaskThread[];
  /** Idle upstream tasks blocking waiting downstream tasks without an existing user decision (`TaskThread.stalled`). */
  stalledBlockers?: TaskThread[];
  scheduleProposals?: TaskScheduleProposal[];
  /** Pending project working state ledger proposals waiting for user approval. */
  pendingLedger?: ProjectLedgerEntry[];
  /** Transient highlight entry id for a jumped pending ledger proposal. */
  highlightedLedgerId?: string;
  waiting: Record<string, number>;
  messages: TaskMessage[];
  /** Pending `to-user` message seq targeted by an inbox jump (keeps the list expanded even after the highlight fades). */
  targetSeq?: number;
  /** Monotonic token for each inbox jump so clicking Show fewer can collapse and a fresh jump re-expands. */
  jumpToken?: number;
  /** Transient highlight seq for the jumped `to-user` message. */
  highlightedSeq?: number;
  threads: TaskThread[];
  formatTime: (ms: number) => string;
  onHandle: (messageId: string) => Promise<boolean>;
  /** Approves a pending project working state ledger entry directly from For me to handle. */
  onApproveLedger?: (entryId: string) => Promise<boolean>;
  /** Deletes/rejects a pending project working state ledger entry directly from For me to handle. */
  onDeleteLedger?: (entryId: string) => Promise<boolean>;
  onReadNow: (convId: string) => Promise<boolean>;
  /** The user approves a finished task's work (`task-review`) from here: the project goes on. */
  onApprove?: (convId: string) => Promise<boolean>;
  /** Shares an unshared task's worktree (`task-unshared`) directly from For me to handle. */
  onShare?: (convId: string) => Promise<boolean>;
  /** Retries starting a held task whose automatic opening failed. */
  onStartNow?: (convId: string) => Promise<boolean>;
  /** Asks the lead member (read-only) to prioritize pending items in For me to handle. */
  onPrioritize?: (count: number) => void;
  prioritizing?: boolean;
}) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const list = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  const [dismissedToken, setDismissedToken] = useState<number>();
  const effectiveTarget = jumpToken !== undefined && dismissedToken === jumpToken ? undefined : targetSeq;
  const showAll = pendingMessagesExpanded(messages, effectiveTarget, all, PREVIEW);
  const [saving, setSaving] = useState<string>();
  const [reading, setReading] = useState<string>();
  const zone = browserTimeZone();
  const adjustmentItems = suggestedAdjustments(adjustments);
  const count =
    (adjustmentItems.length > 0 ? 1 : 0) +
    decisions.length +
    openingFailed.length +
    stalledBlockers.length +
    scheduleProposals.length +
    pendingLedger.length +
    messages.length;
  return (
    <section className="project-pending" aria-labelledby={heading}>
      <div className="project-pending-head">
        <div className="project-pending-head-title">
          <h2 id={heading} ref={title} tabIndex={-1}>
            {k.forMe}
          </h2>
          {count > 0 ? <span className="group-count">{count}</span> : <span className="muted small">{k.noneForMe}</span>}
        </div>
        {count > 0 && onPrioritize && (
          <button
            type="button"
            className="ghost small-button project-pending-prioritize"
            disabled={prioritizing}
            title={k.askProject.prioritizeTitle}
            onClick={() => onPrioritize(count)}
          >
            <SparkleIcon size={13} /> {k.askProject.prioritizeBtn}
          </button>
        )}
      </div>
      {count > 0 && (
        <ol id={list}>
          {adjustmentItems.length > 0 && adjustments && (
            <li key={`adjustments-${adjustments.version}`} className="project-pending-adjustments">
              <div className="project-pending-meta muted small">
                <span>{k.adjustments.title}</span>
                <time dateTime={new Date(adjustments.at).toISOString()}>{formatTime(adjustments.at)}</time>
              </div>
              <p className="task-message-text">{k.adjustments.pendingSummary(adjustmentItems.length)}</p>
              <p className="muted small project-pending-items">
                {adjustmentItems.map((item) => k.adjustments.pendingItem(k.adjustments.action[item.kind], item.title)).join(k.map.and)}
              </p>
              <div className="project-pending-actions">
                <button type="button" className="ghost small-button" onClick={onReviewAdjustments}>
                  {k.adjustments.review}
                </button>
              </div>
            </li>
          )}
          {decisions.map(({ conv, status }) => {
            const waitingCount = waiting[conv.id] ?? 0;
            const reviewing = awaitsReview(conv);
            const sharing = awaitsShare(conv);
            const canReadNow = status === 'handback' && !reviewing && !sharing && offersReadNow(conv, waitingCount, status);
            const link = reviewing ? k.reviewTask : k.taskDecision[status];
            const undone = reviewing ? (conv.reviewUndone ?? 0) : 0;
            const unshared = reviewing && Boolean(conv.reviewUnshared);
            const undoneId = `${list}-undone-${conv.id}`;
            const unsharedId = `${list}-unshared-${conv.id}`;
            const approveDescribedBy = [undone > 0 ? undoneId : '', unshared ? unsharedId : ''].filter(Boolean).join(' ') || undefined;
            const summary = status === 'handback' && conv.handBackReason ? k.handBackReason[conv.handBackReason] : t.sidebar.status[status];
            return (
              <li key={`decision-${conv.id}`} className="project-pending-decision">
                <div className="project-pending-meta muted small">
                  <span>{conv.title}</span>
                  {status === 'handback' && waitingCount > 0 && <span>{k.waiting(waitingCount)}</span>}
                </div>
                <p className="task-message-text">{summary}</p>
                {undone > 0 && (
                  <p id={undoneId} className="task-review-undone">
                    {k.reviewUndone(undone)}
                  </p>
                )}
                {unshared && (
                  <p id={unsharedId} className="task-review-undone">
                    {k.reviewUnshared}
                  </p>
                )}
                <div className="project-pending-actions">
                  {canReadNow && (
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={reading !== undefined}
                      aria-label={k.decideIn(k.readNow, conv.title)}
                      onClick={async () => {
                        setReading(conv.id);
                        try {
                          const ok = await onReadNow(conv.id);
                          if (ok) {
                            requestAnimationFrame(() => {
                              if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
                            });
                          }
                        } finally {
                          setReading(undefined);
                        }
                      }}
                    >
                      {k.readNow}
                    </button>
                  )}
                  <a className="task-inline-link" href={hashFor({ page: 'chat', id: conv.id })} aria-label={k.decideIn(link, conv.title)}>
                    <span className="task-link-text">{link}</span>
                    <span className="task-link-icon" aria-hidden="true">
                      <ArrowUpRightIcon size={13} />
                    </span>
                  </a>
                  {reviewing && onApprove && (
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={reading !== undefined}
                      aria-label={k.decideIn(k.approve, conv.title)}
                      aria-describedby={approveDescribedBy}
                      onClick={async () => {
                        setReading(conv.id);
                        try {
                          const ok = await onApprove(conv.id);
                          if (ok) {
                            requestAnimationFrame(() => {
                              if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
                            });
                          }
                        } finally {
                          setReading(undefined);
                        }
                      }}
                    >
                      {k.approve}
                    </button>
                  )}
                  {sharing && onShare && (
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={reading !== undefined}
                      aria-label={k.decideIn(k.share, conv.title)}
                      onClick={async () => {
                        setReading(conv.id);
                        try {
                          const ok = await onShare(conv.id);
                          if (ok) {
                            requestAnimationFrame(() => {
                              if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
                            });
                          }
                        } finally {
                          setReading(undefined);
                        }
                      }}
                    >
                      {k.share}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
          {openingFailed.map((th) => (
            <li key={`opening-failed-${th.id}`} className="project-pending-decision">
              <div className="project-pending-meta muted small">
                <span>{th.title}</span>
              </div>
              <p className="task-message-text">{k.heldFailed(th.openingError ?? '')}</p>
              <div className="project-pending-actions">
                <a
                  className="task-inline-link"
                  href={hashFor({ page: 'chat', id: th.id })}
                  aria-label={k.decideIn(k.resolveBlocker, th.title)}
                >
                  <span className="task-link-text">{k.resolveBlocker}</span>
                  <span className="task-link-icon" aria-hidden="true">
                    <ArrowUpRightIcon size={13} />
                  </span>
                </a>
                {onStartNow && (
                  <button
                    type="button"
                    className="primary small-button"
                    disabled={reading !== undefined}
                    aria-label={k.decideIn(k.retryStart, th.title)}
                    onClick={async () => {
                      setReading(th.id);
                      try {
                        await onStartNow(th.id);
                      } finally {
                        setReading(undefined);
                      }
                    }}
                  >
                    {k.retryStart}
                  </button>
                )}
              </div>
            </li>
          ))}
          {stalledBlockers.map((th) => (
            <li key={`stalled-${th.id}`} className="project-pending-decision">
              <div className="project-pending-meta muted small">
                <span>{th.title}</span>
              </div>
              <p className="task-message-text">{k.stalledReason[th.stalled!](th.blockingCount ?? 1)}</p>
              <div className="project-pending-actions">
                <a
                  className="task-inline-link"
                  href={hashFor({ page: 'chat', id: th.id })}
                  aria-label={k.decideIn(k.resolveBlocker, th.title)}
                >
                  <span className="task-link-text">{k.resolveBlocker}</span>
                  <span className="task-link-icon" aria-hidden="true">
                    <ArrowUpRightIcon size={13} />
                  </span>
                </a>
              </div>
            </li>
          ))}
          {scheduleProposals.map((item) => {
            const when = describeRepeat(proposalUpdate(item.proposal, zone).repeat, t, lang);
            return (
              <li key={`schedule-${item.threadId}-${item.messageId}`} className="project-pending-schedule">
                <div className="project-pending-meta muted small">
                  <span>{item.agentName ? `${item.threadTitle} · @${item.agentName}` : item.threadTitle}</span>
                  <time dateTime={new Date(item.createdAt).toISOString()}>{formatTime(item.createdAt)}</time>
                </div>
                <div className="project-pending-schedule-cadence">
                  <span className="project-automation-cadence">
                    <ClockIcon size={12} />
                    <span>{when}</span>
                  </span>
                  <span className="muted small">{k.scheduleProposal}</span>
                </div>
                <p className="task-message-text">{item.proposal.text}</p>
                <div className="project-pending-actions">
                  <a
                    className="task-inline-link"
                    href={hashFor({ page: 'chat', id: item.threadId, messageId: item.messageId })}
                    aria-label={k.decideIn(k.reviewProposal, item.threadTitle)}
                  >
                    <span className="task-link-text">{k.reviewProposal}</span>
                    <span className="task-link-icon" aria-hidden="true">
                      <ArrowUpRightIcon size={13} />
                    </span>
                  </a>
                </div>
              </li>
            );
          })}
          {pendingLedger.map((entry) => {
            const chat = entry.conversationId ? threads.find((thread) => thread.id === entry.conversationId) : undefined;
            const authorLabel = entry.author.kind === 'agent' ? ` · @${entry.author.name}` : '';
            const highlighted = highlightedLedgerId === entry.id;
            return (
              <li
                key={`ledger-${entry.id}`}
                id={`${heading}-ledger-${entry.id}`}
                data-pending-ledger={entry.id}
                className={`project-pending-ledger${highlighted ? ' project-pending-highlight' : ''}`}
              >
                <div className="project-pending-meta muted small">
                  <span className="project-pending-ledger-head">
                    <span>{`${t.longTerm.ledgerTitle}${authorLabel}`}</span>
                    <span className={`ledger-cat-badge ledger-cat-${entry.category}`}>{t.longTerm.ledgerCategories[entry.category]}</span>
                  </span>
                  <time dateTime={new Date(entry.createdAt).toISOString()}>{formatTime(entry.createdAt)}</time>
                </div>
                <p className="task-message-text">{entry.text}</p>
                <div className="project-pending-actions">
                  {chat && (
                    <a className="task-inline-link" href={hashFor({ page: 'chat', id: chat.id })}>
                      <span className="task-link-text">{k.sourceTask}</span>
                      <span className="task-link-icon" aria-hidden="true">
                        <ArrowUpRightIcon size={13} />
                      </span>
                    </a>
                  )}
                  {onDeleteLedger && (
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={saving !== undefined}
                      onClick={async () => {
                        setSaving(entry.id);
                        const ok = await onDeleteLedger(entry.id);
                        setSaving(undefined);
                        if (ok) {
                          requestAnimationFrame(() => {
                            if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
                          });
                        }
                      }}
                    >
                      {t.longTerm.delete}
                    </button>
                  )}
                  {onApproveLedger && (
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={saving !== undefined}
                      onClick={async () => {
                        setSaving(entry.id);
                        const ok = await onApproveLedger(entry.id);
                        setSaving(undefined);
                        if (ok) {
                          requestAnimationFrame(() => {
                            if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
                          });
                        }
                      }}
                    >
                      {t.longTerm.ledgerApprove}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
          {(showAll ? messages : messages.slice(0, PREVIEW)).map((message) => {
            const from = message.from;
            const chat = from && threads.find((thread) => thread.id === from.threadId);
            const highlighted = highlightedSeq === message.seq;
            return (
              <li
                key={message.id}
                id={`${heading}-msg-${message.seq}`}
                data-pending-seq={message.seq}
                className={highlighted ? 'project-pending-highlight' : undefined}
              >
                <div className="project-pending-meta muted small">
                  <span>{from ? `${chat?.title ?? from.title} · @${from.name}` : k.fromUser}</span>
                  <time dateTime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt)}</time>
                </div>
                <p className="task-message-text">{message.text}</p>
                <div className="project-pending-actions">
                  {chat && (
                    <a className="task-inline-link" href={hashFor({ page: 'chat', id: chat.id })}>
                      <span className="task-link-text">{k.sourceTask}</span>
                      <span className="task-link-icon" aria-hidden="true">
                        <ArrowUpRightIcon size={13} />
                      </span>
                    </a>
                  )}
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={saving !== undefined}
                    onClick={async () => {
                      setSaving(message.id);
                      const saved = await onHandle(message.id);
                      setSaving(undefined);
                      if (saved) {
                        requestAnimationFrame(() => {
                          if (document.activeElement === document.body) title.current?.focus({ preventScroll: true });
                        });
                      }
                    }}
                  >
                    {k.markHandled}
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {messages.length > PREVIEW && (
        <button
          type="button"
          className="link-button"
          aria-controls={list}
          aria-expanded={showAll}
          onClick={() => {
            if (showAll) {
              setAll(false);
              if (jumpToken !== undefined) setDismissedToken(jumpToken);
            } else {
              setAll(true);
            }
          }}
        >
          {showAll ? k.fewerPending : k.showPending(messages.length - PREVIEW)}
        </button>
      )}
    </section>
  );
}

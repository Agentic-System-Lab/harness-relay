import { useId, useRef, useState } from 'react';
import { suggestedAdjustments } from '../../shared/notify';
import type { ConversationSummary, ProjectAdjustmentPlan, TaskMessage, TaskThread } from '../../shared/types';
import { useT } from '../i18n';
import { hashFor } from '../route';
import { offersReadNow, type TaskDecision } from '../taskGroups';

const PREVIEW = 3;

/**
 * The board's For me to handle: suggested project task adjustments (when the lead proposed changes waiting for
 * review), the tasks that wait for the user's decision (an approval, a team to confirm, a question, a goal
 * held up, or a team handed back at one of Relay's limits), each linking to its chat, where deciding takes it
 * off (and a handed-back task with pending project messages can process them directly here); then the messages
 * members addressed to the user, the oldest three first, each marked as handled here.
 */
export function PendingProjectMessages({
  heading,
  adjustments,
  onReviewAdjustments,
  decisions,
  waiting,
  messages,
  threads,
  formatTime,
  onHandle,
  onReadNow,
}: {
  heading: string;
  adjustments?: ProjectAdjustmentPlan;
  onReviewAdjustments?: () => void;
  decisions: { conv: ConversationSummary; status: TaskDecision }[];
  waiting: Record<string, number>;
  messages: TaskMessage[];
  threads: TaskThread[];
  formatTime: (ms: number) => string;
  onHandle: (messageId: string) => Promise<boolean>;
  onReadNow: (convId: string) => Promise<boolean>;
}) {
  const t = useT();
  const k = t.taskGroup;
  const list = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  const [saving, setSaving] = useState<string>();
  const [reading, setReading] = useState<string>();
  const adjustmentItems = suggestedAdjustments(adjustments);
  const count = (adjustmentItems.length > 0 ? 1 : 0) + decisions.length + messages.length;
  return (
    <section className="project-pending" aria-labelledby={heading}>
      <div className="project-pending-head">
        <h2 id={heading} ref={title} tabIndex={-1}>
          {k.forMe}
        </h2>
        {count > 0 ? <span className="group-count">{count}</span> : <span className="muted small">{k.noneForMe}</span>}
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
            const canReadNow = status === 'handback' && offersReadNow(conv, waitingCount, status);
            const summary = status === 'handback' && conv.handBackReason ? k.handBackReason[conv.handBackReason] : t.sidebar.status[status];
            return (
              <li key={`decision-${conv.id}`} className="project-pending-decision">
                <div className="project-pending-meta muted small">
                  <span>{conv.title}</span>
                  {status === 'handback' && waitingCount > 0 && <span>{k.waiting(waitingCount)}</span>}
                </div>
                <p className="task-message-text">{summary}</p>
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
                  <a href={hashFor({ page: 'chat', id: conv.id })} aria-label={k.decideIn(k.taskDecision[status], conv.title)}>
                    {k.taskDecision[status]}
                  </a>
                </div>
              </li>
            );
          })}
          {(all ? messages : messages.slice(0, PREVIEW)).map((message) => {
            const from = message.from;
            const chat = from && threads.find((thread) => thread.id === from.threadId);
            return (
              <li key={message.id}>
                <div className="project-pending-meta muted small">
                  <span>{from ? `${chat?.title ?? from.title} · @${from.name}` : k.fromUser}</span>
                  <time dateTime={new Date(message.createdAt).toISOString()}>{formatTime(message.createdAt)}</time>
                </div>
                <p className="task-message-text">{message.text}</p>
                <div className="project-pending-actions">
                  {chat && <a href={hashFor({ page: 'chat', id: chat.id })}>{k.sourceTask}</a>}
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
        <button type="button" className="link-button" aria-controls={list} aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? k.fewerPending : k.showPending(messages.length - PREVIEW)}
        </button>
      )}
    </section>
  );
}

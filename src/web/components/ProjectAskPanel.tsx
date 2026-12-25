import { Suspense, lazy, useState } from 'react';
import { askRouteWakesTask } from '../../shared/projectAsk';
import type { ProjectAskReply, ProjectAskSuggestedTask, TaskThread } from '../../shared/types';
import { useT } from '../i18n';
import { hashFor } from '../route';
import { ArrowUpRightIcon } from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';

const Markdown = lazy(() => import('./Markdown').then((m) => ({ default: m.Markdown })));

export interface ProjectAskEntry extends ProjectAskReply {
  id: string;
}

/**
 * In-page read-only Q&A panel inside Project messages (`TaskBoard.tsx`): displays the lead member's
 * answers about the whole project without waking execution tasks or polluting `task_messages`, and
 * offers explicit one-click routing to suggested tasks when follow-up action is needed.
 */
export function ProjectAskPanel({
  entries,
  asking,
  pendingQuestion,
  error,
  threads,
  onStop,
  onClear,
  onRoute,
}: {
  entries: readonly ProjectAskEntry[];
  asking: boolean;
  pendingQuestion?: string;
  error?: string;
  threads: readonly Pick<TaskThread, 'id' | 'title' | 'role'>[];
  onStop: () => void;
  onClear: () => void;
  onRoute: (task: ProjectAskSuggestedTask) => Promise<boolean>;
}) {
  const t = useT();
  const k = t.taskGroup.askProject;
  const [sendingKey, setSendingKey] = useState<string | null>(null);
  const [sentKeys, setSentKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [routeError, setRouteError] = useState<string | undefined>(undefined);
  if (!entries.length && !asking && !error) return null;
  const liveById = new Map(threads.map((th) => [th.id, th]));

  const sendRoute = async (key: string, task: ProjectAskSuggestedTask) => {
    const live = liveById.get(task.threadId);
    if (sendingKey || sentKeys.has(key) || !askRouteWakesTask(true, Boolean(live), live?.role === 'discovery')) return;
    setSendingKey(key);
    setRouteError(undefined);
    try {
      const ok = await onRoute(task);
      if (ok) {
        setSentKeys((prev) => {
          const next = new Set(prev);
          next.add(key);
          return next;
        });
      } else {
        setRouteError(t.taskGroup.failed(k.routeTo(task.title)));
      }
    } finally {
      setSendingKey(null);
    }
  };

  const canClear = (entries.length > 0 || Boolean(error) || Boolean(routeError)) && !asking;

  return (
    <section className="project-ask-panel" aria-label={k.panelTitle}>
      <div className="project-ask-head">
        <div className="project-ask-title-row">
          <h3>{k.panelTitle}</h3>
          <span className="task-tag">{k.readOnlyBadge}</span>
        </div>
        {canClear && (
          <button
            type="button"
            className="ghost small-button"
            onClick={() => {
              setRouteError(undefined);
              onClear();
            }}
          >
            {k.clear}
          </button>
        )}
      </div>

      {entries.length > 0 && (
        <ol className="project-ask-list">
          {entries.map((entry) => (
            <li key={entry.id} className="project-ask-entry">
              <div className="project-ask-question">
                <span className="project-ask-label muted small">{t.taskGroup.fromUser}</span>
                <p>{entry.question}</p>
              </div>
              <div className="project-ask-answer">
                <Suspense fallback={<Loading />}>
                  <Markdown text={entry.answer} />
                </Suspense>
              </div>
              {entry.suggestedTasks.length > 0 && (
                <div className="project-ask-routes">
                  <p className="project-ask-routes-title small muted">{k.suggestedTitle}</p>
                  <ul className="project-ask-route-list">
                    {entry.suggestedTasks.map((task) => {
                      const key = `${entry.id}:${task.threadId}`;
                      const sent = sentKeys.has(key);
                      const busy = sendingKey === key;
                      const live = liveById.get(task.threadId);
                      const gone = !live;
                      return (
                        <li key={task.threadId} className="project-ask-route-item">
                          <div className="project-ask-route-head">
                            {gone ? (
                              <span className="project-ask-route-gone">{task.title}</span>
                            ) : (
                              <a className="task-inline-link" href={hashFor({ page: 'chat', id: task.threadId })}>
                                <span className="task-link-text">{task.title}</span>
                                <span className="task-link-icon" aria-hidden="true">
                                  <ArrowUpRightIcon size={13} />
                                </span>
                              </a>
                            )}
                            {task.reason && <span className="muted small project-ask-route-reason">{task.reason}</span>}
                          </div>
                          <blockquote className="project-ask-followup small">{task.followUp}</blockquote>
                          <div className="project-ask-route-actions">
                            {gone ? (
                              <span className="muted small">{k.taskGone}</span>
                            ) : (
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={sent || sendingKey !== null}
                                onClick={() => void sendRoute(key, task)}
                              >
                                {sent ? k.routed(task.title) : busy ? t.common.loading : k.routeTo(task.title)}
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}

      {asking && (
        <div className="project-ask-working" role="status" aria-live="polite">
          <div className="project-ask-working-text">
            <LogoSpinner size={16} />
            <div className="project-ask-working-copy">
              <span>{k.asking}</span>
              {pendingQuestion && <p className="muted small project-ask-pending-q">{pendingQuestion}</p>}
            </div>
          </div>
          <button type="button" className="ghost small-button" onClick={onStop}>
            {t.taskGroup.plan.stop}
          </button>
        </div>
      )}

      {(error || routeError) && (
        <p className="group-error project-ask-error" role="alert">
          {error ?? routeError}
        </p>
      )}
    </section>
  );
}

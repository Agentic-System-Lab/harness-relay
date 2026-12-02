import { useId, useRef, useState } from 'react';
import type { TaskMessage, TaskThread } from '../../shared/types';
import { useT } from '../i18n';
import { hashFor } from '../route';

const PREVIEW = 3;

export function PendingProjectMessages({
  heading,
  messages,
  threads,
  formatTime,
  onHandle,
}: {
  heading: string;
  messages: TaskMessage[];
  threads: TaskThread[];
  formatTime: (ms: number) => string;
  onHandle: (messageId: string) => Promise<boolean>;
}) {
  const k = useT().taskGroup;
  const list = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const [all, setAll] = useState(false);
  const [saving, setSaving] = useState<string>();
  return (
    <section className="project-pending" aria-labelledby={heading}>
      <div className="project-pending-head">
        <h2 id={heading} ref={title} tabIndex={-1}>
          {k.forMe}
        </h2>
        {messages.length > 0 ? <span className="group-count">{messages.length}</span> : <span className="muted small">{k.noneForMe}</span>}
      </div>
      {messages.length > 0 && (
        <ol id={list}>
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

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  TASK_CARD_STATUSES,
  TASK_LIMITS,
  type ConversationSummary,
  type TaskBoard as Board,
  type TaskCard,
  type TaskCardStatus,
  type TaskThread,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { hashFor } from '../route';
import { boardColumns, boardProgress, taskThreads } from '../taskGroups';
import { convStatus, relativeTime } from '../util';
import '../taskBoard.css';
import { BoardIcon, PencilIcon, TrashIcon } from './icons';
import { Loading } from './Loading';
import { LogoSpinner } from './Logo';
import { MemberDots } from './MemberDots';

/** How often the board looks again while it is on screen (the sidebar's list is polled as often). */
const POLL_MS = 4000;

interface Props {
  /** The task group's id. */
  id: string;
  conversations: ConversationSummary[];
  seen: Record<string, number>;
  /** The group changed (made a plain group again): the sidebar loads it again. */
  onChanged: () => void;
}

/**
 * A task group's board (#/task/<id>, docs/architecture.md "Task groups"): its goal, its threads (the
 * group's chats) with what each one handles and the task messages waiting for it, the cards in their
 * columns, and the messages the threads send each other. The board's data is the server's
 * (`GET /api/groups/:id/task`), looked at again every few seconds; the threads' state is the sidebar's list.
 */
export function TaskBoard({ id, conversations, seen, onChanged }: Props) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const [board, setBoard] = useState<Board | null | undefined>(undefined);
  const [error, setError] = useState('');
  const asked = useRef(0);

  const load = useCallback(async () => {
    const n = ++asked.current;
    try {
      const next = await api.taskBoard(id);
      if (n === asked.current) setBoard(next);
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (n === asked.current && (status === 404 || status === 409)) setBoard(null);
    }
  }, [id]);

  useEffect(() => {
    setBoard(undefined);
    void load();
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);

  // On a phone the page keeps a band of its colour at its top as it scrolls, under the menu button
  // (design 10.8), so that nothing passes beneath the button: a hairline under it once the page has
  // scrolled, and the task's name in it once the title has gone under it.
  const pageRef = useRef<HTMLDivElement>(null);
  const bandRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [band, setBand] = useState<'top' | 'scrolled' | 'named'>('top');
  const shown = Boolean(board);
  useEffect(() => {
    const page = pageRef.current;
    if (!shown || !page) return;
    const check = () => {
      const bandBottom = bandRef.current?.getBoundingClientRect().bottom ?? 0;
      const titleBottom = titleRef.current?.getBoundingClientRect().bottom ?? Infinity;
      setBand(page.scrollTop <= 0 ? 'top' : titleBottom <= bandBottom ? 'named' : 'scrolled');
    };
    check();
    page.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      page.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, [shown]);

  /** Runs a change, shows its error, and loads the board again; resolves with whether the change was made. */
  const act = async (change: () => Promise<unknown>): Promise<boolean> => {
    setError('');
    let done = true;
    try {
      await change();
    } catch (e) {
      setError(k.failed((e as Error).message));
      done = false;
    }
    await load();
    return done;
  };

  if (board === undefined) return <Loading page />;
  if (board === null) {
    return (
      <div className="page scroll task-page">
        <div className="page-inner task-board">
          <p className="task-empty">{k.gone}</p>
          <a href={hashFor({ page: 'home' })}>{k.backHome}</a>
        </div>
      </div>
    );
  }

  const threads = taskThreads(conversations, id);
  const purposes = new Map(board.threads.map((th) => [th.id, th]));
  const titleOf = (threadId: string | undefined) =>
    threadId ? (conversations.find((c) => c.id === threadId)?.title ?? purposes.get(threadId)?.title) : undefined;
  const progress = boardProgress(board.cards);

  return (
    <div ref={pageRef} className="page scroll task-page">
      {/* The same name as the title, for the eye only (the title is the heading). */}
      <div ref={bandRef} className={`task-band ${band}`} aria-hidden="true">
        <span className="task-band-name">{board.name}</span>
        {progress.total > 0 && <span className="task-progress">{k.progress(progress.done, progress.total)}</span>}
      </div>
      <div className="page-inner task-board">
        <header className="page-head task-head">
          <span className="task-kicker">
            <BoardIcon size={14} /> {k.label}
          </span>
          <div className="page-title-row">
            <h1 ref={titleRef}>{board.name}</h1>
            {progress.total > 0 && <span className="task-progress">{k.progress(progress.done, progress.total)}</span>}
          </div>
          <GoalEditor goal={board.goal} onSave={(goal) => act(() => api.setTaskGroup(id, true, goal))} />
        </header>

        {error && (
          <p className="group-error" role="alert">
            {error}
          </p>
        )}

        <section className="task-section" aria-labelledby={`${id}-threads`}>
          <div className="task-section-head">
            <h2 id={`${id}-threads`}>{k.threads}</h2>
            <p className="muted small">{k.threadsHelp}</p>
          </div>
          {threads.length ? (
            <ul className="task-threads">
              {threads.map((c) => (
                <ThreadRow
                  key={c.id}
                  conv={c}
                  thread={purposes.get(c.id)}
                  status={convStatus(c, seen[c.id])}
                  waiting={board.waiting[c.id] ?? 0}
                  onPurpose={(purpose) => act(() => api.setTaskPurpose(c.id, purpose))}
                  onReadNow={() => act(() => api.send(c.id, k.readNowMessage))}
                />
              ))}
            </ul>
          ) : (
            <p className="task-empty">{k.noThreads}</p>
          )}
        </section>

        <section className="task-section" aria-labelledby={`${id}-board`}>
          <div className="task-section-head">
            <h2 id={`${id}-board`}>{k.board}</h2>
          </div>
          <NewCard threads={threads} onAdd={(card) => act(() => api.addTaskCard(id, card))} />
          <div className="task-columns">
            {boardColumns(board.cards).map((column) => (
              <section key={column.status} className={`task-column task-status-${column.status}`} aria-label={k.columns[column.status]}>
                <h3>
                  <span className={`task-column-dot task-status-${column.status}`} aria-hidden />
                  {k.columns[column.status]}
                  <span className="group-count">{column.cards.length}</span>
                </h3>
                {column.cards.length ? (
                  column.cards.map((card) => (
                    <CardItem
                      key={card.id}
                      card={card}
                      threads={threads}
                      threadTitle={titleOf(card.threadId)}
                      onChange={(change) => act(() => api.updateTaskCard(id, card.id, change))}
                      onDelete={() => {
                        if (confirm(k.confirmDeleteCard(card.title))) void act(() => api.deleteTaskCard(id, card.id));
                      }}
                    />
                  ))
                ) : (
                  <p className="task-column-empty muted small">{k.emptyColumn}</p>
                )}
              </section>
            ))}
          </div>
        </section>

        <section className="task-section" aria-labelledby={`${id}-messages`}>
          <div className="task-section-head">
            <h2 id={`${id}-messages`}>{k.messages}</h2>
            <p className="muted small">{k.messagesHelp}</p>
          </div>
          {board.messages.length ? (
            <ol className="task-messages">
              {board.messages.map((m) => (
                <li key={m.id} className="task-message">
                  <div className="task-message-head small">
                    <span className="task-message-from">
                      {m.from ? `${titleOf(m.from.threadId) ?? m.from.title} · @${m.from.name}` : k.fromUser}
                    </span>
                    <span aria-hidden>→</span>
                    <span className="task-message-to">{m.to ? (titleOf(m.to.threadId) ?? m.to.title) : k.toAll}</span>
                    <time
                      className="muted"
                      dateTime={new Date(m.createdAt).toISOString()}
                      title={new Date(m.createdAt).toLocaleString(lang)}
                    >
                      {relativeTime(m.createdAt, t)}
                    </time>
                  </div>
                  <p className="task-message-text">{m.text}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="task-empty">{k.noMessages}</p>
          )}
          {threads.length > 0 && <MessageComposer threads={threads} onSend={(text, to) => act(() => api.sendTaskMessage(id, text, to))} />}
        </section>

        <footer className="task-foot">
          <button
            type="button"
            className="ghost"
            onClick={() => {
              if (!confirm(k.confirmTurnBack(board.name))) return;
              void act(() => api.setTaskGroup(id, false)).then(onChanged);
            }}
          >
            {k.turnBack}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** The task's goal, and its editor (Save, or Escape to leave it as it was). */
function GoalEditor({ goal, onSave }: { goal: string; onSave: (goal: string) => Promise<boolean> }) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(goal);
  const [busy, setBusy] = useState(false);
  const field = useId();
  if (!editing) {
    return (
      <div className="task-goal">
        <p className={goal ? 'task-goal-text' : 'task-goal-text muted'}>
          <span className="task-goal-label">{k.goal}</span>
          {goal || k.noGoal}
        </p>
        <button
          type="button"
          className="icon-button"
          aria-label={k.editGoal}
          title={k.editGoal}
          onClick={() => {
            setDraft(goal);
            setEditing(true);
          }}
        >
          <PencilIcon size={14} />
        </button>
      </div>
    );
  }
  return (
    <form
      className="task-goal-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!draft.trim()) return;
        setBusy(true);
        void onSave(draft.trim()).then((saved) => {
          setBusy(false);
          // Kept open on a failure, with what was typed.
          if (saved) setEditing(false);
        });
      }}
    >
      <label htmlFor={field} className="visually-hidden">
        {k.goal}
      </label>
      <textarea
        id={field}
        autoFocus
        rows={3}
        value={draft}
        maxLength={TASK_LIMITS.goalChars}
        placeholder={k.goalPlaceholder}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
            e.preventDefault();
            setEditing(false);
          }
        }}
      />
      <div className="task-form-actions">
        <button type="button" className="ghost" onClick={() => setEditing(false)} disabled={busy}>
          {t.common.cancel}
        </button>
        {/* A task group needs its goal: changed, never cleared. */}
        <button type="submit" className="primary" disabled={busy || !draft.trim()}>
          {t.common.save}
        </button>
      </div>
    </form>
  );
}

/** One thread of the task: its state, title and members, what it handles (editable), and the messages waiting for it. */
function ThreadRow({
  conv,
  thread,
  status,
  waiting,
  onPurpose,
  onReadNow,
}: {
  conv: ConversationSummary;
  thread: TaskThread | undefined;
  status: ReturnType<typeof convStatus>;
  waiting: number;
  onPurpose: (purpose: string) => Promise<boolean>;
  onReadNow: () => Promise<boolean>;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const purpose = thread?.purpose ?? conv.taskPurpose ?? '';
  const save = async () => {
    setBusy(true);
    const saved = draft.trim() === purpose || (await onPurpose(draft.trim()));
    setBusy(false);
    if (saved) setEditing(false);
  };
  return (
    <li className="task-thread">
      <div className="task-thread-main">
        <a className="task-thread-title" href={hashFor({ page: 'chat', id: conv.id })}>
          {status && (
            <span className={`status-dot ${status}`} aria-hidden>
              {status === 'running' && <LogoSpinner size={12} />}
            </span>
          )}
          <span className="conv-title-text">{conv.title}</span>
        </a>
        {status && <span className={`conv-status ${status}`}>{t.sidebar.status[status]}</span>}
        <MemberDots agents={conv.agents} className="conv-dots" />
      </div>
      {editing ? (
        <form
          className="task-purpose-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <input
            autoFocus
            value={draft}
            maxLength={TASK_LIMITS.purposeChars}
            placeholder={k.purposePlaceholder}
            aria-label={k.editPurpose(conv.title)}
            enterKeyHint="done"
            disabled={busy}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                setEditing(false);
              }
            }}
          />
          <button type="submit" className="primary small-button" disabled={busy}>
            {t.common.save}
          </button>
        </form>
      ) : (
        <div className="task-purpose">
          <span className={purpose ? '' : 'muted'}>{purpose || k.noPurpose}</span>
          {purpose && thread?.purposeBy === 'agent' && <span className="task-tag">{k.purposeByAgent}</span>}
          <button
            type="button"
            className="icon-button"
            aria-label={k.editPurpose(conv.title)}
            title={k.editPurpose(conv.title)}
            onClick={() => {
              setDraft(purpose);
              setEditing(true);
            }}
          >
            <PencilIcon size={13} />
          </button>
        </div>
      )}
      {waiting > 0 && (
        <div className="task-waiting">
          <span className="task-waiting-count">{k.waiting(waiting)}</span>
          {!conv.running && (
            <button
              type="button"
              className="ghost small-button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void onReadNow().finally(() => setBusy(false));
              }}
            >
              {k.readNow}
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** The form that adds a card to To do: its title, and the thread that handles it (none by default). */
function NewCard({
  threads,
  onAdd,
}: {
  threads: ConversationSummary[];
  onAdd: (card: { title: string; threadId?: string }) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [title, setTitle] = useState('');
  const [thread, setThread] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="task-new-card"
      onSubmit={(e) => {
        e.preventDefault();
        const value = title.trim();
        if (!value || busy) return;
        setBusy(true);
        void onAdd({ title: value, ...(thread ? { threadId: thread } : {}) }).then((added) => {
          setBusy(false);
          if (added) setTitle('');
        });
      }}
    >
      <input
        value={title}
        maxLength={TASK_LIMITS.cardTitleChars}
        placeholder={k.cardTitle}
        aria-label={k.cardTitle}
        enterKeyHint="done"
        onChange={(e) => setTitle(e.target.value)}
      />
      <select value={thread} aria-label={k.cardThread} onChange={(e) => setThread(e.target.value)}>
        <option value="">{k.nobody}</option>
        {threads.map((c) => (
          <option key={c.id} value={c.id}>
            {c.title}
          </option>
        ))}
      </select>
      <button type="submit" className="primary" disabled={busy || !title.trim()}>
        {k.addCard}
      </button>
    </form>
  );
}

/** One card: its title and notes, who handles it, who added it; its column and thread changed from native menus (touch and keyboard). */
function CardItem({
  card,
  threads,
  threadTitle,
  onChange,
  onDelete,
}: {
  card: TaskCard;
  threads: ConversationSummary[];
  threadTitle: string | undefined;
  onChange: (change: { title?: string; notes?: string; status?: TaskCardStatus; threadId?: string | null }) => Promise<boolean>;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(card.title);
  const [notes, setNotes] = useState(card.notes ?? '');
  const [busy, setBusy] = useState(false);
  const titleField = useId();
  const notesField = useId();
  // Back on the pencil once the editor closes, so that the keyboard stays where it was.
  const editButton = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (!editing && refocus.current) {
      refocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);
  const close = () => {
    refocus.current = true;
    setEditing(false);
  };

  if (editing) {
    return (
      <article className={`task-card task-status-${card.status}`}>
        <form
          className="task-card-form"
          onSubmit={(e) => {
            e.preventDefault();
            const value = title.trim();
            if (!value || busy) return;
            const change = {
              ...(value !== card.title ? { title: value } : {}),
              ...(notes.trim() !== (card.notes ?? '') ? { notes: notes.trim() } : {}),
            };
            if (!Object.keys(change).length) return close();
            setBusy(true);
            void onChange(change).then((saved) => {
              setBusy(false);
              // Kept open on a failure, with what was typed.
              if (saved) close();
            });
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              close();
            }
          }}
        >
          <label htmlFor={titleField} className="visually-hidden">
            {k.cardTitle}
          </label>
          <input
            id={titleField}
            autoFocus
            value={title}
            maxLength={TASK_LIMITS.cardTitleChars}
            onChange={(e) => setTitle(e.target.value)}
          />
          <label htmlFor={notesField} className="visually-hidden">
            {k.cardNotes}
          </label>
          <textarea
            id={notesField}
            rows={2}
            value={notes}
            placeholder={k.cardNotes}
            maxLength={TASK_LIMITS.cardNotesChars}
            onChange={(e) => setNotes(e.target.value)}
          />
          <div className="task-form-actions">
            <button type="button" className="ghost small-button" onClick={close} disabled={busy}>
              {t.common.cancel}
            </button>
            <button type="submit" className="primary small-button" disabled={busy || !title.trim()}>
              {t.common.save}
            </button>
          </div>
        </form>
      </article>
    );
  }

  return (
    <article className={`task-card task-status-${card.status}`}>
      {/* Edit and Delete at the top right, in the middle of the title's first line (design 10.8). */}
      <div className="task-card-head">
        <p className="task-card-title">{card.title}</p>
        <div className="task-card-tools">
          <button
            ref={editButton}
            type="button"
            className="icon-button"
            aria-label={k.editCard(card.title)}
            title={k.editCard(card.title)}
            onClick={() => {
              setTitle(card.title);
              setNotes(card.notes ?? '');
              setEditing(true);
            }}
          >
            <PencilIcon size={14} />
          </button>
          <button
            type="button"
            className="icon-button danger task-card-delete"
            aria-label={k.deleteCard(card.title)}
            title={k.deleteCard(card.title)}
            onClick={onDelete}
          >
            <TrashIcon size={14} />
          </button>
        </div>
      </div>
      {card.notes && <p className="task-card-notes muted small">{card.notes}</p>}
      <p className="task-card-meta muted small">
        {threadTitle ?? k.nobody}
        {card.author.kind === 'agent' && <> · {k.byAgent(card.author.name)}</>}
      </p>
      <div className="task-card-actions">
        <select
          value={card.status}
          aria-label={k.moveCard(card.title)}
          onChange={(e) => void onChange({ status: e.target.value as TaskCardStatus })}
        >
          {TASK_CARD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {k.columns[s]}
            </option>
          ))}
        </select>
        <select
          value={card.threadId ?? ''}
          aria-label={k.assignCard(card.title)}
          onChange={(e) => void onChange({ threadId: e.target.value || null })}
        >
          <option value="">{k.nobody}</option>
          {threads.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      </div>
    </article>
  );
}

/** Sends the threads a message from the user: to all of them, or one. */
function MessageComposer({ threads, onSend }: { threads: ConversationSummary[]; onSend: (text: string, to?: string) => Promise<boolean> }) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [text, setText] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const field = useId();
  return (
    <form
      className="task-composer"
      onSubmit={(e) => {
        e.preventDefault();
        const value = text.trim();
        if (!value || busy) return;
        setBusy(true);
        void onSend(value, to || undefined).then((sent) => {
          setBusy(false);
          if (sent) setText('');
        });
      }}
    >
      <div className="task-composer-to">
        <label htmlFor={`${field}-to`} className="small">
          {k.messageTo}
        </label>
        <select id={`${field}-to`} value={to} onChange={(e) => setTo(e.target.value)}>
          <option value="">{k.toAll}</option>
          {threads.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
      </div>
      <textarea
        rows={2}
        value={text}
        maxLength={TASK_LIMITS.messageChars}
        placeholder={k.messagePlaceholder}
        aria-label={k.messagePlaceholder}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="task-form-actions">
        <button type="submit" className="primary" disabled={busy || !text.trim()}>
          {k.send}
        </button>
      </div>
    </form>
  );
}

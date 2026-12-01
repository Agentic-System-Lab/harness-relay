import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  TASK_CARD_STATUSES,
  TASK_LIMITS,
  type Conversation,
  type ConversationSummary,
  type PlannedThread,
  type ProjectPlan,
  type TaskPartAction,
  type TaskBoard as Board,
  type TaskCard,
  type TaskCardStatus,
  type TaskThread,
} from '../../shared/types';
import { api, projectFilesId } from '../api';
import { useI18n, useT } from '../i18n';
import { hashFor } from '../route';
import { COLUMN_CARDS, DESKTOP, boardCardsHeight, boardColumns, boardProgress, taskThreads } from '../taskGroups';
import { convStatus, relativeTime } from '../util';
import '../taskBoard.css';
import { BoardIcon, FolderIcon, PencilIcon, PlusIcon, TrashIcon } from './icons';
import { FileBrowser } from './FileBrowser';
import { ProjectFolderDialog } from './TaskDialogs';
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
}

/**
 * A task group's board (#/task/<id>, docs/architecture.md "Task groups"): its goal, its threads (the
 * group's chats) with what each one handles and the task messages waiting for it, the cards in their
 * columns, and the messages the threads send each other. The board's data is the server's
 * (`GET /api/groups/:id/task`), looked at again every few seconds; the threads' state is the sidebar's list.
 */
/** The project's folder as the Files panel takes it: its reads go to the project's own routes (`projectFilesId()`). */
function projectConv(id: string, name: string, root: string): Conversation {
  return {
    id: projectFilesId(id),
    title: name,
    createdAt: 0,
    updatedAt: 0,
    agents: [],
    settings: { mode: 'relay', rounds: 1, maxHops: 1, permission: 'read-only', cwd: root },
    messages: [],
    agentState: {},
    worktrees: {},
  };
}

export function TaskBoard({ id, conversations, seen }: Props) {
  const { t, lang } = useI18n();
  const k = t.taskGroup;
  const [board, setBoard] = useState<Board | null | undefined>(undefined);
  const [error, setError] = useState('');
  /** The project's Files panel, and the dialog that sets an older project's folder. */
  const [files, setFiles] = useState(false);
  const [settingRoot, setSettingRoot] = useState(false);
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
          <div className="task-head-top">
            <span className="task-kicker">
              <BoardIcon size={14} /> {k.label}
            </span>
            {/* The whole project's files, every chat's folder in it (only read here). */}
            {board.root && (
              <button
                type="button"
                className="ghost small-button task-files"
                onClick={() => setFiles(true)}
                aria-label={k.filesTitle(board.name)}
              >
                <FolderIcon size={14} /> {k.files}
              </button>
            )}
          </div>
          <div className="page-title-row">
            <h1 ref={titleRef}>{board.name}</h1>
            {progress.total > 0 && <span className="task-progress">{k.progress(progress.done, progress.total)}</span>}
          </div>
          <GoalEditor goal={board.goal} onSave={(goal) => act(() => api.setTaskGroup(id, true, goal))} />
          <p className="task-root muted small">
            {board.root ? (
              <>
                {k.rootLine} <code>{board.root}</code>
              </>
            ) : (
              <>
                {k.noRoot}{' '}
                <button type="button" className="link-button" onClick={() => setSettingRoot(true)}>
                  {k.setRoot}
                </button>
              </>
            )}
          </p>
        </header>
        {files && board.root && <FileBrowser conv={projectConv(id, board.name, board.root)} onClose={() => setFiles(false)} />}
        {settingRoot && <ProjectFolderDialog groupId={id} onClose={() => setSettingRoot(false)} onDone={() => void load()} />}

        {error && (
          <p className="group-error" role="alert">
            {error}
          </p>
        )}

        {board.plan && (
          <PlanCard
            plan={board.plan}
            onStart={(threads) => act(() => api.startProjectPlan(id, threads))}
            onPlan={(ask) => act(() => api.planProject(id, board.plan?.mode ?? 'review', ask))}
            onDismiss={() => act(() => api.dropProjectPlan(id))}
          />
        )}

        <section className="task-section" aria-labelledby={`${id}-board`}>
          <div className="task-section-head">
            <h2 id={`${id}-board`}>{k.board}</h2>
          </div>
          <NewCard threads={threads} onAdd={(card) => act(() => api.addTaskCard(id, card))} />
          <BoardColumns
            cards={boardColumns(board.cards)
              .map((column) => column.cards.map((card) => card.id).join(' '))
              .join('|')}
          >
            {boardColumns(board.cards).map((column) => (
              <section key={column.status} className={`task-column task-status-${column.status}`} aria-label={k.columns[column.status]}>
                <h3>
                  <span className={`task-column-dot task-status-${column.status}`} aria-hidden />
                  {k.columns[column.status]}
                  <span className="group-count">{column.cards.length}</span>
                </h3>
                {column.cards.length ? (
                  <div className="task-column-cards">
                    {column.cards.map((card) => (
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
                    ))}
                  </div>
                ) : (
                  <p className="task-column-empty muted small">{k.emptyColumn}</p>
                )}
              </section>
            ))}
          </BoardColumns>
        </section>

        <section className="task-section" aria-labelledby={`${id}-threads`}>
          <div className="task-section-head task-section-head-action">
            <div>
              <h2 id={`${id}-threads`}>{k.threads}</h2>
              <p className="muted small">{k.threadsHelp}</p>
            </div>
            {/* A new chat that joins the project before its first turn (New chat, with the project on it). */}
            <a className="ghost task-new-chat" href={hashFor({ page: 'new', group: id })} aria-label={k.newChatIn(board.name)}>
              <PlusIcon size={14} /> {k.newChat}
            </a>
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
                  onShare={async (force) => {
                    let r: Extract<TaskPartAction, { kind: 'share' }> | undefined;
                    await act(async () => {
                      r = await api.shareWithProject(c.id, force);
                    });
                    return r;
                  }}
                />
              ))}
            </ul>
          ) : (
            <p className="task-empty">{k.noThreads}</p>
          )}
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
      </div>
    </div>
  );
}

/**
 * The lead member's plan for the project's chats (New project's choice): while it is being made (Stop), as
 * proposed, for the user to pick which chats start (each one's first message unfolds), plan again (with what
 * should change) or set aside, while its chats start, and when it could not be made (why, and Plan again).
 */
function PlanCard({
  plan,
  onStart,
  onPlan,
  onDismiss,
}: {
  plan: ProjectPlan;
  onStart: (threads: PlannedThread[]) => Promise<boolean>;
  onPlan: (ask: string) => Promise<boolean>;
  onDismiss: () => Promise<boolean>;
}) {
  const t = useT();
  const k = t.taskGroup.plan;
  const threads = plan.threads ?? [];
  /** The chats left out (by their index in the plan): the rest start. */
  const [left, setLeft] = useState<ReadonlySet<number>>(new Set());
  const [ask, setAsk] = useState('');
  const [busy, setBusy] = useState(false);
  // A new plan (Plan again) starts with every chat kept.
  useEffect(() => setLeft(new Set()), [plan.at]);
  const run = (f: () => Promise<boolean>) => {
    setBusy(true);
    void f().finally(() => setBusy(false));
  };
  const kept = threads.filter((_, i) => !left.has(i));

  if (plan.state === 'planning' || plan.state === 'starting') {
    return (
      <section className="task-plan working" aria-live="polite">
        <LogoSpinner size={18} />
        <p>{plan.state === 'starting' ? k.starting : plan.mode === 'auto' ? k.planningAuto : k.planning}</p>
        {plan.state === 'planning' && (
          <button type="button" className="ghost small-button" disabled={busy} onClick={() => run(onDismiss)}>
            {k.stop}
          </button>
        )}
      </section>
    );
  }
  const again = (
    <div className="task-plan-again">
      <input value={ask} maxLength={2000} placeholder={k.adjust} aria-label={k.adjust} onChange={(e) => setAsk(e.target.value)} />
      <button
        type="button"
        className="ghost small-button"
        disabled={busy}
        onClick={() => run(() => onPlan(ask.trim()).then((ok) => (setAsk(''), ok)))}
      >
        {k.again}
      </button>
    </div>
  );
  if (plan.state === 'failed') {
    return (
      <section className="task-plan" aria-label={k.title}>
        <h2>{k.title}</h2>
        <p className="group-error" role="alert">
          {k.failed(plan.error ?? '')}
        </p>
        {again}
        <div className="task-plan-actions">
          <button type="button" className="ghost" disabled={busy} onClick={() => run(onDismiss)}>
            {k.dismiss}
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="task-plan" aria-label={k.title}>
      <h2>{k.title}</h2>
      {plan.direction && <p className="task-plan-direction">{plan.direction}</p>}
      <ul className="task-plan-threads">
        {threads.map((th, i) => (
          <li key={`${plan.at}-${i}`} className={left.has(i) ? 'left-out' : undefined}>
            <label className="task-plan-pick">
              <input
                type="checkbox"
                checked={!left.has(i)}
                aria-label={k.keep(th.title)}
                onChange={(e) =>
                  setLeft((was) => {
                    const next = new Set(was);
                    if (e.target.checked) next.delete(i);
                    else next.add(i);
                    return next;
                  })
                }
              />
              <span className="task-plan-title">{th.title}</span>
            </label>
            {th.purpose && <p className="muted small">{th.purpose}</p>}
            <details className="task-plan-message">
              <summary className="small">{k.firstMessage}</summary>
              <p>{th.message}</p>
            </details>
          </li>
        ))}
      </ul>
      {again}
      <div className="task-plan-actions">
        <button type="button" className="ghost" disabled={busy} onClick={() => run(onDismiss)}>
          {k.dismiss}
        </button>
        <button type="button" className="primary" disabled={busy || !kept.length} onClick={() => run(() => onStart(kept))}>
          {k.start(kept.length)}
        </button>
      </div>
    </section>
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
  onShare,
}: {
  conv: ConversationSummary;
  thread: TaskThread | undefined;
  status: ReturnType<typeof convStatus>;
  waiting: number;
  onPurpose: (purpose: string) => Promise<boolean>;
  onReadNow: () => Promise<boolean>;
  /** Its folder shared with the project's (`force`: past what looked like a secret); what became of it. */
  onShare: (force: boolean) => Promise<Extract<TaskPartAction, { kind: 'share' }> | undefined>;
}) {
  const { t } = useI18n();
  const k = t.taskGroup;
  const [editing, setEditing] = useState(false);
  /** What the last share said, under the row. */
  const [shared, setShared] = useState<string | undefined>(undefined);
  const share = async () => {
    setBusy(true);
    let r = await onShare(false);
    // What looked like a secret: shown, and shared only if the user says so.
    if (r?.status === 'refused' && r.reason === 'secret' && confirm(k.shareAnyway(r.detail ?? ''))) r = await onShare(true);
    setBusy(false);
    if (r) setShared(r.status === 'shared' ? k.part.shared(r.files?.length ?? 0) : k.part.notShared[r.reason ?? 'nothing']);
  };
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
      {/* Only while it has something to share (or it is not known yet), and while what the last share said shows. */}
      {thread?.folder && (thread.unshared !== false || shared) && (
        <div className="task-share-row">
          <button type="button" className="ghost small-button" disabled={busy || conv.running} onClick={() => void share()}>
            {k.share}
          </button>
          {shared ? (
            <span className="muted small" role="status">
              {shared}
            </span>
          ) : (
            thread.unshared && <span className="muted small">{k.unshared}</span>
          )}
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

/**
 * The board's columns, side by side, their cards limited to one height for all of them (`boardCardsHeight()`):
 * at most two and a half cards shown on a desktop, one and a half on phones and tablets (`COLUMN_CARDS`),
 * the rest scrolling inside each column, every column that scrolls ending on the same line. The height
 * follows the cards' own (a long title, a card being edited), measured again whenever one changes size.
 * `cards`: every card's id by column, to observe the cards there now.
 */
function BoardColumns({ cards, children }: { cards: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const desktop = matchMedia(DESKTOP);
    const lists = () => [...row.querySelectorAll<HTMLElement>('.task-column-cards')];
    const fit = () => {
      const columns = lists().map((list) =>
        [...list.children].map((c) => ({ top: (c as HTMLElement).offsetTop, height: (c as HTMLElement).offsetHeight })),
      );
      const height = boardCardsHeight(columns, desktop.matches ? COLUMN_CARDS.desktop : COLUMN_CARDS.other);
      for (const list of lists()) list.style.maxHeight = height === undefined ? '' : `${height}px`;
    };
    fit();
    const sizes = new ResizeObserver(fit);
    for (const list of lists()) for (const card of list.children) sizes.observe(card);
    desktop.addEventListener('change', fit);
    return () => {
      sizes.disconnect();
      desktop.removeEventListener('change', fit);
    };
  }, [cards]);
  return (
    <div ref={ref} className="task-columns">
      {children}
    </div>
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

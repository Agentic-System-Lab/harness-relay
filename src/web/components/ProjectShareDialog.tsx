import { useEffect, useMemo, useRef, useState } from 'react';
import {
  GH_MISSING,
  SHARE_FILES_MAX,
  SHARE_FILES_MAX_BYTES,
  SHARE_FILE_MAX_BYTES,
  SHARE_FILE_REFUSED,
  SHARE_MAX_BYTES,
  SHARE_PROJECT_TASKS_MAX,
  type Conversation,
  type ConversationSummary,
  type GH_SIGNED_OUT,
  type ProjectLedgerEntry,
  type ProjectShareFileRef,
  type ProjectShareSections,
  type ShareFileInfo,
  type SharedPage,
  type TaskBoard,
  type WhiteboardView,
} from '../../shared/types';
import {
  defaultProjectShareSections,
  hasProjectShareContent,
  projectLedgerShareable,
  projectMessageShareable,
  projectShareCanCreate,
  projectTaskShareable,
} from '../../shared/projectShare';
import { megabytesOver, shareSize } from '../../shared/share';
import { ApiError, api } from '../api';
import { useI18n } from '../i18n';
import { chosenProjectFileRefs, projectMarkdown, projectShareFileKey } from '../projectShare';
import { buildProjectShare, collectProjectShareFiles } from '../projectSharePage';
import { settingsHref } from '../route';
import { fileSelection, ghProblem, looksSecret, nextFileSelection, stillStreaming } from '../share';
import { ShareTooLargeError } from '../sharePage';
import { CopyButton } from './CopyButton';
import { DialogShell } from './DialogShell';
import { GhHelp } from './GhHelp';
import { useLookupMemberProfile, useMemberAvatars, useMemberProviders } from './MemberAvatar';
import { CopyIcon, ShareIcon } from './icons';

interface Props {
  board: TaskBoard;
  threads: ConversationSummary[];
  ledger: ProjectLedgerEntry[];
  onClose: () => void;
}

type Phase = 'idle' | 'preparing' | 'uploading' | 'done';

interface LinkedProjectFiles {
  refs: ProjectShareFileRef[];
  list: ShareFileInfo[];
  chosen: boolean[];
  error?: string;
  checking?: boolean;
}

const NO_FILES: LinkedProjectFiles = { refs: [], list: [], chosen: [] };

const sameProjectRefs = (a: ProjectShareFileRef[], b: ProjectShareFileRef[]) =>
  a.length === b.length && a.every((r, i) => projectShareFileKey(r) === projectShareFileKey(b[i]!));

/**
 * Share a project as a multi-file secret gist (`index.html` project hub + per-task `task-<n>.html`
 * conversation pages) plus optional linked files in a second secret gist, or copy as Markdown.
 */
export function ProjectShareDialog({ board, threads, ledger, onClose }: Props) {
  const { t, lang } = useI18n();
  const s = t.share;
  const p = s.project;
  const avatarsEnabled = useMemberAvatars();
  const lookupProfile = useLookupMemberProfile();
  const providers = useMemberProviders();

  const activeLedger = useMemo(() => ledger.filter((e) => projectLedgerShareable(e.state)), [ledger]);
  const sharedMessages = useMemo(
    () => board.messages.filter((m) => projectMessageShareable(Boolean(m.held), Boolean(m.text.trim()))),
    [board.messages],
  );
  const threadMeta = useMemo(() => new Map(board.threads.map((th) => [th.id, th])), [board.threads]);

  const [sections, setSections] = useState<ProjectShareSections>(() =>
    defaultProjectShareSections({
      hasTasks: threads.length > 0,
      hasCards: board.cards.length > 0,
      hasMessages: sharedMessages.length > 0,
      hasActiveLedger: activeLedger.length > 0,
    }),
  );

  // Selected task IDs: populated once conversations load (defaults to all non-discovery, non-streaming tasks with messages).
  const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(() => new Set());
  const initializedTasks = useRef(false);

  // Load full Conversation objects + project brief text on mount so we can extract linked files and copy Markdown.
  const [convMap, setConvMap] = useState<Record<string, Conversation>>({});
  const [briefText, setBriefText] = useState<string>('');
  const [whiteboard, setWhiteboard] = useState<WhiteboardView | null>(null);
  const [loadingData, setLoadingData] = useState(true);

  useEffect(() => {
    let alive = true;
    const loadAll = async () => {
      try {
        const [briefRes, wbRes, ...convs] = await Promise.all([
          api.projectBrief(board.groupId).catch(() => ({ brief: '' })),
          api.getWhiteboard('project', board.groupId).catch(() => ({ board: null })),
          ...threads.map((c) => api.getConversation(c.id).catch(() => undefined)),
        ]);
        if (!alive) return;
        setBriefText(briefRes.brief ?? '');
        setWhiteboard(wbRes.board ?? null);
        if (wbRes.board?.pages.some((pg) => !pg.archived)) {
          setSections((prev) => (prev.whiteboard === undefined ? { ...prev, whiteboard: true } : prev));
        }
        const map: Record<string, Conversation> = {};
        for (const conv of convs) {
          if (conv) map[conv.id] = conv;
        }
        setConvMap(map);
        if (!initializedTasks.current) {
          initializedTasks.current = true;
          const initial = new Set<string>();
          for (const c of threads) {
            if (initial.size >= SHARE_PROJECT_TASKS_MAX) break;
            const conv = map[c.id];
            const isDiscovery = (threadMeta.get(c.id)?.role ?? c.taskRole) === 'discovery';
            const streaming = Boolean(c.running) || Boolean(conv && stillStreaming(conv.messages));
            if (!isDiscovery && conv && projectTaskShareable(streaming, conv.messages.length)) initial.add(c.id);
          }
          setSelectedTaskIds(initial);
        }
      } finally {
        if (alive) setLoadingData(false);
      }
    };
    void loadAll();
    return () => {
      alive = false;
    };
  }, [board.groupId, threads.map((c) => `${c.id}:${c.updatedAt}`).join('|')]);

  const orderedSelectedConvs = useMemo(
    () =>
      threads
        .filter((c) => selectedTaskIds.has(c.id))
        .map((c) => convMap[c.id])
        .filter((c): c is Conversation => Boolean(c)),
    [threads, selectedTaskIds, convMap],
  );

  const selectedStreaming = useMemo(
    () =>
      threads.some((c) => {
        if (!selectedTaskIds.has(c.id)) return false;
        const conv = convMap[c.id];
        return Boolean(c.running) || (conv !== undefined && stillStreaming(conv.messages));
      }),
    [threads, selectedTaskIds, convMap],
  );

  // Collect & verify linked files across selected tasks + goal attachments
  const [files, setFiles] = useState<LinkedProjectFiles | null>(null);
  const [recheck, setRecheck] = useState(0);
  const asked = useRef<{ refs: ProjectShareFileRef[]; recheck: number } | undefined>(undefined);
  const requestSeq = useRef(0);

  const selectedKey = useMemo(() => [...selectedTaskIds].sort().join(','), [selectedTaskIds]);

  useEffect(() => {
    if (loadingData || selectedStreaming) return;
    let alive = true;
    const n = ++requestSeq.current;
    setFiles((f) => (f ? { ...f, checking: true } : null));
    const run = async () => {
      const refs = await collectProjectShareFiles({
        board,
        conversations: orderedSelectedConvs,
        includeGoalAttachments: sections.goal,
        hasBriefInline: Boolean(briefText.trim()),
        providers,
        t,
      });
      if (!alive || n !== requestSeq.current) return;
      if (asked.current && asked.current.recheck === recheck && sameProjectRefs(asked.current.refs, refs)) {
        setFiles((f) => (f ? { ...f, checking: false } : NO_FILES));
        return;
      }
      asked.current = { refs, recheck };
      if (!refs.length) {
        setFiles(NO_FILES);
        return;
      }
      setFiles((f) => (f ? { ...f, checking: true } : null));
      try {
        const res = await api.shareProjectFiles(board.groupId, refs, [...selectedTaskIds]);
        if (!alive || n !== requestSeq.current) return;
        setFiles((f) => ({ refs, list: res.files, chosen: nextFileSelection(res.files, f && !f.error ? f : undefined) }));
      } catch (e) {
        if (!alive || n !== requestSeq.current) return;
        setFiles({ ...NO_FILES, error: (e as Error).message });
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [loadingData, selectedStreaming, selectedKey, sections.goal, briefText, recheck, board.groupId]);

  const [phase, setPhase] = useState<Phase>('idle');
  const [progressText, setProgressText] = useState('');
  const [link, setLink] = useState<SharedPage>();
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; tooLarge?: boolean }>();
  const [gh, setGh] = useState<typeof GH_MISSING | typeof GH_SIGNED_OUT>();

  const selection = files ? fileSelection(files.list, files.chosen) : { count: 0, bytes: 0 };
  const hasContent = hasProjectShareContent(sections, selectedTaskIds.size);
  const tasksOverLimit = selectedTaskIds.size > SHARE_PROJECT_TASKS_MAX;
  const canCreate = projectShareCanCreate({
    busy: phase !== 'idle' || loadingData,
    hasContent,
    selectedStreaming,
    filesReady: Boolean(files) && !files?.checking,
    filesOverLimit: selection.over !== undefined,
    tasksOverLimit,
  });

  const creating = useRef(false);
  const canCreateNow = useRef(canCreate);
  canCreateNow.current = canCreate;

  const toggleSection = (key: keyof ProjectShareSections) => setSections((prev) => ({ ...prev, [key]: !prev[key] }));
  const toggleTask = (id: string) =>
    setSelectedTaskIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const toggleFile = (i: number) => setFiles((f) => f && { ...f, chosen: f.chosen.map((v, j) => (j === i ? !v : v)) });

  const shareableThreads = useMemo(
    () =>
      threads.filter((c) => {
        const conv = convMap[c.id];
        const msgCount = conv?.messages.length ?? 0;
        return projectTaskShareable(Boolean(c.running) || Boolean(conv && stillStreaming(conv.messages)), msgCount);
      }),
    [threads, convMap],
  );
  const allTasksSelected = shareableThreads.length > 0 && shareableThreads.every((c) => selectedTaskIds.has(c.id));

  const markdown = () =>
    projectMarkdown({
      board,
      threads,
      conversations: orderedSelectedConvs,
      ledger,
      sections,
      briefText,
      whiteboard,
      t,
    });

  const create = async () => {
    if (creating.current || !canCreateNow.current) return;
    creating.current = true;
    setError(undefined);
    setGh(undefined);
    setNotes([]);
    setPhase('preparing');
    setProgressText(orderedSelectedConvs.length ? p.preparingTask(0, orderedSelectedConvs.length) : p.preparingHub);
    try {
      const take = files && !files.error ? chosenProjectFileRefs(files.refs, files.list, files.chosen) : [];
      const built = await buildProjectShare({
        board,
        threads,
        selectedConversations: orderedSelectedConvs,
        allConversations: convMap,
        ledger,
        sections,
        briefText,
        whiteboard,
        files: take,
        providers,
        avatarsEnabled,
        lookupProfile,
        t,
        lang,
        onProgress: (done, total) => setProgressText(p.preparingTask(done, total)),
      });
      const said: string[] = [];
      if (built.pages.length > 0) said.push(p.tasksIncluded(built.pages.length));
      if (built.shrunk) said.push(s.shrunk(shareSize(SHARE_MAX_BYTES)));
      if (built.dropped > 0) said.push(s.dropped(built.dropped, shareSize(SHARE_MAX_BYTES)));
      setNotes(said);
      setPhase('uploading');
      setProgressText(p.uploading);
      const shared = await api.shareProject(board.groupId, {
        indexHtml: built.indexHtml,
        pages: built.pages,
        files: take,
        taskIds: orderedSelectedConvs.map((c) => c.id),
      });
      if (shared.files) setNotes([...said, s.files.included(shared.files)]);
      setLink(shared);
      setPhase('done');
    } catch (e) {
      const problem = ghProblem(e);
      if (problem) setGh(problem);
      else
        setError(
          e instanceof ShareTooLargeError
            ? { message: s.tooLarge(megabytesOver(e.bytes), shareSize(SHARE_MAX_BYTES)), tooLarge: true }
            : { message: (e as Error).message },
        );
      if (e instanceof ApiError && e.code === SHARE_FILE_REFUSED) setRecheck((n) => n + 1);
      setPhase('idle');
    } finally {
      creating.current = false;
    }
  };

  const busy = phase === 'preparing' || phase === 'uploading';
  const showFiles = files === null ? !loadingData && !selectedStreaming : files.error || files.list.length > 0 || files.checking;

  return (
    <DialogShell
      title={p.title}
      className="share-dialog project-share-dialog"
      onClose={onClose}
      footer={(close) =>
        link ? (
          <>
            <a className="ghost" href={settingsHref('shares')}>
              {s.manage}
            </a>
            <CopyButton
              className="primary relay-dialog-primary share-action"
              label={s.copyLink}
              icon={<CopyIcon size={15} />}
              text={() => link.url}
            />
          </>
        ) : (
          <>
            <button type="button" className="ghost" onClick={close}>
              {t.common.cancel}
            </button>
            <button type="button" className="primary relay-dialog-primary share-action" disabled={!canCreate} onClick={() => void create()}>
              <ShareIcon size={15} />
              <span>{busy ? progressText || s.creating : s.create}</span>
            </button>
          </>
        )
      }
    >
      <p className="relay-dialog-intro">{p.intro}</p>

      {link ? (
        <div className="dialog-result share-result" role="status">
          <p className="dialog-result-title">{s.created}</p>
          <div className="share-link-row">
            <input readOnly value={link.url} aria-label={s.linkHeading} onFocus={(e) => e.currentTarget.select()} />
            <a className="ghost small-button share-action" href={link.url} target="_blank" rel="noopener noreferrer">
              {s.open}
            </a>
          </div>
          <p className="muted small">
            <a href={link.gistUrl} target="_blank" rel="noopener noreferrer">
              {s.viewGist}
            </a>
          </p>
        </div>
      ) : (
        <>
          <fieldset className="project-share-sections" disabled={busy}>
            <legend>{p.sectionsHeading}</legend>
            <label className="check-row">
              <input type="checkbox" checked={sections.goal} onChange={() => toggleSection('goal')} />
              <span>{p.sectionGoal}</span>
            </label>
            {threads.length > 0 && (
              <label className="check-row">
                <input type="checkbox" checked={sections.map} onChange={() => toggleSection('map')} />
                <span>{p.sectionMap}</span>
              </label>
            )}
            {whiteboard && whiteboard.pages.some((pg) => !pg.archived) && (
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(sections.whiteboard)}
                  onChange={() => setSections((prev) => ({ ...prev, whiteboard: !prev.whiteboard }))}
                />
                <span>
                  {p.sectionWhiteboard} <span className="muted small">({whiteboard.pages.filter((pg) => !pg.archived).length})</span>
                </span>
              </label>
            )}
            {board.cards.length > 0 && (
              <label className="check-row">
                <input type="checkbox" checked={sections.board} onChange={() => toggleSection('board')} />
                <span>
                  {p.sectionBoard} <span className="muted small">({board.cards.length})</span>
                </span>
              </label>
            )}
            {sharedMessages.length > 0 && (
              <label className="check-row">
                <input type="checkbox" checked={sections.messages} onChange={() => toggleSection('messages')} />
                <span>
                  {p.sectionMessages} <span className="muted small">({sharedMessages.length})</span>
                </span>
              </label>
            )}
            {activeLedger.length > 0 && (
              <label className="check-row">
                <input type="checkbox" checked={sections.ledger} onChange={() => toggleSection('ledger')} />
                <span>
                  {p.sectionLedger} <span className="muted small">({activeLedger.length})</span>
                </span>
              </label>
            )}
          </fieldset>

          {threads.length > 0 && (
            <section className="project-share-tasks" aria-label={p.tasksHeading}>
              <div className="project-share-tasks-head">
                <strong>{p.tasksHeading}</strong>
                {shareableThreads.length > 1 && (
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={busy}
                    onClick={() =>
                      setSelectedTaskIds(
                        allTasksSelected ? new Set() : new Set(shareableThreads.slice(0, SHARE_PROJECT_TASKS_MAX).map((c) => c.id)),
                      )
                    }
                  >
                    {allTasksSelected ? p.deselectAllTasks : p.selectAllTasks}
                  </button>
                )}
              </div>
              <p className="muted small">{p.tasksHint}</p>
              <ul className="share-file-list">
                {threads.map((c) => {
                  const conv = convMap[c.id];
                  const msgCount = conv?.messages.length ?? 0;
                  const streaming = Boolean(c.running) || Boolean(conv && stillStreaming(conv.messages));
                  const empty = !loadingData && msgCount === 0;
                  const shareable = !loadingData && projectTaskShareable(streaming, msgCount);
                  const isDiscovery = (threadMeta.get(c.id)?.role ?? c.taskRole) === 'discovery';
                  const checked = selectedTaskIds.has(c.id);
                  const atTaskCap = !checked && selectedTaskIds.size >= SHARE_PROJECT_TASKS_MAX;
                  return (
                    <li key={c.id} className={`share-file${!shareable ? ' blocked' : ''}`}>
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={busy || loadingData || (!checked && !shareable) || atTaskCap}
                          onChange={() => toggleTask(c.id)}
                        />
                        <span className="share-file-text">
                          <span className="share-file-name">
                            {c.title} {isDiscovery && <span className="badge">{p.taskDiscovery}</span>}
                          </span>
                          {streaming && <span className="small warn-text">{p.taskStreaming}</span>}
                          {!streaming && empty && <span className="muted small">{p.taskEmpty}</span>}
                        </span>
                        <span className="muted small share-file-size">{loadingData ? '…' : p.taskMessagesCount(msgCount)}</span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {(tasksOverLimit || shareableThreads.length > SHARE_PROJECT_TASKS_MAX) && (
                <p className="muted small">{p.tasksLimit(SHARE_PROJECT_TASKS_MAX)}</p>
              )}
            </section>
          )}
        </>
      )}

      {showFiles && (
        <section className="share-files" aria-label={s.files.heading}>
          <strong>{s.files.heading}</strong>
          {files === null || (files.checking && !files.list.length) ? (
            <p className="muted small">{s.files.checking}</p>
          ) : files.error ? (
            <p className="error-line">{s.files.checkFailed(files.error)}</p>
          ) : (
            <>
              <p className="small share-files-warning">{s.files.warning}</p>
              <p className="muted small">
                {s.files.hint(shareSize(SHARE_FILE_MAX_BYTES), shareSize(SHARE_FILES_MAX_BYTES), SHARE_FILES_MAX)}
              </p>
              <ul className="share-file-list">
                {files.list.map((f, i) => (
                  <li key={`${f.path}\n${f.refs[0]}`} className={`share-file ${f.problem ? 'blocked' : ''}`}>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={!f.problem && Boolean(files.chosen[i])}
                        disabled={Boolean(f.problem) || phase !== 'idle' || Boolean(link) || files.checking}
                        onChange={() => toggleFile(i)}
                      />
                      <span className="share-file-text">
                        <span className="share-file-name">{f.name}</span>
                        {f.path !== f.name && <span className="muted small share-file-path">{f.path}</span>}
                        {!f.problem && looksSecret(f.name) && <span className="small warn-text">{s.files.secret}</span>}
                      </span>
                      <span className={`small share-file-size ${f.problem ? 'warn-text' : 'muted'}`}>
                        {f.problem === 'too-large'
                          ? s.files.tooLarge(shareSize(SHARE_FILE_MAX_BYTES))
                          : f.problem
                            ? s.files.problem[f.problem]
                            : shareSize(f.size ?? 0)}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
              <p className={selection.over ? 'error-line' : 'muted small'}>
                {files.checking
                  ? s.files.checking
                  : selection.over === 'count'
                    ? s.files.overCount(SHARE_FILES_MAX)
                    : selection.over === 'bytes'
                      ? s.files.overBytes(shareSize(SHARE_FILES_MAX_BYTES))
                      : selection.count
                        ? s.files.chosen(selection.count, shareSize(selection.bytes))
                        : s.files.none}
              </p>
            </>
          )}
        </section>
      )}

      {notes.map((n) => (
        <p key={n} className="muted small">
          {n}
        </p>
      ))}
      {!hasContent && !link && <p className="muted small">{p.nothingSelected}</p>}
      {selectedStreaming && phase === 'idle' && !link && <p className="warn-text small">{p.streamingBlocked}</p>}

      {gh && (
        <div className="share-gh">
          <p>{gh === GH_MISSING ? s.installFirst : s.signInFirst}</p>
          <GhHelp problem={gh} retry={s.gh.retryLink} onSignedIn={() => canCreateNow.current && void create()} onNavigate={onClose} />
        </div>
      )}
      {error &&
        (error.tooLarge ? (
          <p className="error-line" role="alert">
            {error.message}
          </p>
        ) : (
          <div className="dialog-failure" role="alert">
            <p>{s.failed}</p>
            <button type="button" className="ghost small-button" disabled={!canCreate} onClick={() => void create()}>
              {t.dialogs.retry}
            </button>
            <details className="dialog-details">
              <summary>{t.dialogs.details}</summary>
              <pre>{error.message}</pre>
            </details>
          </div>
        ))}

      {!link && (
        <p className="share-text-only">
          <span className="muted small">{s.copyHint}</span>
          <CopyButton
            className="ghost small-button share-action"
            label={s.copy}
            icon={<CopyIcon size={15} />}
            text={markdown}
            disabled={loadingData || !hasContent}
          />
        </p>
      )}
      {!link && (
        <details className="dialog-details">
          <summary>{t.dialogs.details}</summary>
          <p>{p.linkHint}</p>
        </details>
      )}
    </DialogShell>
  );
}

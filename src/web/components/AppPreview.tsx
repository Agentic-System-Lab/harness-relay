import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FILE_CHANGED,
  PREVIEW_NO_RECIPE,
  PREVIEW_REMOTE_DOMAIN,
  type AgentConfig,
  type AppPreviewRequest,
  type AppPreviewSession,
  type ChatMessage,
  type Conversation,
  type FileListing,
  type FilePreview,
  type Permission,
  type PreviewDockerView,
  type PreviewStartProgress,
} from '../../shared/types';
import { api, ApiError, type AttachmentUpload } from '../api';
import {
  NO_TERMINAL,
  PREVIEW_STEPS,
  locatePreviewFolder,
  nextTerminalState,
  openPreviewTab,
  pickPreviewEditFile,
  previewAcceptsSelectMessage,
  previewAnnotationDraft,
  previewEditDraft,
  previewErrorDraft,
  previewFrameError,
  previewFrameSelect,
  previewShowsEditTab,
  previewShowsProblemsBar,
  previewStartPercent,
  previewStep,
  recordPreviewError,
  replyTouchesPreviewFolder,
  safePreviewSession,
  startsByItself,
  terminalTail,
  type PreviewSelection,
  type PreviewStep,
  type TerminalState,
} from '../appPreview';
import { dialogsHeld, dialogsOpen, STILL_WORKING_MS } from '../dialogs';
import { editorText, isDirty, isSaveKey } from '../fileEdit';
import { codeLanguage, joinPath, lineCount, parentPath } from '../files';
import { useI18n } from '../i18n';
import { settingsHref } from '../route';
import { siteDocUrl } from '../siteDocs';
import { isAppWindow } from '../update';
import { insertTranscript } from '../voice';
import { annotateEscapeAction, annotationScreenshotUpload, type WidgetRegionSelection } from '../widget';
import { CodeView } from './CodeView';
import { CopyButton } from './CopyButton';
import { Deferred, lazyPart } from './Deferred';
import { MemberTagPicker } from './HtmlWidget';
import { useDialog } from './useDialog';
import { PreviewDockerDialog } from './PreviewDockerDialog';
import { PanelDivider } from './PanelDivider';
import { useAfter } from './useAfter';
import { VoiceButton } from './VoiceInput';
import '../dialogs.css';
import '../generativeUi.css';

// The publish dialog comes only when the user opens it.
const PublishDialog = lazyPart(() => import('./PublishDialog').then((m) => m.PublishDialog));
import { ChevronIcon, ExternalIcon } from './icons';
import { DialogClose } from './DialogShell';
import { Loading } from './Loading';

// xterm.js comes only with a container preview's terminal.
const PreviewTerminal = lazyPart(() => import('./PreviewTerminal').then((m) => m.PreviewTerminal));

export function AppPreview({
  convId,
  target,
  agents = [],
  latestFinishedReply,
  worktrees,
  permission,
  collapsed = false,
  onCollapse,
  onResize,
  onClose,
  onFeedback,
  onSendMessage,
}: {
  convId: string;
  target: PreviewSelection;
  agents?: readonly AgentConfig[];
  /** Newest finished agent reply in this chat: refreshes the open preview when its folder changed. */
  latestFinishedReply?: ChatMessage;
  worktrees?: Conversation['worktrees'];
  permission?: Permission;
  /** Hidden: from the chat's header, or on a phone while the user edits a report. It keeps running. */
  collapsed?: boolean;
  onCollapse?: (hidden: boolean) => void;
  /** The divider was moved: a width (`final` once the drag ends, to keep it), or undefined for the default one. */
  onResize?: (width: number | undefined, final: boolean) => void;
  onClose: () => void;
  /** Absent when opened from a project board where there is no chat composer or team to send feedback to. */
  onFeedback?: (text: string) => void;
  onSendMessage?: (text: string, attachments?: AttachmentUpload[]) => Promise<boolean>;
}) {
  const { t, lang } = useI18n();
  const p = t.appPreview;
  const g = t.generativeUi;
  const remoteDocsUrl = siteDocUrl(lang, 'remotePreview');
  const panel = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const annotInputRef = useRef<HTMLInputElement>(null);
  const agentsRef = useRef(agents);
  agentsRef.current = agents;
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 1100px)').matches);
  // Hidden, it keeps the frame and its backend state (on a phone, while the user edits a report).
  const hidden = collapsed;
  useDialog(panel, onClose, narrow && !hidden);
  useEffect(() => {
    const media = matchMedia('(max-width: 1100px)');
    const changed = () => setNarrow(media.matches);
    media.addEventListener('change', changed);
    // Opened by Relay itself while the user may be typing: the focus stays where it is.
    if (!media.matches && !target.auto) panel.current?.focus();
    return () => media.removeEventListener('change', changed);
  }, []);

  const [mode, setMode] = useState<AppPreviewRequest['mode']>();
  const [folder, setFolder] = useState(target.folder);
  const [entry, setEntry] = useState(target.request.entry);
  const pinnedFolder = useRef(target.folder);
  const [docker, setDocker] = useState<PreviewDockerView>();
  const [setupOpen, setSetupOpen] = useState(false);
  const [session, setSession] = useState<AppPreviewSession>();
  const [phase, setPhase] = useState<'idle' | 'starting' | 'stopping' | 'stopped'>(target.autoStart === false ? 'idle' : 'starting');
  const [loaded, setLoaded] = useState(false);
  /** Why the preview did not start, and the step it was at then (design §11.3); `notice`: anything else that failed. */
  const [failure, setFailure] = useState('');
  const [failedAt, setFailedAt] = useState<PreviewStep>();
  const [notice, setNotice] = useState('');
  /** The start is asked for (the folder looked at, Docker ready): an npm project builds then. */
  const [launching, setLaunching] = useState(false);
  const [startProgress, setStartProgress] = useState<PreviewStartProgress | undefined>(undefined);
  const [noRecipe, setNoRecipe] = useState(false);
  const [remoteDomainNeeded, setRemoteDomainNeeded] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const pending = useRef<AbortController | null>(null);
  /** Looking the target up for a preview that waits for Start preview. */
  const looking = useRef<AbortController | null>(null);
  const active = useRef<AppPreviewSession | undefined>(undefined);
  // What it runs from and its buttons fold away while it runs: the page gets the room.
  const [detailsOpen, setDetailsOpen] = useState(false);
  /** Opened by Relay itself, it waits for Start preview (see `startsByItself`). */
  const [held, setHeld] = useState(target.autoStart === false);
  // A container preview: its terminal, its page once it serves one, and the command it runs.
  const [term, setTerm] = useState<TerminalState>(NO_TERMINAL);
  const [view, setView] = useState<'page' | 'terminal' | 'edit'>('page');
  const [framed, setFramed] = useState(false);
  const [commandLine, setCommandLine] = useState('');
  const [running, setRunning] = useState(false);
  const terminalOutput = useRef('');
  const [publishing, setPublishing] = useState(false);
  /** The page just opened: said for a moment (design §8.8, success in place). */
  const [openedNow, setOpenedNow] = useState(false);

  // Pinpoint region/element selection & @Member tagging state.
  const defaultTagged = () => (target.agentName && agentsRef.current.some((a) => a.name === target.agentName) ? [target.agentName] : []);
  const [annotating, setAnnotating] = useState(false);
  const annotatingRef = useRef(false);
  annotatingRef.current = annotating;
  const [selection, setSelection] = useState<WidgetRegionSelection | null>(null);
  const [annotNote, setAnnotNote] = useState('');
  const annotNoteRef = useRef(annotNote);
  annotNoteRef.current = annotNote;
  const [annotVoiceError, setAnnotVoiceError] = useState('');
  const [taggedMembers, setTaggedMembers] = useState<string[]>(defaultTagged);
  const [sendingTag, setSendingTag] = useState(false);

  // Live file editor state (backed by the safe Files API for the preview folder).
  const [editPlace, setEditPlace] = useState<{ root: string; dir: string } | null | undefined>(undefined);
  const [editSubdir, setEditSubdir] = useState('');
  const [editListing, setEditListing] = useState<FileListing | null>(null);
  const [editFile, setEditFile] = useState<string | undefined>(undefined);
  const [filePreview, setFilePreview] = useState<FilePreview | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editLoading, setEditLoading] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const [editProblem, setEditProblem] = useState<{ changed: boolean; message: string } | null>(null);
  const [editSavedNow, setEditSavedNow] = useState(false);
  const [editTouched, setEditTouched] = useState(false);
  const [editNote, setEditNote] = useState('');
  const [editReloadSeq, setEditReloadSeq] = useState(0);
  /** Files changed while a container preview runs below full access: wait for user's Rebuild click. */
  const [needsRebuild, setNeedsRebuild] = useState(false);
  /** The user just sent a region tag or manual edit from this open preview: refresh when the member finishes. */
  const pendingMemberUpdate = useRef(false);
  /** Last finished reply ID already processed by this open preview panel. */
  const seenReplyId = useRef<string | undefined>(latestFinishedReply?.id);

  // A new preview, or none: the dialog was for the one before.
  useEffect(() => setPublishing(false), [session]);

  const hasChat = Boolean(onFeedback || onSendMessage);

  useLayoutEffect(() => {
    if (!session) return;
    const listen = (event: MessageEvent) => {
      const error = previewFrameError(event, frame.current?.contentWindow, session.origin);
      if (error) {
        setProblems((old) => recordPreviewError(old, error));
        void api.appPreviewConsoleError(convId, session.id, error).catch(() => {});
        return;
      }
      if (!previewAcceptsSelectMessage(hasChat, annotatingRef.current)) return;
      const picked = previewFrameSelect(event, frame.current?.contentWindow, session.origin);
      if (picked) {
        setSelection(picked);
        setAnnotVoiceError('');
        setTimeout(() => annotInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, [convId, hasChat, session]);

  const change = async (start: boolean, quiet = false, stayInEdit = false) => {
    if (start && pending.current) return;
    if (start && !quiet) setHeld(false);
    looking.current?.abort();
    pending.current?.abort();
    const operation = new AbortController();
    pending.current = operation;
    setPhase(start ? 'starting' : 'stopping');
    setFailure('');
    setFailedAt(undefined);
    setNotice('');
    setNoRecipe(false);
    setRemoteDomainNeeded(false);
    setLaunching(false);
    setStartProgress(undefined);
    if (start) setNeedsRebuild(false);
    /** The mode found, whether the start was asked for, and the latest server progress: the step a failure happened at. */
    let found: AppPreviewRequest['mode'] | undefined;
    let launched = false;
    let latestProgress: PreviewStartProgress | undefined;
    try {
      let request: AppPreviewRequest | undefined;
      if (start) {
        const selection = { ...target.request, expectedFolder: pinnedFolder.current };
        if (selection.messageId && pinnedFolder.current !== undefined) selection.folder = pinnedFolder.current;
        const resolved = await api.appPreviewTarget(convId, selection, operation.signal);
        if (operation.signal.aborted) return;
        pinnedFolder.current = resolved.folder;
        setFolder(resolved.folder);
        setEntry(resolved.entry);
        setMode(resolved.mode);
        found = resolved.mode;
        // Opened or auto-refreshed by Relay itself, it may have found another way to run (a Dockerfile
        // added since): what may not start by itself waits for the user instead of running a build.
        const effectivePerm = permission ?? target.permission ?? 'read-only';
        if (quiet && !startsByItself(resolved.mode, effectivePerm)) {
          if (active.current) setNeedsRebuild(true);
          else setHeld(true);
          setPhase('idle');
          return;
        }
        if (resolved.mode !== 'static') {
          const status = await api.previewDocker(operation.signal);
          if (operation.signal.aborted) return;
          if (status.state !== 'ready') {
            setDocker(status);
            // Opened by Relay itself: the dialog waits for the user's Set up Docker.
            setSetupOpen(!quiet);
            setPhase('idle');
            return;
          }
        }
        setDocker(undefined);
        setSetupOpen(false);
        request = { ...selection, entry: resolved.entry, mode: resolved.mode, expectedFolder: resolved.folder };
        if (request.messageId) request.folder = resolved.folder;
      }
      if (active.current) {
        await api.stopAppPreview(convId, active.current.id);
        if (operation.signal.aborted) return;
        active.current = undefined;
        setSession(undefined);
      }
      if (request) {
        setProblems([]);
        setLoaded(false);
        setTerm(NO_TERMINAL);
        if (!stayInEdit) setView(request.mode === 'container' ? 'terminal' : 'page');
        setFramed(false);
        setCommandLine('');
        terminalOutput.current = '';
        launched = true;
        setLaunching(true);
        const next = await api.startAppPreview(convId, request, operation.signal, (progress) => {
          if (operation.signal.aborted) return;
          latestProgress = progress;
          setStartProgress(progress);
        });
        if (operation.signal.aborted || !safePreviewSession(next, location.origin)) {
          if (next.id) await api.stopAppPreview(convId, next.id);
          if (!operation.signal.aborted) throw new Error(p.invalid);
          return;
        }
        active.current = next;
        setSession(next);
      }
      setPhase(start ? 'idle' : 'stopped');
    } catch (error) {
      if (!operation.signal.aborted) {
        const message = (error as Error).message.slice(0, 4000);
        if (start) {
          setFailure(message);
          setFailedAt(
            previewStep({
              starting: true,
              launching: launched,
              mode: found,
              progress: latestProgress,
              session: false,
              container: false,
              loaded: false,
            }),
          );
        } else setNotice(message);
        setNoRecipe(error instanceof ApiError && error.code === PREVIEW_NO_RECIPE);
        setRemoteDomainNeeded(error instanceof ApiError && error.code === PREVIEW_REMOTE_DOMAIN);
        setPhase('idle');
      }
    } finally {
      if (pending.current === operation) {
        pending.current = null;
        setLaunching(false);
        setStartProgress(undefined);
      }
    }
  };

  /** Where a preview that waits for Start preview would run from, and how. */
  const look = async () => {
    looking.current?.abort();
    const operation = new AbortController();
    looking.current = operation;
    setPhase('idle');
    try {
      const resolved = await api.appPreviewTarget(convId, { ...target.request, expectedFolder: pinnedFolder.current }, operation.signal);
      if (operation.signal.aborted) return;
      pinnedFolder.current = resolved.folder;
      setFolder(resolved.folder);
      setEntry(resolved.entry);
      setMode(resolved.mode);
    } catch (error) {
      if (!operation.signal.aborted) {
        setFailure((error as Error).message.slice(0, 4000));
        setFailedAt('prepare');
        setNoRecipe(error instanceof ApiError && error.code === PREVIEW_NO_RECIPE);
        setRemoteDomainNeeded(error instanceof ApiError && error.code === PREVIEW_REMOTE_DOMAIN);
      }
    } finally {
      if (looking.current === operation) looking.current = null;
    }
  };

  // Reopening the same reply is a fresh preview. StrictMode cancels the first target lookup
  // before it can create a session. An aborted start that still returns is deleted by its own ID.
  const startSelected = useRef(change);
  startSelected.current = change;
  const lookSelected = useRef(look);
  lookSelected.current = look;
  useEffect(() => {
    pinnedFolder.current = target.folder;
    setFolder(target.folder);
    setEntry(target.request.entry);
    setMode(undefined);
    setStartProgress(undefined);
    setDocker(undefined);
    setSetupOpen(false);
    setSession(undefined);
    setDetailsOpen(false);
    setHeld(target.autoStart === false);
    setView('page');
    setAnnotating(false);
    setSelection(null);
    setAnnotNote('');
    setTaggedMembers(defaultTagged());
    setEditPlace(undefined);
    setEditSubdir('');
    setEditListing(null);
    setEditFile(undefined);
    setFilePreview(null);
    setEditDraft('');
    setEditProblem(null);
    setEditSavedNow(false);
    setEditTouched(false);
    setEditNote('');
    setNeedsRebuild(false);
    pendingMemberUpdate.current = false;
    seenReplyId.current = latestFinishedReply?.id;
    if (target.autoStart === false) void lookSelected.current();
    else void startSelected.current(true, target.auto);
    const release = () => {
      looking.current?.abort();
      looking.current = null;
      pending.current?.abort();
      pending.current = null;
      const owned = active.current;
      active.current = undefined;
      if (owned) void api.stopAppPreview(convId, owned.id).catch(() => {});
    };
    const leave = () => {
      release();
      setSession(undefined);
      setSetupOpen(false);
      setPhase('stopped');
    };
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      release();
    };
  }, [convId, target]);

  // The page opens once the app serves one: the first time in a frame (its one-time ticket), later
  // runs by reloading that frame, once it has loaded the page. A frame just made still holds a blank
  // document of this page's origin: a message for the preview's would not reach it (and the browser
  // says so), nor is there anything to reload yet.
  const pageSeen = useRef(false);
  const frameLoaded = useRef(false);
  frameLoaded.current = loaded;
  useEffect(() => {
    pageSeen.current = false;
  }, [session]);
  useEffect(() => {
    if (!session?.terminal || !term.page) return;
    if (!pageSeen.current) {
      setFramed(true);
      setView('page');
    } else if (frameLoaded.current) frame.current?.contentWindow?.postMessage('relay-preview-reload', session.origin);
    pageSeen.current = true;
  }, [term.page, session]);
  useEffect(() => {
    if (term.command !== undefined && term.phase === 'running') setCommandLine(term.command);
  }, [term.command, term.phase]);

  const runAgain = async (command?: string) => {
    if (!session) return;
    setRunning(true);
    try {
      await api.appPreviewRun(convId, session.id, command);
      setView('terminal');
    } catch (error) {
      setNotice((error as Error).message.slice(0, 4000));
    } finally {
      setRunning(false);
    }
  };

  const busy = phase === 'starting' || phase === 'stopping';
  const container = Boolean(session?.terminal);
  const broken = container && (term.phase === 'failed' || (term.phase === 'exited' && term.code !== 0));
  const issues = [remoteDomainNeeded ? '' : failure, notice, ...problems, ...(broken ? [terminalTail(terminalOutput.current)] : [])].filter(
    Boolean,
  );
  const showEditTab = previewShowsEditTab(hasChat, Boolean(folder));
  const showViews = container || showEditTab;
  const showPage = view === 'page' && (!container || framed);
  const showEdit = showEditTab && view === 'edit';
  const canAnnotate = hasChat && Boolean(session) && !busy && loaded && (!container || term.page);

  // Sync host-toggled element/region annotation mode into the app preview iframe (origin-pinned).
  const postAnnotate = (activeFlag: boolean, clearFlag: boolean) => {
    if (!session || !loaded) return;
    frame.current?.contentWindow?.postMessage({ type: 'relay-preview-annotate', active: activeFlag, clear: clearFlag }, session.origin);
  };
  useEffect(() => {
    if (!session || !loaded) return;
    postAnnotate(annotating && showPage, !annotating || !showPage);
  }, [annotating, showPage, loaded, session]);

  const stopAnnotating = () => {
    setAnnotating(false);
    setSelection(null);
    setAnnotNote('');
    setAnnotVoiceError('');
    postAnnotate(false, true);
  };

  const resetSelection = () => {
    setSelection(null);
    setAnnotNote('');
    setAnnotVoiceError('');
    postAnnotate(true, true);
  };

  const toggleAnnotating = () => {
    if (annotating) {
      stopAnnotating();
      return;
    }
    setView('page');
    setSelection(null);
    setAnnotNote('');
    setAnnotVoiceError('');
    setTaggedMembers(defaultTagged());
    setAnnotating(true);
    postAnnotate(true, true);
  };

  // Esc exits region selection mode first without closing the preview dialog, yielding to IME, dialogs above, or voice recording.
  useEffect(() => {
    if (!annotating) return;
    const below = dialogsOpen();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (
        annotateEscapeAction({
          isComposing: e.isComposing || e.keyCode === 229,
          dialogsAbove: dialogsOpen() > below,
          voiceRecording: dialogsHeld() > 0,
        }) === 'ignore'
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      stopAnnotating();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [annotating, session, loaded]);

  const toggleMember = (name: string) => {
    setTaggedMembers((prev) => (prev.includes(name) ? prev.filter((m) => m !== name) : [...prev, name]));
  };

  const insertAnnotVoice = (spoken: string) => {
    setAnnotVoiceError('');
    const el = annotInputRef.current;
    const current = annotNoteRef.current;
    const start = el ? (el.selectionStart ?? current.length) : current.length;
    const end = el ? (el.selectionEnd ?? start) : start;
    const next = insertTranscript(current, start, end, spoken);
    setAnnotNote(next.text);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  const deliverToMembers = async (text: string, attachments?: AttachmentUpload[]): Promise<boolean> => {
    if (onSendMessage) {
      setSendingTag(true);
      try {
        return await onSendMessage(text, attachments);
      } finally {
        setSendingTag(false);
      }
    }
    if (!onFeedback) return false;
    onFeedback(text);
    return true;
  };

  const submitAnnotation = async () => {
    if (!selection || sendingTag) return;
    const where = folder || target.request.folder || '.';
    const text = previewAnnotationDraft({
      folder: where,
      entry,
      selection,
      note: annotNote,
      members: taggedMembers,
      defaultPrompt: p.annotateDefaultPrompt,
    });
    const shot = annotationScreenshotUpload(selection.screenshot);
    const ok = await deliverToMembers(text, shot ? [shot] : []);
    if (ok) {
      pendingMemberUpdate.current = true;
      stopAnnotating();
      if (narrow) onCollapse?.(true);
    }
  };

  // Reset file-editor target whenever the previewed folder changes.
  useEffect(() => {
    setEditPlace(undefined);
    setEditSubdir('');
    setEditListing(null);
    setEditFile(undefined);
    setFilePreview(null);
    setEditDraft('');
    setEditProblem(null);
    setEditSavedNow(false);
    setEditTouched(false);
  }, [convId, folder]);

  // Resolve the preview folder inside the conversation's FileRoots when Edit view is opened,
  // matching both raw roots and canonicalized realpaths (e.g. macOS /tmp -> /private/tmp).
  useEffect(() => {
    if (!showEditTab || view !== 'edit' || !folder || editPlace !== undefined) return;
    let live = true;
    setEditLoading(true);
    setEditProblem(null);
    void (async () => {
      try {
        const initialRoot = target.request.root || 'cwd';
        const listing = await api.listFiles(convId, initialRoot, '');
        if (!live) return;
        let found = locatePreviewFolder(listing.roots, folder, { root: listing.root, path: listing.canonicalRoot });
        if (!found && listing.roots.length > 1) {
          for (const root of listing.roots) {
            if (root.id === listing.root) continue;
            try {
              const other = await api.listFiles(convId, root.id, '');
              if (!live) return;
              found = locatePreviewFolder(listing.roots, folder, { root: other.root, path: other.canonicalRoot });
              if (found) break;
            } catch {
              /* try next root */
            }
          }
        }
        if (live) setEditPlace(found ?? null);
      } catch (e) {
        if (!live) return;
        setEditProblem({ changed: false, message: (e as Error).message });
        setEditPlace(null);
      } finally {
        if (live) setEditLoading(false);
      }
    })();
    return () => {
      live = false;
    };
  }, [showEditTab, view, convId, folder, editPlace, target.request.root]);

  // List the current subfolder inside the preview folder.
  useEffect(() => {
    if (!showEditTab || view !== 'edit' || !editPlace) return;
    let live = true;
    const dir = joinPath(editPlace.dir, editSubdir);
    setEditLoading(true);
    setEditProblem(null);
    api
      .listFiles(convId, editPlace.root, dir)
      .then((listing) => {
        if (!live) return;
        setEditListing(listing);
        setEditFile((cur) => {
          if (cur && listing.entries.some((e) => e.kind === 'file' && e.name === cur)) return cur;
          return pickPreviewEditFile(listing.entries, editSubdir === '' ? entry : undefined);
        });
      })
      .catch((e: Error) => {
        if (!live) return;
        setEditListing(null);
        setEditProblem({ changed: false, message: e.message });
      })
      .finally(() => {
        if (live) setEditLoading(false);
      });
    return () => {
      live = false;
    };
  }, [showEditTab, view, convId, editPlace, editSubdir, entry, editReloadSeq]);

  // Load the selected file's text + version for safe editing or read-only inspection.
  useEffect(() => {
    if (!showEditTab || view !== 'edit' || !editPlace || !editFile) {
      setFilePreview(null);
      setEditDraft('');
      return;
    }
    let live = true;
    const relPath = joinPath(joinPath(editPlace.dir, editSubdir), editFile);
    setEditLoading(true);
    setEditProblem(null);
    setEditTouched(false);
    api
      .previewFile(convId, editPlace.root, relPath)
      .then((res) => {
        if (!live) return;
        setFilePreview(res);
        setEditDraft(res.kind === 'text' ? editorText(res.text ?? '') : '');
      })
      .catch((e: Error) => {
        if (!live) return;
        setFilePreview(null);
        setEditProblem({ changed: false, message: e.message });
      })
      .finally(() => {
        if (live) setEditLoading(false);
      });
    return () => {
      live = false;
    };
  }, [showEditTab, view, convId, editPlace, editSubdir, editFile, editReloadSeq]);

  useEffect(() => {
    if (!editSavedNow) return;
    const timer = setTimeout(() => setEditSavedNow(false), 2500);
    return () => clearTimeout(timer);
  }, [editSavedNow]);

  const editOriginal = useMemo(() => (filePreview?.kind === 'text' ? editorText(filePreview.text ?? '') : ''), [filePreview]);
  const editDirty = Boolean(filePreview?.kind === 'text' && isDirty(editOriginal, editDraft));
  const canEditFile = Boolean(editListing?.writable && filePreview?.kind === 'text' && filePreview.version !== undefined);
  const editRelPath = editFile ? joinPath(editSubdir, editFile) : undefined;
  const editFullPath = editPlace && editFile ? joinPath(joinPath(editPlace.dir, editSubdir), editFile) : undefined;

  const saveEdit = async (applyAndView: boolean) => {
    if (!editPlace || !editFullPath || !canEditFile || !filePreview?.version || editSaving || !editDirty) return;
    setEditSaving(true);
    setEditProblem(null);
    try {
      const written = await api.saveFile(convId, {
        root: editPlace.root,
        path: editFullPath,
        text: editDraft,
        version: filePreview.version,
      });
      setFilePreview((cur) =>
        cur ? { ...cur, text: editDraft, version: written.version, size: written.size, mtime: written.mtime } : cur,
      );
      setEditSavedNow(true);
      setEditTouched(true);
      if (applyAndView || mode === 'static') {
        void change(true, false, !applyAndView);
      }
    } catch (e) {
      const err = e as Error;
      setEditProblem({ changed: err instanceof ApiError && err.code === FILE_CHANGED, message: err.message });
    } finally {
      setEditSaving(false);
    }
  };

  const submitEditHandoff = async () => {
    if (!editRelPath || sendingTag) return;
    const where = folder || target.request.folder || '.';
    const text = previewEditDraft({
      folder: where,
      file: editRelPath,
      edited: editDraft,
      saved: !editDirty,
      note: editNote,
      members: taggedMembers,
      heading: p.editHandoffHeading,
    });
    const ok = await deliverToMembers(text);
    if (ok) {
      pendingMemberUpdate.current = true;
      setEditNote('');
      setEditTouched(false);
      if (narrow) onCollapse?.(true);
    }
  };

  // Auto-refresh this open preview when a member finishes editing files in its folder (or finishes
  // responding to a region tag / edit handoff sent from this preview panel).
  const autoRefreshCtx = useRef({
    folder,
    mode,
    session,
    view,
    editDirty,
    worktrees,
    permission,
    change,
  });
  autoRefreshCtx.current = { folder, mode, session, view, editDirty, worktrees, permission, change };
  useEffect(() => {
    if (!latestFinishedReply || latestFinishedReply.id === seenReplyId.current) return;
    seenReplyId.current = latestFinishedReply.id;
    const ctx = autoRefreshCtx.current;
    const touched = Boolean(ctx.folder && replyTouchesPreviewFolder(ctx.folder, latestFinishedReply, ctx.worktrees));
    const requested = pendingMemberUpdate.current;
    pendingMemberUpdate.current = false;
    const shouldRefresh = touched || (requested && (ctx.mode === 'static' || !ctx.mode));
    if (!shouldRefresh) return;
    if (ctx.view === 'edit' && !ctx.editDirty) {
      setEditReloadSeq((n) => n + 1);
    }
    if (!ctx.session) return;
    const effectivePerm = ctx.permission ?? target.permission ?? 'read-only';
    if (ctx.mode && !startsByItself(ctx.mode, effectivePerm)) {
      setNeedsRebuild(true);
      return;
    }
    // Pass quiet=true so change() re-checks startsByItself(resolved.mode, effectivePerm) after
    // target resolution and never starts a newly added Dockerfile/compose build below Full access.
    void ctx.change(true, true, ctx.view === 'edit' && !requested);
  }, [latestFinishedReply?.id, target.permission]);
  // Stopping: no step under way (its status says so).
  const step =
    phase === 'stopping'
      ? undefined
      : previewStep({
          starting: phase === 'starting',
          launching,
          mode,
          progress: startProgress,
          session: Boolean(session),
          container,
          terminal: term.phase,
          loaded,
        });
  const progressPct = !session && step ? previewStartPercent(startProgress) : undefined;
  const stageText =
    !session && startProgress
      ? startProgress.stage === 'packages' && startProgress.total
        ? p.stages.packages(startProgress.done ?? 0, startProgress.total)
        : startProgress.stage === 'packages'
          ? p.stages.snapshot
          : p.stages[startProgress.stage]
      : undefined;
  const stillStepping = useAfter(step !== undefined, STILL_WORKING_MS);
  // A container's app once it runs (the steps say what comes before): its page to come, or how it ended.
  const status = container
    ? term.phase === 'running'
      ? term.page
        ? undefined
        : p.waitingForPage
      : term.phase === 'exited'
        ? p.exited(term.code ?? 0)
        : term.phase === 'failed'
          ? p.failed
          : undefined
    : undefined;
  const statusText =
    phase === 'stopping'
      ? p.stopping
      : phase === 'stopped'
        ? p.stopped
        : (stageText ?? (step ? p.stepNow[step] : !busy ? status : undefined));
  /** The step it is at, or the one it failed at: shown as the steps' rail. */
  const railAt = step ?? (failure && !remoteDomainNeeded ? failedAt : undefined);
  // Its page shown and loaded: "The preview is open." for two seconds.
  const pageOpen = Boolean(session) && (container ? framed && loaded : loaded);
  useEffect(() => {
    if (!pageOpen) return;
    setOpenedNow(true);
    const timer = setTimeout(() => setOpenedNow(false), 2000);
    return () => {
      clearTimeout(timer);
      setOpenedNow(false);
    };
  }, [pageOpen]);
  const canRun = container && !term.closed && (term.phase === 'running' || term.phase === 'exited') && !running;
  // Published only once its page answered, and only from a conversation (publishing binds to a conversation).
  const canPublish = hasChat && Boolean(session) && !busy && (container ? term.page && term.phase === 'running' : loaded);
  const collapsible = Boolean(session) || busy;
  const showDetails = detailsOpen || !collapsible;
  const waiting = held && !session && !busy && phase === 'idle' && !failure && !docker;
  const pageShown = Boolean(session) && (!container || framed);
  const shownFolder = folder ?? target.request.folder;
  const folderName = shownFolder?.split(/[\\/]/).filter(Boolean).pop() || shownFolder || '.';
  const detailsId = 'app-preview-details';
  // A new tab for the page at its single-use address, cut off from this page; in the desktop app's
  // window, in the default browser (`openPreviewTab()`).
  const appWindow = isAppWindow(navigator.userAgent);
  const openTab = async () => {
    if (!session) return;
    const failed = await openPreviewTab({
      appWindow,
      open: (url, features) => window.open(url, '_blank', features),
      address: async () => {
        const { url } = await api.appPreviewTab(convId, session.id);
        if (!safePreviewSession({ ...session, url }, location.origin)) throw new Error(p.invalid);
        return url;
      },
    });
    if (failed) setNotice(failed === 'blocked' ? p.tabBlocked : failed.message.slice(0, 4000));
  };
  return (
    <>
      {hidden && narrow && (
        <button type="button" className="ghost app-preview-return" onClick={() => onCollapse?.(false)}>
          {p.returnToPreview}
        </button>
      )}
      {!narrow && !hidden && onResize && <PanelDivider panel={panel} onResize={onResize} label={p.resize} title={p.resizeTitle} />}
      <aside
        hidden={hidden}
        ref={panel}
        className="app-preview"
        role={narrow ? 'dialog' : 'region'}
        aria-modal={narrow || undefined}
        aria-label={p.title}
        tabIndex={-1}
      >
        <header className="drawer-head">
          <h2>{p.title}</h2>
          <DialogClose onClick={onClose} />
          {/* Once the page shows (design §10.3): Point & ask, Refresh, Open in new window, Publish, in a row under the title. */}
          {pageShown && session && (
            <div className="app-preview-toolbar">
              {hasChat && (
                <button
                  type="button"
                  className={`ghost small-button ui-annotate-toggle ${annotating ? 'on' : ''}`}
                  aria-pressed={annotating}
                  title={g.annotatePanelLabel}
                  disabled={!canAnnotate}
                  onClick={toggleAnnotating}
                >
                  {g.selectRegion}
                </button>
              )}
              <button
                type="button"
                className="ghost small-button"
                disabled={busy || !loaded || (container && !term.page)}
                onClick={() => frame.current?.contentWindow?.postMessage('relay-preview-reload', session.origin)}
              >
                {p.reload}
              </button>
              <button
                type="button"
                className="ghost small-button app-preview-tab"
                title={appWindow ? p.openTabBrowserTitle : p.openTabTitle}
                onClick={() => void openTab()}
              >
                <ExternalIcon size={14} />
                {p.openTab}
              </button>
              {hasChat && (
                <button
                  type="button"
                  className="ghost small-button app-preview-publish"
                  disabled={!canPublish}
                  onClick={() => setPublishing(true)}
                >
                  {p.publish}
                </button>
              )}
            </div>
          )}
        </header>
        {(collapsible || showViews) && (
          <div className="app-preview-bar">
            {collapsible && (
              <button
                type="button"
                className={`app-preview-summary ${showDetails ? 'open' : ''}`}
                aria-expanded={showDetails}
                aria-controls={detailsId}
                title={showDetails ? p.hideDetails : p.showDetails}
                onClick={() => setDetailsOpen((open) => !open)}
              >
                <ChevronIcon size={14} />
                <span className="app-preview-summary-text" dir="auto">
                  {folderName} · {target.label}
                </span>
              </button>
            )}
            {showViews && (
              <div className="segmented app-preview-views" role="radiogroup" aria-label={p.views}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={view === 'page'}
                  className={view === 'page' ? 'on' : ''}
                  disabled={container && !framed}
                  onClick={() => setView('page')}
                >
                  {p.page}
                </button>
                {container && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={view === 'terminal'}
                    className={view === 'terminal' ? 'on' : ''}
                    onClick={() => {
                      if (annotating) stopAnnotating();
                      setView('terminal');
                    }}
                  >
                    {p.terminal}
                  </button>
                )}
                {showEditTab && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={view === 'edit'}
                    className={view === 'edit' ? 'on' : ''}
                    onClick={() => {
                      if (annotating) stopAnnotating();
                      setView('edit');
                    }}
                  >
                    {p.edit}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
        {showDetails && (
          <div className="app-preview-settings" id={detailsId}>
            <div className="app-preview-source">
              <span className="muted small">
                {p.folder} · {target.label}
              </span>
              {folder || failure ? <code dir="auto">{folder ?? (target.request.folder || '.')}</code> : <Loading />}
            </div>
            {mode === 'server' && <p className="muted small">{p.serverHint}</p>}
            {mode === 'container' && <p className="muted small">{p.containerHint}</p>}
            {waiting && <p className="muted small app-preview-waiting">{p.waitsForYou}</p>}
            <div className="app-preview-actions">
              {/* After a failed start, Retry beside what failed does it. */}
              {(!busy || session) && (session || !failure) && (
                <button
                  type="button"
                  className="primary small-button"
                  disabled={busy || !!docker}
                  onClick={() => {
                    // The details stay open: the button the user just pressed keeps the focus.
                    setDetailsOpen(true);
                    void change(true);
                  }}
                >
                  {session ? p.rebuild : p.start}
                </button>
              )}
              {canRun && (
                <button type="button" className="ghost small-button" onClick={() => void runAgain()}>
                  {p.runAgain}
                </button>
              )}
              {(session || busy) && (
                <button type="button" className="ghost small-button" disabled={phase === 'stopping'} onClick={() => void change(false)}>
                  {p.stop}
                </button>
              )}
            </div>
            {canRun && (
              <form
                className="app-preview-command"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (commandLine.trim()) void runAgain(commandLine.trim());
                }}
              >
                <label className="muted small" htmlFor="app-preview-command">
                  {p.command}
                </label>
                <input
                  id="app-preview-command"
                  value={commandLine}
                  onChange={(e) => setCommandLine(e.target.value)}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                />
                <button type="submit" className="ghost small-button" disabled={!commandLine.trim()}>
                  {p.runCommand}
                </button>
                <button type="button" className="ghost small-button" onClick={() => void runAgain('/bin/sh')}>
                  {p.shell}
                </button>
              </form>
            )}
          </div>
        )}
        {railAt && (
          <ol className="preview-steps" aria-label={p.progress}>
            {PREVIEW_STEPS.map((name) => (
              <li
                key={name}
                className={name === step ? 'current' : !step && name === railAt ? 'failed' : ''}
                aria-current={name === step ? 'step' : undefined}
              >
                {p.steps[name]}
              </li>
            ))}
          </ol>
        )}
        {step && (
          <div
            className={`preview-progress${progressPct === undefined ? ' indeterminate' : ''}`}
            role="progressbar"
            aria-label={p.progress}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progressPct}
          >
            <div className="preview-progress-fill" style={progressPct !== undefined ? { width: `${progressPct}%` } : undefined} />
          </div>
        )}
        {statusText && (
          <p className="muted small app-preview-status" role="status">
            {statusText}
          </p>
        )}
        {stillStepping && <p className="muted small app-preview-still">{t.dialogs.stillWorking}</p>}
        <p className="visually-hidden" aria-live="polite">
          {openedNow ? p.opened : ''}
        </p>
        {openedNow && (
          <p className="small app-preview-opened" aria-hidden="true">
            {p.opened}
          </p>
        )}
        {docker && !setupOpen && (
          <div className="app-preview-docker">
            <p className="small">{p.needsDocker}</p>
            <button type="button" className="ghost small-button" onClick={() => setSetupOpen(true)}>
              {p.dockerTitle}
            </button>
          </div>
        )}
        {session?.partial && (
          <p className="muted small app-preview-partial" role="note">
            {p.partial}
          </p>
        )}
        {needsRebuild && session && (
          <div className="app-preview-docker" role="status">
            <p className="small">{p.filesUpdated}</p>
            <button type="button" className="primary small-button" disabled={busy} onClick={() => void change(true)}>
              {p.rebuild}
            </button>
          </div>
        )}
        {failure &&
          (noRecipe ? (
            // No way to run it: its reason says what to add, and the member can be asked for it (below).
            <pre className="error-line app-preview-error" role="alert">
              {failure}
            </pre>
          ) : remoteDomainNeeded ? (
            <div className="app-preview-remote" role="alert">
              <p className="app-preview-remote-title">{p.remoteDomain.title}</p>
              <p className="muted small">{p.remoteDomain.hint}</p>
              {!failure.includes('RELAY_PREVIEW_DOMAIN') && <p className="small">{failure}</p>}
              <div className="app-preview-remote-actions">
                <a className="primary small-button app-preview-remote-link" href={settingsHref('remote-preview')} onClick={() => onClose()}>
                  {p.remoteDomain.openSettings}
                </a>
                <a className="ghost small-button app-preview-remote-link" href={remoteDocsUrl} target="_blank" rel="noreferrer">
                  <ExternalIcon size={14} />
                  {p.remoteDomain.readDocs}
                </a>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void change(true)}>
                  {t.dialogs.retry}
                </button>
              </div>
              <details className="dialog-details">
                <summary>{t.dialogs.details}</summary>
                <pre>{failure}</pre>
              </details>
            </div>
          ) : (
            <div className="dialog-failure app-preview-failure" role="alert">
              <p>{p.stepFailed[failedAt ?? 'prepare']}</p>
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => void change(true)}>
                {t.dialogs.retry}
              </button>
              <details className="dialog-details">
                <summary>{t.dialogs.details}</summary>
                <pre>{failure}</pre>
              </details>
            </div>
          ))}
        {notice && (
          <pre className="error-line app-preview-error" role="alert">
            {notice}
          </pre>
        )}
        {noRecipe && (
          <div className="app-preview-actions app-preview-recipe">
            {/* Once what it lacks is added (a Dockerfile, a start script), it can be started again from here. */}
            <button type="button" className="ghost small-button" disabled={busy} onClick={() => void change(true)}>
              {t.dialogs.retry}
            </button>
            {onFeedback && (
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  if (narrow) onCollapse?.(true);
                  const where = folder || target.request.folder || '.';
                  onFeedback(`${target.agentName ? '@' + target.agentName + ' ' : ''}${p.noRecipeDraft(where)}`);
                }}
              >
                {p.noRecipe}
              </button>
            )}
          </div>
        )}
        {annotating && showPage && !selection && (
          <p className="muted small ui-annotate-hint" role="status">
            {g.annotateHintHtml}
          </p>
        )}
        {session && (!container || framed) && (
          <iframe
            tabIndex={0}
            key={session.id}
            ref={frame}
            hidden={!showPage}
            title={p.frameTitle}
            src={session.url}
            onLoad={() => setLoaded(true)}
            sandbox="allow-scripts allow-forms allow-same-origin"
            referrerPolicy="no-referrer"
          />
        )}
        {showEdit && (
          <div className="app-preview-edit">
            <div className="app-preview-edit-bar">
              {editSubdir && (
                <button
                  type="button"
                  className="ghost small-button"
                  onClick={() => {
                    setEditSubdir(parentPath(editSubdir));
                    setEditFile(undefined);
                  }}
                >
                  ↑ {p.upFolder}
                </button>
              )}
              {editListing && (
                <select
                  className="app-preview-file-select"
                  aria-label={p.editFileSelect}
                  value={editFile ? `file:${editFile}` : ''}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val.startsWith('dir:')) {
                      setEditSubdir(joinPath(editSubdir, val.slice(4)));
                      setEditFile(undefined);
                    } else if (val.startsWith('file:')) {
                      setEditFile(val.slice(5));
                    }
                  }}
                >
                  {!editFile && <option value="">{editSubdir ? `${editSubdir}/` : p.editFileSelect}</option>}
                  {editListing.entries
                    .filter((entryItem) => entryItem.kind === 'dir' && !entryItem.link)
                    .map((dirItem) => (
                      <option key={`dir:${dirItem.name}`} value={`dir:${dirItem.name}`}>
                        {dirItem.name}/
                      </option>
                    ))}
                  {editListing.entries
                    .filter((entryItem) => entryItem.kind === 'file')
                    .map((fileItem) => (
                      <option key={`file:${fileItem.name}`} value={`file:${fileItem.name}`}>
                        {editSubdir ? `${editSubdir}/${fileItem.name}` : fileItem.name}
                      </option>
                    ))}
                </select>
              )}
              <div className="app-preview-edit-status">
                {filePreview?.kind === 'text' && <span className="muted small">{t.files.lines(lineCount(editDraft))}</span>}
                {editDirty && <span className="ui-status-chip">{t.filesEdit.unsaved}</span>}
                {editSavedNow && !editDirty && (
                  <span className="ui-status-chip" role="status">
                    {p.savedApplied}
                  </span>
                )}
              </div>
              {canEditFile && (
                <>
                  {editDirty && (
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={editSaving}
                      onClick={() => {
                        setEditDraft(editOriginal);
                        setEditProblem(null);
                      }}
                    >
                      {g.resetEdit}
                    </button>
                  )}
                  <button
                    type="button"
                    className="primary small-button"
                    disabled={editSaving || !editDirty}
                    onClick={() => void saveEdit(true)}
                  >
                    {editSaving ? t.filesEdit.saving : mode === 'static' || !mode ? p.saveAndApply : p.saveAndRebuild}
                  </button>
                </>
              )}
            </div>
            {editProblem &&
              (editProblem.changed && editFile ? (
                <div className="warn-line file-editor-problem" role="alert">
                  <span>{t.filesEdit.changed(editFile)}</span>
                  <span className="file-editor-problem-actions">
                    <CopyButton className="ghost small-button" label={t.filesEdit.copyMine} text={() => editDraft} />
                    <button
                      type="button"
                      className="ghost small-button"
                      onClick={() => {
                        setEditProblem(null);
                        setEditReloadSeq((n) => n + 1);
                      }}
                    >
                      {t.common.reload}
                    </button>
                    <button type="button" className="ghost small-button" onClick={() => setEditProblem(null)}>
                      {t.filesEdit.keepEditing}
                    </button>
                  </span>
                </div>
              ) : (
                <p className="error-line small" role="alert">
                  {editProblem.message}
                </p>
              ))}
            {editListing && !editListing.writable && (
              <div className="app-preview-edit-readonly" role="note">
                <span className="muted">{editListing.readOnly || p.readOnlyNotice}</span>
                {canAnnotate && (
                  <button type="button" className="ghost small-button" title={g.annotatePanelLabel} onClick={toggleAnnotating}>
                    {g.selectRegion}
                  </button>
                )}
              </div>
            )}
            {editLoading ? (
              <p className="muted small">{p.editLoading}</p>
            ) : editPlace === null ? (
              <p className="muted small">{p.editOutsideRoots}</p>
            ) : !editFile ? (
              <p className="muted small">{p.noEditableFiles}</p>
            ) : canEditFile ? (
              <textarea
                className="ui-widget-editor"
                value={editDraft}
                onChange={(e) => {
                  setEditDraft(e.target.value);
                  setEditSavedNow(false);
                }}
                onKeyDown={(e) => {
                  if (!isSaveKey(e)) return;
                  e.preventDefault();
                  void saveEdit(false);
                }}
                spellCheck={false}
                aria-label={t.filesEdit.editorLabel(editFile)}
              />
            ) : filePreview?.kind === 'text' && filePreview.text !== undefined ? (
              <div className="app-preview-edit-code">
                <CodeView text={filePreview.text} language={codeLanguage(editFile)} />
              </div>
            ) : (
              <p className="muted small">{p.cannotEditFile}</p>
            )}
            {hasChat && canEditFile && editRelPath && (editDirty || editTouched) && (
              <div className="ui-annotate-bar">
                <MemberTagPicker agents={agents} selected={taggedMembers} onToggle={toggleMember} />
                <div className="ui-annotate-row">
                  <input
                    type="text"
                    className="ui-input"
                    value={editNote}
                    onChange={(e) => setEditNote(e.target.value)}
                    placeholder={g.editNotePlaceholder}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        void submitEditHandoff();
                      }
                    }}
                  />
                  <button type="button" className="primary small-button" disabled={sendingTag} onClick={() => void submitEditHandoff()}>
                    {g.sendToMember}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        {session?.terminal && (
          <Deferred inPage>
            <PreviewTerminal
              key={session.id}
              convId={convId}
              sessionId={session.id}
              hidden={view !== 'terminal'}
              output={terminalOutput}
              onEvent={(event) => setTerm((state) => nextTerminalState(state, event))}
            />
          </Deferred>
        )}
        {hasChat && selection && showPage && (
          <div className="ui-annotate-bar ui-annotate-panel-foot" role="region" aria-label={g.selectRegion}>
            <div className="ui-annotate-bar-head">
              {selection.screenshot && <img className="ui-annotate-thumb" src={selection.screenshot} alt={g.annotationScreenshotAlt} />}
              <div className="ui-annotate-target">
                <strong>{g.selectedTarget}</strong>{' '}
                {selection.mode === 'element' ? (
                  <>
                    <code>{selection.selector || selection.tag}</code>
                    {selection.text && <span className="muted small"> “{selection.text.slice(0, 60)}”</span>}
                  </>
                ) : (
                  <span className="muted small">
                    {g.regionCoords(
                      selection.x,
                      Math.min(100, Math.round((selection.x + selection.width) * 10) / 10),
                      selection.y,
                      Math.min(100, Math.round((selection.y + selection.height) * 10) / 10),
                    )}
                  </span>
                )}
                {selection.pathname && selection.pathname !== '/' && <span className="muted small"> · {selection.pathname}</span>}
              </div>
              <button type="button" className="ghost small-button" onClick={resetSelection}>
                {g.reselect}
              </button>
            </div>
            <MemberTagPicker agents={agents} selected={taggedMembers} onToggle={toggleMember} />
            {annotVoiceError && (
              <p className="error-line small ui-annotate-voice-error" role="alert">
                {annotVoiceError}
              </p>
            )}
            <div className="ui-annotate-row">
              <div className="ui-annotate-input-group">
                <input
                  ref={annotInputRef}
                  type="text"
                  className="ui-input"
                  value={annotNote}
                  onChange={(e) => {
                    setAnnotVoiceError('');
                    setAnnotNote(e.target.value);
                  }}
                  placeholder={g.annotatePlaceholder}
                  aria-label={g.annotatePlaceholder}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void submitAnnotation();
                    }
                  }}
                />
                <VoiceButton
                  onText={insertAnnotVoice}
                  onError={setAnnotVoiceError}
                  onOpenSettings={narrow ? () => onCollapse?.(true) : undefined}
                />
              </div>
              <div className="ui-card-tools">
                <button type="button" className="primary small-button" disabled={sendingTag} onClick={() => void submitAnnotation()}>
                  {sendingTag ? t.common.sending : g.sendToMember}
                </button>
                <button type="button" className="ghost small-button" onClick={stopAnnotating}>
                  {t.common.cancel}
                </button>
              </div>
            </div>
          </div>
        )}
        {previewShowsProblemsBar(hasChat, problems.length > 0, issues.length > 0) && (
          <div className="app-preview-problems">
            {problems.length > 0 && (
              <>
                <strong>{p.errors}</strong>
                <ul role="log">
                  {problems.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              </>
            )}
            {onFeedback && (
              <button
                type="button"
                className="ghost small-button"
                onClick={() => {
                  if (narrow) onCollapse?.(true);
                  onFeedback(previewErrorDraft(p.errors, folder || target.request.folder || '.', issues, target.agentName));
                }}
              >
                {p.feedback}
              </button>
            )}
          </div>
        )}
      </aside>
      {publishing && session && (
        <Deferred onClose={() => setPublishing(false)}>
          <PublishDialog convId={convId} sessionId={session.id} partial={session.partial} onClose={() => setPublishing(false)} />
        </Deferred>
      )}
      {setupOpen && docker && (
        <PreviewDockerDialog
          initial={docker}
          onClose={() => setSetupOpen(false)}
          onReady={() => {
            setSetupOpen(false);
            setDocker(undefined);
            void change(true);
          }}
        />
      )}
    </>
  );
}

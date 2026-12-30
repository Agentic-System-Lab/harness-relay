import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  FILE_LIMITS,
  LEAD_SKILL_AGENT_ID,
  TEAM_WORKTREE,
  cwdsOf,
  type Conversation,
  type FileEntry,
  type FileListing,
  type FilePreview,
} from '../../shared/types';
import { filePreviewTarget, hasFolderPreviewEntry, previewShowsFolderButton, type PreviewSelection } from '../appPreview';
import { api } from '../api';
import { useT } from '../i18n';
import { SHOW_LOADING_MS, STILL_WORKING_MS } from '../dialogs';
import { canEdit } from '../fileEdit';
import {
  copyPlace,
  copyableText,
  crumbs,
  fileTouches,
  filterEntries,
  isFileEditable,
  isMarkdown,
  joinPath,
  lineCount,
  parentPath,
  previewReadsAsPage,
  touchInside,
  zipChoice,
  type CopyPlace,
  type FileTouch,
} from '../files';
import { delimitedDelimiter, delimitedShowsSourceToggle, delimitedViewMode, readDelimited } from '../delimited';
import { readNotebook } from '../notebook';
import { providerColor, formatBytes, relativeTime } from '../util';
import { CopyButton } from './CopyButton';
import { DiscardConfirm } from './DiscardConfirm';
import { FileEditor, useFolderWrites } from './FileEditing';
import {
  ChevronIcon,
  CopyIcon,
  DownloadIcon,
  ExternalIcon,
  FolderIcon,
  ParentFolderIcon,
  PencilIcon,
  PreviewIcon,
  TrashIcon,
} from './icons';
import { DelimitedPreview } from './DelimitedPreview';
import { NotebookPreview } from './NotebookPreview';
import { useAfter } from './useAfter';
import { useDialog } from './useDialog';
import '../dialogs.css';
import { Loading } from './Loading';
import { lastPlace } from '../filePlaces';
import { officeFormat } from '../officeKind';
import { DialogClose } from './DialogShell';
import { OfficePreview } from './OfficePreview';
import { PdfPreview } from './PdfPreview';
import { TextContent } from './TextContent';

/** A dialog to browse the conversation's working directory (or an agent's worktree) and preview files. */
export function FileBrowser({
  conv,
  onClose,
  onPreview,
}: {
  conv: Conversation;
  onClose: () => void;
  /** Opens an app preview for an HTML page, folder, or project recipe (chat and project board). */
  onPreview?: (target: PreviewSelection) => void;
}) {
  const t = useT();
  const dialog = useRef<HTMLDivElement>(null);
  /** A file being edited holds changes not saved: leaving it asks first. */
  const unsaved = useRef(false);
  /** Where the user was going when asked whether to discard what they typed (DiscardConfirm). */
  const [leaveTo, setLeaveTo] = useState<(() => void) | null>(null);
  /** Runs `go`, once the user agreed to discard the unsaved changes, if there are any. */
  const leaving = (go: () => void) => {
    if (unsaved.current) {
      setLeaveTo(() => go);
      return;
    }
    go();
  };
  useDialog(dialog, () => leaving(onClose));
  const last = lastPlace.get(conv.id);
  const start = last ?? { root: 'cwd', dir: '' };
  const [root, setRoot] = useState(start.root);
  /** The root on screen now, for what ends after it may have changed. */
  const rootNow = useRef(root);
  rootNow.current = root;
  const [dir, setDir] = useState(start.dir);
  const [file, setFile] = useState<string | undefined>(start.file);
  const [listing, setListing] = useState<FileListing | null>(null);
  const [listError, setListError] = useState('');
  const [query, setQuery] = useState('');
  const [reload, setReload] = useState(0);
  /** The folder being zipped (its name), and why the last one could not be. */
  const [zipping, setZipping] = useState<string | null>(null);
  const [zipError, setZipError] = useState('');
  /** A file just made, which opens for editing (once: not when it is opened again later). */
  const [editOnOpen, setEditOnOpen] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (editOnOpen !== undefined && file !== editOnOpen) setEditOnOpen(undefined);
  }, [file, editOnOpen]);

  useEffect(() => {
    lastPlace.set(conv.id, { root, dir, file });
  }, [conv.id, root, dir, file]);

  useEffect(() => {
    let live = true;
    setListError('');
    api.listFiles(conv.id, root, dir).then(
      (l) => {
        if (live) setListing(l);
      },
      (e: Error) => {
        if (!live) return;
        // The folder is gone (or the root): fall back to the working directory's top.
        if (dir || root !== 'cwd') {
          setRoot('cwd');
          setDir('');
          setFile(undefined);
        } else setListError(e.message);
      },
    );
    return () => {
      live = false;
    };
  }, [conv.id, root, dir, reload]);

  /** A file just opened from the list, which the focus follows where the list then hides (one column). */
  const opened = useRef(false);
  const open = (e: FileEntry) => {
    const path = joinPath(dir, e.name);
    if (e.kind === 'dir') {
      setDir(path);
      setQuery('');
    } else if (path !== file)
      leaving(() => {
        opened.current = true;
        setFile(path);
      });
  };

  /**
   * The file just closed with Back to the list, and the folder listed then: its row takes the focus once
   * that list shows again, but not once the user went to another folder meanwhile.
   */
  const closed = useRef<{ path: string; dir: string; root: string } | undefined>(undefined);
  /** Back to the list, where the panel has one column (a phone, a tablet standing up): its button is in the head. */
  const back = () =>
    leaving(() => {
      closed.current = file === undefined ? undefined : { path: file, dir, root };
      setFile(undefined);
    });
  const backButton = useRef<HTMLButtonElement>(null);

  /** A folder's name in the list: with several working directories, each also by its folder's name. */
  const rootName = (id: string) => {
    const r = roots.find((x) => x.id === id);
    const cwds = cwdsOf(conv.settings);
    const dir = cwds.length > 1 ? cwds[r?.cwd ?? 0] : undefined;
    const folder = dir ? ` · ${dir.split(/[\\/]/).filter(Boolean).pop() ?? dir}` : '';
    if (!r?.agentId) return `${t.files.workingDir}${folder}`;
    if (r.agentId === TEAM_WORKTREE) return `${t.files.teamWorktree}${folder}`;
    if (r.agentId === LEAD_SKILL_AGENT_ID) return `${t.files.worktree(t.settings.lead)}${folder}`;
    const agent = conv.agents.find((a) => a.id === r.agentId);
    return `${t.files.worktree(agent?.name ?? r.agentId)}${folder}`;
  };

  /**
   * Download a folder (the root too) as a ZIP file. Asked first how much it holds: one that is too large
   * is offered without what git ignores (node_modules and the like), or said to be too large.
   */
  const downloadZip = async (path: string) => {
    const name = path.split('/').pop() || rootName(root);
    setZipping(name);
    setZipError('');
    try {
      const check = await api.checkZip(conv.id, root, path);
      const choice = zipChoice(check);
      if (choice === 'tooBig') {
        setZipError(t.files.zipTooBig(name, FILE_LIMITS.zipItems, FILE_LIMITS.zipBytes / 1024 ** 3));
        return;
      }
      const unignored = choice === 'unignored';
      if (unignored && !confirm(t.files.zipUnignored(name, check.unignored!.files, formatBytes(check.unignored!.bytes)))) return;
      const link = document.createElement('a');
      link.href = api.zipUrl(conv.id, root, path, unignored);
      link.setAttribute('download', ''); // the server names it (after the folder, or for a worktree, the agent)
      link.click();
    } catch (e) {
      setZipError((e as Error).message);
    } finally {
      setZipping(null);
    }
  };
  const roots = listing?.roots ?? [{ id: 'cwd', path: conv.settings.cwd }];
  const rootPath = roots.find((r) => r.id === root)?.path ?? conv.settings.cwd;
  const entries = useMemo(() => filterEntries(listing?.path === dir ? listing.entries : [], query), [listing, dir, query]);
  const previewApp = (target: NonNullable<ReturnType<typeof filePreviewTarget>>) => {
    if (!listing || listing.root !== root) return;
    const base = listing.canonicalRoot;
    const separator = base.includes('\\') ? '\\' : '/';
    onPreview?.({
      request: { ...target, root },
      label: rootName(root),
      folder: target.folder ? base.replace(/[\\/]+$/, '') + separator + target.folder.split('/').join(separator) : base,
    });
  };
  const loading = !listing || listing.path !== dir || listing.root !== root;
  const folderName = dir.split('/').pop() || rootName(root);
  const writes = useFolderWrites({
    convId: conv.id,
    root,
    dir,
    folderName,
    entries: !loading ? listing.entries : [],
    writable: !loading && Boolean(listing.writable),
    readOnly: loading ? undefined : listing.readOnly,
    onWritten: () => setReload((n) => n + 1),
    onCreated: (path) => {
      setEditOnOpen(path);
      setFile(path);
    },
    // The file on screen when the delete ends (one opened meanwhile too), when it was it or in it: its
    // unsaved changes went with it, as the user agreed.
    onDeleted: (deletedIn, path) =>
      setFile((open) => {
        // Another root may be on screen by now, with a file at the same path.
        if (rootNow.current !== deletedIn) return open;
        if (open === undefined || (open !== path && !open.startsWith(`${path}/`))) return open;
        unsaved.current = false;
        return undefined;
      }),
  });
  const writable = !loading && Boolean(listing.writable);
  const folderPreviewable = !loading && !listError && (listing.previewable ?? hasFolderPreviewEntry(listing.entries));
  const showFolderPreview = previewShowsFolderButton(Boolean(onPreview), folderPreviewable);
  // Who of the team changed each file here last, from the replies' own record of their turns.
  const shownRoot = roots.find((r) => r.id === root);
  const touches = useMemo(
    () =>
      listing && listing.root === root && shownRoot
        ? fileTouches(conv.messages, conv.agents, shownRoot, listing.canonicalRoot, conv.worktrees)
        : new Map<string, FileTouch>(),
    [conv.messages, conv.agents, conv.worktrees, listing, root, shownRoot?.path, shownRoot?.agentId],
  );
  // A working directory's crumb is its folder's own name; a worktree's, whose it is.
  const rootCrumb = shownRoot?.agentId ? rootName(root) : rootPath.split(/[\\/]/).filter(Boolean).pop() || rootName(root);
  const separator = rootPath.includes('\\') ? '\\' : '/';
  const folderPath = dir ? `${rootPath.replace(/[\\/]+$/, '')}${separator}${dir.split('/').join(separator)}` : rootPath;
  const listId = useId();
  const showLoading = useAfter(loading && !listError, SHOW_LOADING_MS);
  const stillLoading = useAfter(loading && !listError, STILL_WORKING_MS);

  // Back in the list, the row of the file just closed takes the focus (its button in the head is gone), and
  // the list scrolls to show it; the dialog itself, when the file is in another folder than the one listed.
  // Left alone once the user went to another folder or working directory meanwhile.
  useEffect(() => {
    const last = closed.current;
    if (file !== undefined || last === undefined || loading) return;
    closed.current = undefined;
    if (last.dir !== dir || last.root !== root) return;
    const name = parentPath(last.path) === dir ? last.path.split('/').pop() : undefined;
    const row = [...(dialog.current?.querySelectorAll<HTMLButtonElement>('.file-item') ?? [])].find(
      (b) => name !== undefined && b.getAttribute('aria-label') === name,
    );
    (row ?? dialog.current)?.focus();
  }, [file, loading, dir, root]);

  // A file opened from the list where the list then hides (one column): the focus, left on a row no longer
  // shown, goes to Back to the list, first in the head. Where the list stays beside it, it stays on the row.
  useEffect(() => {
    if (!opened.current || file === undefined) return;
    opened.current = false;
    const focused = document.activeElement as HTMLElement | null;
    const lost = !focused || focused === document.body || focused === dialog.current || focused.offsetParent === null;
    if (lost && backButton.current?.offsetParent) backButton.current.focus();
  }, [file]);

  // Where the file is read as one page, the pane scrolls, and a line under the head shows once it has. The
  // pane hides with the list between two files, which takes it back to its top.
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => setScrolled(false), [root, file]);

  return (
    <div className="modal-scrim" onClick={() => leaving(onClose)}>
      <div
        ref={dialog}
        className={`modal file-browser ${file ? 'has-file' : ''} ${scrolled ? 'scrolled' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={t.files.title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head file-browser-head">
          {/* Shown where the list and the file take turns (one column), in place of the title. */}
          {file && (
            <button ref={backButton} className="ghost small-button file-browser-back" onClick={back}>
              <span aria-hidden="true">←</span> {t.files.back}
            </button>
          )}
          <h2>
            <FolderIcon size={18} /> {t.files.title}
          </h2>
          {roots.length > 1 && (
            <select
              className="file-root"
              aria-label={t.files.rootLabel}
              value={root}
              onChange={(e) => {
                const next = e.target.value;
                leaving(() => {
                  setRoot(next);
                  setDir('');
                  setFile(undefined);
                });
              }}
            >
              {roots.map((r) => (
                <option key={r.id} value={r.id}>
                  {rootName(r.id)}
                </option>
              ))}
            </select>
          )}
          <DialogClose onClick={() => leaving(onClose)} />
        </header>

        <div className="file-browser-body">
          <section
            className={`file-pane ${writes.dropping ? 'dropping' : ''}`}
            aria-label={t.files.title}
            data-drop={t.filesEdit.dropHere(folderName)}
            {...writes.dropProps}
          >
            {/* Folder names only (design §10.3); the whole path is under ⋯, to copy. */}
            <div className="file-crumbs-row">
              <nav className="file-crumbs" aria-label={t.files.rootLabel}>
                {crumbs(dir).map((c, i, all) => (
                  <span key={c.path}>
                    {i > 0 && (
                      <span className="crumb-sep" aria-hidden="true">
                        ›
                      </span>
                    )}
                    {i === all.length - 1 ? (
                      <span className="crumb current" aria-current="location">
                        {c.name || rootCrumb}
                      </span>
                    ) : (
                      <button className="link-button crumb" onClick={() => setDir(c.path)}>
                        {c.name || rootCrumb}
                      </button>
                    )}
                  </span>
                ))}
              </nav>
              <MoreMenu>
                <CopyButton className="ghost small-button" label={t.files.copyPath} icon={<CopyIcon size={14} />} text={() => folderPath} />
              </MoreMenu>
            </div>
            <div className="file-tools">
              <button
                className="icon-button"
                disabled={!dir}
                onClick={() => setDir(parentPath(dir))}
                aria-label={t.files.up}
                title={t.files.up}
              >
                <ParentFolderIcon size={15} />
              </button>
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t.files.filter}
                aria-label={t.files.filter}
              />
              <button className="icon-button" onClick={() => setReload((n) => n + 1)} aria-label={t.files.refresh} title={t.files.refresh}>
                ↻
              </button>
              {/* This folder, as it is listed here (the root too). */}
              <button
                className="icon-button"
                disabled={zipping !== null}
                onClick={() => downloadZip(dir)}
                aria-label={t.files.downloadFolder(dir.split('/').pop() || rootName(root))}
                title={t.files.downloadFolder(dir.split('/').pop() || rootName(root))}
              >
                <DownloadIcon size={15} />
              </button>
            </div>
            {!loading && !listError && (showFolderPreview || writable) && (
              <div className="file-actions">
                {showFolderPreview && (
                  <button
                    className="ghost small-button folder-preview-button"
                    title={t.appPreview.openFolder}
                    onClick={() => previewApp({ folder: dir, mode: 'static' })}
                  >
                    {t.appPreview.openFolder}
                  </button>
                )}
                {writes.buttons}
              </div>
            )}
            {!loading && !listError && writes.panel}
            {zipping ? (
              <p className="muted small" role="status">
                {t.files.zipPreparing(zipping)}
              </p>
            ) : (
              zipError && <p className="error-line small">{zipError}</p>
            )}
            {listError ? (
              <Failure sentence={t.files.listFailed} reason={listError} onRetry={() => setReload((n) => n + 1)} />
            ) : loading ? (
              showLoading &&
              (stillLoading ? (
                <p className="muted small loading-line" role="status">
                  <Loading />
                  {t.dialogs.stillWorking}
                </p>
              ) : (
                <Loading />
              ))
            ) : (
              <>
                <ul className="file-list">
                  {entries.map((e, i) => {
                    const path = joinPath(dir, e.name);
                    // Its second line: who of the team changed it last (a folder: a file in it), else for a file that none did.
                    const touch = e.kind === 'dir' ? touchInside(touches, path) : touches.get(path);
                    const subId = `${listId}-${i}`;
                    return (
                      <li key={e.name} className="file-row">
                        <button
                          className={`file-item ${e.kind} ${file === path ? 'selected' : ''}`}
                          onClick={() => open(e)}
                          title={e.link ? `${e.name} (${t.files.linkHint})` : e.name}
                          // Named by the file alone; its second line describes it.
                          aria-label={e.name}
                          aria-describedby={touch || e.kind !== 'dir' ? subId : undefined}
                        >
                          <span className="file-icon" aria-hidden="true">
                            {e.kind === 'dir' ? <FolderIcon size={16} /> : <FileGlyph />}
                          </span>
                          <span className="file-text">
                            <span className="file-name">
                              {e.name}
                              {e.link && <span className="muted"> ↗</span>}
                            </span>
                            {touch ? (
                              <span className="file-sub" id={subId}>
                                <i
                                  className="file-sub-dot"
                                  style={{ background: touch.provider ? providerColor(touch.provider) : undefined }}
                                />
                                {(e.kind === 'dir' ? t.files.changedInside : t.files.changedBy)(touch.name, relativeTime(touch.at, t))}
                              </span>
                            ) : (
                              e.kind !== 'dir' && (
                                <span className="file-sub" id={subId}>
                                  {t.files.unchanged}
                                </span>
                              )
                            )}
                          </span>
                        </button>
                        {e.kind === 'dir' && (
                          <button
                            className="icon-button file-row-zip"
                            disabled={zipping !== null}
                            onClick={() => downloadZip(path)}
                            aria-label={t.files.downloadFolder(e.name)}
                            title={t.files.downloadFolder(e.name)}
                          >
                            <DownloadIcon size={14} />
                          </button>
                        )}
                        {writable && (
                          <button
                            className="icon-button file-row-zip file-row-delete"
                            disabled={writes.busy}
                            onClick={() => writes.remove(e)}
                            aria-label={t.filesEdit.deleteHint(e.name)}
                            title={t.filesEdit.deleteHint(e.name)}
                          >
                            <TrashIcon size={14} />
                          </button>
                        )}
                        {/* At the row's end, after its buttons; a press on it opens the row, as anywhere on it. */}
                        <span className="file-meta">{e.kind === 'dir' ? <ChevronIcon size={14} /> : formatBytes(e.size)}</span>
                      </li>
                    );
                  })}
                </ul>
                {entries.length === 0 && <p className="muted small">{query ? t.files.noMatch : t.files.empty}</p>}
                {listing.truncated && <p className="muted small">{t.files.truncated(listing.entries.length)}</p>}
              </>
            )}
          </section>

          <section className="preview-pane" onScroll={(e) => setScrolled(e.currentTarget.scrollTop > 0)}>
            {file ? (
              <Preview
                key={`${root}:${file}`}
                conv={conv}
                root={root}
                rootPath={rootPath}
                path={file}
                writable={!loading && Boolean(listing.writable)}
                readOnly={loading ? undefined : listing.readOnly}
                startEditing={editOnOpen === file}
                onPreview={onPreview ? previewApp : undefined}
                onDirty={(dirty) => {
                  unsaved.current = dirty;
                }}
                onSaved={() => setReload((n) => n + 1)}
              />
            ) : (
              <p className="muted preview-empty">{t.files.pick}</p>
            )}
          </section>
        </div>
      </div>
      {leaveTo && (
        <DiscardConfirm
          onDiscard={() => {
            unsaved.current = false;
            setLeaveTo(null);
            leaveTo();
          }}
          onKeep={() => setLeaveTo(null)}
        />
      )}
    </div>
  );
}

/** What could not be done, then Retry, and the technical reason folded under Details (design §8.8). */
function Failure({ sentence, reason, onRetry }: { sentence: string; reason: string; onRetry: () => void }) {
  const t = useT();
  return (
    <div className="dialog-failure" role="alert">
      <p>{sentence}</p>
      <button type="button" className="ghost small-button" onClick={onRetry}>
        {t.dialogs.retry}
      </button>
      <details className="dialog-details">
        <summary>{t.dialogs.details}</summary>
        <pre>{reason}</pre>
      </details>
    </div>
  );
}

/**
 * Where a file's Copy contents goes in its actions (`copyPlace()` in files.ts): measured on a copy of the
 * actions, out of sight and out of the page's flow (so that a scrolled pane never moves), at their width
 * on one line with it named and as an icon, against the room the head gives them, to the fraction of a
 * pixel (a zoomed page's widths have fractions). Again when what the actions hold changed (another view,
 * editing, the language), when the head's width changes, and once the fonts have loaded.
 */
function useCopyPlace(
  head: RefObject<HTMLDivElement | null>,
  row: RefObject<HTMLDivElement | null>,
  active: boolean,
  /** Its name: measured with it, not with the shorter Copied it says for a moment after a click. */
  name: string,
): CopyPlace {
  const [place, setPlace] = useState<CopyPlace>('label');
  const measure = useCallback(() => {
    const box = head.current;
    const actions = row.current;
    if (!box || !actions) return;
    const probe = actions.cloneNode(true) as HTMLElement;
    probe.className = 'preview-actions copy-measure';
    probe.setAttribute('aria-hidden', 'true');
    for (const el of probe.querySelectorAll('[id]')) el.removeAttribute('id');
    // As it is at rest: its name, and its own icon's size, not the larger check it shows for a moment after a click.
    const copy = probe.querySelector('.file-copy-button');
    copy?.classList.remove('copy-done', 'copy-failed');
    const label = copy?.querySelector('.action-label');
    if (label) label.textContent = name;
    const mark = copy?.querySelector('svg');
    mark?.setAttribute('width', String(COPY_ICON_SIZE));
    mark?.setAttribute('height', String(COPY_ICON_SIZE));
    box.appendChild(probe);
    const named = probe.getBoundingClientRect().width;
    probe.classList.add('copy-icon');
    const icon = probe.getBoundingClientRect().width;
    probe.remove();
    const style = getComputedStyle(box);
    const room =
      box.getBoundingClientRect().width -
      ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce(
        (sum, side) => sum + (parseFloat(style[side as 'paddingLeft']) || 0),
        0,
      );
    setPlace(copyPlace(room, { label: named, icon }));
  }, [head, row, name]);
  // Measured again only when what the actions hold changed (their markup), not at every render of the chat beside.
  const measured = useRef('');
  useLayoutEffect(() => {
    if (!active) {
      measured.current = '';
      return;
    }
    const now = row.current?.innerHTML ?? '';
    if (now === measured.current) return;
    measured.current = now;
    measure();
  });
  useEffect(() => {
    const box = head.current;
    if (!active || !box) return;
    let width = -1;
    const resized = new ResizeObserver(([entry]) => {
      const now = entry?.contentRect.width ?? -1;
      if (now === width) return;
      const first = width < 0;
      width = now;
      if (!first) measure();
    });
    resized.observe(box);
    let live = true;
    void document.fonts?.ready.then(() => live && measure());
    return () => {
      live = false;
      resized.disconnect();
    };
  }, [active, head, measure]);
  return place;
}

/** The size of Copy contents' icon, which its measure gives the check it shows for a moment after a click. */
const COPY_ICON_SIZE = 14;

/** ⋯: the actions that need no room of their own (the whole path, to copy). Escape or a click elsewhere closes it. */
function MoreMenu({ children }: { children: ReactNode }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [open]);
  return (
    <div
      className="more-menu"
      ref={box}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !open) return;
        // Only the menu closes, not the dialog it is in.
        e.stopPropagation();
        setOpen(false);
        box.current?.querySelector<HTMLButtonElement>('.more-menu-button')?.focus();
      }}
    >
      <button
        type="button"
        className="icon-button more-menu-button"
        aria-label={t.files.more}
        title={t.files.more}
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((o) => !o)}
      >
        ⋯
      </button>
      <div className="more-menu-list" id={id} hidden={!open}>
        {children}
      </div>
    </div>
  );
}

function FileGlyph() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
      <path d="M14 3v5h5" />
    </svg>
  );
}

function Preview({
  conv,
  root,
  rootPath,
  path,
  writable,
  readOnly,
  startEditing,
  onPreview,
  onDirty,
  onSaved,
}: {
  conv: Conversation;
  root: string;
  rootPath: string;
  path: string;
  /** The Files panel may write in this root (`FileListing.writable`). */
  writable: boolean;
  /** Why it may not (`FileListing.readOnly`). */
  readOnly?: string;
  /** Open in the editor once loaded (a file just made). */
  startEditing: boolean;
  onPreview?: (target: NonNullable<ReturnType<typeof filePreviewTarget>>) => void;
  onDirty: (dirty: boolean) => void;
  /** The file was saved: the list shows its new size. */
  onSaved: () => void;
}) {
  const t = useT();
  const [preview, setPreview] = useState<FilePreview | null>(null);
  const [error, setError] = useState('');
  const [source, setSource] = useState(false);
  const [editing, setEditing] = useState(false);
  const name = path.split('/').pop() ?? path;

  const notebookText = /\.ipynb$/i.test(name) && preview?.kind === 'text' && !preview.truncated ? preview.text : undefined;
  const notebook = useMemo(() => (notebookText ? readNotebook(notebookText) : null), [notebookText]);
  const delimiter = delimitedDelimiter(name);
  const delimitedText = delimiter && preview?.kind === 'text' && preview.text ? preview.text : undefined;
  const delimited = useMemo(
    () => (delimitedText && delimiter ? readDelimited(delimitedText, delimiter, { truncated: Boolean(preview?.truncated) }) : null),
    [delimitedText, delimiter, preview?.truncated],
  );

  const load = useCallback(() => {
    setError('');
    api.previewFile(conv.id, root, path).then(setPreview, (e: Error) => {
      setError(e.message);
      setEditing(false); // gone, say: nothing to edit
    });
  }, [conv.id, root, path]);
  useEffect(load, [load]);
  // A PDF is drawn (PdfPreview), whatever the server took it for: a small one reads as text, and is not edited.
  const isPdf = /\.pdf$/i.test(name);
  const [pdfPages, setPdfPages] = useState<number>();
  useEffect(() => setPdfPages(undefined), [conv.id, root, path]);
  // Office / OpenDocument / RTF / Apple iWork files render through OfficePreview and are never edited as raw text.
  const office = officeFormat(name);
  const isOffice = office !== undefined;
  const [officeSummary, setOfficeSummary] = useState<string>();
  useEffect(() => setOfficeSummary(undefined), [conv.id, root, path]);
  // Not once the file failed to load again: what is held is no longer the file, and its editor would not open.
  const editable = isFileEditable({ pdf: isPdf, office: isOffice, failed: Boolean(error), canEditPreview: canEdit({ writable }, preview) });
  // A text file it could edit in a folder where it may write: here it may not (design §11.3, no permission).
  const lockedHere =
    !writable && isFileEditable({ pdf: isPdf, office: isOffice, failed: false, canEditPreview: canEdit({ writable: true }, preview) });
  const showLoading = useAfter(!preview && !error, SHOW_LOADING_MS);
  const stillLoading = useAfter(!preview && !error, STILL_WORKING_MS);
  /** Editing, while the file can still be edited (not once a reload found it too large or gone). */
  const inEditor = editing && editable;
  const showNotebook = notebook && !source && !inEditor;
  const delimitedInput = {
    isDelimited: Boolean(delimiter),
    isText: preview?.kind === 'text',
    isEmpty: !preview?.text?.trim(),
    parsed: Boolean(delimited),
    showSource: source,
    editing: inEditor,
  };
  const delimitedView = delimitedViewMode(delimitedInput);
  const showDelimited = delimitedView === 'table' && delimited !== null;
  // A file just made opens in the editor, once.
  const started = useRef(false);
  useEffect(() => {
    if (!startEditing || started.current || !editable) return;
    started.current = true;
    setEditing(true);
  }, [startEditing, editable]);

  const raw = api.rawFileUrl(conv.id, root, path);
  const app = filePreviewTarget(path);
  const separator = rootPath.includes('\\') ? '\\' : '/';
  const fullPath = `${rootPath.replace(/[\\/]+$/, '')}${separator}${path.split('/').join(separator)}`;
  const download = (
    <a
      className="ghost small-button button-link"
      href={api.downloadFileUrl(conv.id, root, path)}
      download={name}
      title={t.files.downloadHint(name)}
    >
      <DownloadIcon size={14} />
      <span className="action-label">{t.files.download}</span>
    </a>
  );

  // In one column, the file's name, actions and notes scroll away with what it holds (files.ts).
  const page = previewReadsAsPage(preview?.kind, { editing: inEditor, pdf: isPdf, office: isOffice });
  // A text file read whole and without loss, as it came (files.ts): none for media, what cannot be shown,
  // an empty, truncated or not UTF-8 file, a PDF or Office file, after a failed reload, or while editing.
  const copyable = copyableText(preview, { editing: inEditor, pdf: isPdf, office: isOffice, failed: Boolean(error) });
  const sourceToggle =
    !inEditor &&
    !isPdf &&
    !isOffice &&
    preview?.kind === 'text' &&
    Boolean(isMarkdown(name) || notebook || delimitedShowsSourceToggle(delimitedInput));
  // Named, an icon, or under ⋯: whatever keeps the actions on one line.
  const head = useRef<HTMLDivElement>(null);
  const actions = useRef<HTMLDivElement>(null);
  const copyAt = useCopyPlace(head, actions, copyable !== undefined, t.files.copyContents);
  const copyContents = (where: 'row' | 'menu') => (
    <CopyButton
      className={`ghost small-button ${where === 'row' ? 'file-copy-button' : 'file-copy-menu'}`}
      label={t.files.copyContents}
      labelClassName={where === 'row' ? 'action-label' : undefined}
      title={t.files.copyContentsHint(name)}
      icon={<CopyIcon size={COPY_ICON_SIZE} />}
      text={() => copyable ?? ''}
    />
  );

  return (
    <div className={`preview ${page ? 'reads-as-page' : ''}`}>
      <div className="preview-head" ref={head}>
        <div className="preview-title">
          <strong title={path}>{name}</strong>
          {preview && (
            <span className="muted small">
              {formatBytes(preview.size)}
              {isPdf
                ? pdfPages
                  ? ` · ${t.files.pdfPages(pdfPages)}`
                  : ''
                : isOffice
                  ? officeSummary
                    ? ` · ${officeSummary}`
                    : ''
                  : showNotebook
                    ? ` · ${t.files.cells(notebook.cells.length)}`
                    : showDelimited
                      ? ` · ${t.files.tableShape(delimited.rows.length, delimited.headers.length, Boolean(preview.truncated))}`
                      : preview.kind === 'text' && preview.text
                        ? ` · ${t.files.lines(lineCount(preview.text))}`
                        : ''}{' '}
              · {relativeTime(preview.mtime, t)}
            </span>
          )}
        </div>
        <div className={copyable === undefined ? 'preview-actions' : `preview-actions copy-${copyAt}`} ref={actions}>
          {app && preview && onPreview && (
            <button className="ghost small-button" onClick={() => onPreview(app)} title={t.appPreview.open}>
              <PreviewIcon size={14} />
              <span className="action-label">{t.appPreview.open}</span>
            </button>
          )}
          {sourceToggle && (
            <div className="segmented" role="radiogroup">
              <button role="radio" aria-checked={!source} className={!source ? 'on' : ''} onClick={() => setSource(false)}>
                {t.files.rendered}
              </button>
              <button role="radio" aria-checked={source} className={source ? 'on' : ''} onClick={() => setSource(true)}>
                {t.files.source}
              </button>
            </div>
          )}
          {editable && !inEditor && (
            <button className="ghost small-button file-edit-button" onClick={() => setEditing(true)} title={t.filesEdit.editHint(name)}>
              <PencilIcon size={14} />
              <span className="action-label">{t.filesEdit.edit}</span>
            </button>
          )}
          {(preview?.kind === 'image' || preview?.kind === 'video' || preview?.kind === 'audio') && (
            <a className="ghost small-button button-link" href={raw} target="_blank" rel="noreferrer" title={t.files.openRaw}>
              <ExternalIcon size={14} />
              <span className="action-label">{t.files.openRaw}</span>
            </a>
          )}
          {copyable !== undefined && copyContents('row')}
          {preview && download}
          {/* Not while editing: what was typed would go. */}
          {!inEditor && (
            <button className="icon-button" onClick={load} aria-label={t.files.refresh} title={t.files.refresh}>
              ↻
            </button>
          )}
          <MoreMenu>
            {/* Shown only where the actions have no room for Copy contents (`copy-menu`, styles.css). */}
            {copyable !== undefined && copyContents('menu')}
            <CopyButton className="ghost small-button" label={t.files.copyPath} icon={<CopyIcon size={14} />} text={() => fullPath} />
          </MoreMenu>
        </div>
      </div>
      {lockedHere && !error && (
        <div className="file-locked">
          <p className="small">{t.files.readOnly}</p>
          {readOnly && <p className="muted small">{readOnly}</p>}
        </div>
      )}
      {error ? (
        <Failure sentence={t.files.fileFailed} reason={error} onRetry={load} />
      ) : inEditor && preview ? (
        <FileEditor
          key={preview.version}
          convId={conv.id}
          root={root}
          path={path}
          preview={preview}
          onDirty={onDirty}
          onReload={load}
          onDone={(saved) => {
            setEditing(false);
            if (!saved) return;
            load();
            onSaved();
          }}
        />
      ) : !preview ? (
        showLoading &&
        (stillLoading ? (
          <p className="muted small loading-line" role="status">
            <Loading />
            {t.dialogs.stillWorking}
          </p>
        ) : (
          <Loading />
        ))
      ) : isPdf ? (
        <PdfPreview
          key={`${root}:${path}:${preview.size}:${preview.mtime}`}
          url={api.downloadFileUrl(conv.id, root, path)}
          onPages={setPdfPages}
          fallback={
            <div className="preview-empty preview-unshown">
              <p className="muted">{t.files.binary}</p>
              {download}
            </div>
          }
        />
      ) : isOffice ? (
        <OfficePreview
          key={`${root}:${path}:${preview.size}:${preview.mtime}`}
          url={api.downloadFileUrl(conv.id, root, path)}
          name={name}
          format={office}
          download={download}
          onSummary={setOfficeSummary}
          fallback={
            <div className="preview-empty preview-unshown">
              <p className="muted">{t.files.binary}</p>
              {download}
            </div>
          }
        />
      ) : preview.kind === 'image' ? (
        <div className="preview-media">
          <img src={raw} alt={name} />
        </div>
      ) : preview.kind === 'video' || preview.kind === 'audio' ? (
        <MediaPreview key={`${raw}:${preview.mtime}`} video={preview.kind === 'video'} src={raw} name={name} download={download} />
      ) : showNotebook ? (
        <NotebookPreview key={`${preview.size}:${preview.mtime}`} notebook={notebook} />
      ) : showDelimited ? (
        <>
          {preview.truncated && <p className="warn-line small">{t.files.truncatedText(formatBytes(FILE_LIMITS.maxPreviewBytes))}</p>}
          <DelimitedPreview key={`${preview.size}:${preview.mtime}:${preview.version ?? ''}`} table={delimited} name={name} />
        </>
      ) : (
        <>
          {notebookText && !notebook && <p className="warn-line small">{t.files.notebookUnreadable}</p>}
          {delimitedView === 'unreadable' && <p className="warn-line small">{t.files.tableUnreadable}</p>}
          <TextContent name={name} preview={preview} source={source} download={download} />
        </>
      )}
    </div>
  );
}

/** A video or audio file in the browser's own player; one it cannot play (not a format it plays, or broken) says so, with its download. */
function MediaPreview({ video, src, name, download }: { video: boolean; src: string; name: string; download: ReactNode }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="preview-empty preview-unshown">
        <p className="muted">{t.files.cantPlay}</p>
        {download}
      </div>
    );
  }
  return (
    <div className="preview-media">
      {video ? (
        <video src={src} controls preload="metadata" title={name} onError={() => setFailed(true)} />
      ) : (
        <audio src={src} controls preload="metadata" title={name} onError={() => setFailed(true)} />
      )}
    </div>
  );
}

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { FILE_CHANGED, FILE_EDIT_LIMITS, FILE_EXISTS, FOLDER_BUSY, type FileEntry, type FilePreview } from '../../shared/types';
import { ApiError, api } from '../api';
import { canPickFolders, type DroppedEntry } from '../attachments';
import { isTouchScreen } from '../chat';
import {
  editorText,
  isDirty,
  isSaveKey,
  newFileProblem,
  pickedFromFolderUpload,
  readDroppedUploads,
  uploadPlan,
  type DroppedUploadItem,
  type PickedFile,
  type UploadRefusal,
} from '../fileEdit';
import { isMarkdown, joinPath } from '../files';
import { useT } from '../i18n';
import type { Messages } from '../locales/zh-TW';
import { toBase64 } from '../util';
import { CopyButton } from './CopyButton';
import { DiscardConfirm } from './DiscardConfirm';
import { CopyIcon, FolderIcon, PlusIcon } from './icons';
import '../filesEdit.css';

/**
 * A text file being edited in the Files panel: a text box with the file as it was loaded, Save (also
 * Ctrl+S or ⌘S) and Cancel. A save names the version it was loaded at: when the file changed since,
 * the server refuses it and this offers to reload (after copying what was typed); while a run writes in
 * the folder, it says so and keeps the text.
 */
export function FileEditor({
  convId,
  root,
  path,
  preview,
  onDone,
  onReload,
  onDirty,
}: {
  convId: string;
  root: string;
  path: string;
  preview: FilePreview;
  /** Editing ends: `saved` once the file is written. */
  onDone: (saved: boolean) => void;
  /** The file is loaded again (what was typed is dropped). */
  onReload: () => void;
  onDirty: (dirty: boolean) => void;
}) {
  const t = useT();
  const name = path.split('/').pop() ?? path;
  const original = useMemo(() => editorText(preview.text ?? ''), [preview.text]);
  const [draft, setDraft] = useState(original);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<{ changed: boolean; message: string } | null>(null);
  /** Cancel with changes not saved: asking whether to discard them (DiscardConfirm). */
  const [asking, setAsking] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const dirty = isDirty(original, draft);
  const report = useRef(onDirty);
  report.current = onDirty;

  useEffect(() => {
    report.current(dirty);
  }, [dirty]);
  useEffect(() => {
    area.current?.focus();
    return () => report.current(false);
  }, []);
  // Leaving the page (closing the tab, reloading it) asks first while there is something unsaved.
  useEffect(() => {
    if (!dirty) return;
    const ask = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [dirty]);

  const save = async () => {
    if (saving || !dirty) return;
    setSaving(true);
    setProblem(null);
    try {
      await api.saveFile(convId, { root, path, text: draft, version: preview.version ?? null });
      report.current(false);
      onDone(true);
    } catch (e) {
      const err = e as Error;
      setProblem({ changed: err instanceof ApiError && err.code === FILE_CHANGED, message: err.message });
    } finally {
      setSaving(false);
    }
  };
  const discard = () => {
    report.current(false);
    onDone(false);
  };
  const cancel = () => {
    if (dirty) setAsking(true);
    else discard();
  };

  return (
    <div className="file-editor">
      <div className="file-editor-bar">
        <span className={`small ${dirty ? 'warn-text' : 'muted'}`} aria-live="polite">
          {dirty ? t.filesEdit.unsaved : t.filesEdit.saveKey}
        </span>
        <button type="button" className="ghost small-button" onClick={cancel} disabled={saving}>
          {t.common.cancel}
        </button>
        <button type="button" className="primary small-button" onClick={() => void save()} disabled={saving || !dirty}>
          {saving ? t.filesEdit.saving : t.common.save}
        </button>
      </div>
      {problem &&
        (problem.changed ? (
          <div className="warn-line file-editor-problem" role="alert">
            <span>{t.filesEdit.changed(name)}</span>
            <span className="file-editor-problem-actions">
              <CopyButton className="ghost small-button" label={t.filesEdit.copyMine} icon={<CopyIcon size={14} />} text={() => draft} />
              <button type="button" className="ghost small-button" onClick={onReload}>
                {t.common.reload}
              </button>
              <button type="button" className="ghost small-button" onClick={() => setProblem(null)}>
                {t.filesEdit.keepEditing}
              </button>
            </span>
          </div>
        ) : (
          <p className="error-line small" role="alert">
            {problem.message}
          </p>
        ))}
      <textarea
        ref={area}
        className="file-editor-text"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (!isSaveKey(e)) return;
          e.preventDefault();
          void save();
        }}
        aria-label={t.filesEdit.editorLabel(name)}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        // Prose wraps; code and tables (a CSV's rows) keep a line to a line.
        wrap={isMarkdown(name) || /\.txt$/i.test(name) ? 'soft' : 'off'}
      />
      {asking && (
        <DiscardConfirm
          onDiscard={() => {
            setAsking(false);
            discard();
          }}
          onKeep={() => setAsking(false)}
        />
      )}
    </div>
  );
}

/** An arrow up out of a tray: send a file. */
function UploadIcon({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M12 15V4M7 9l5-5 5 5" />
      <path d="M5 20h14" />
    </svg>
  );
}

/** Whether this browser can pick a folder (`canPickFolders` in `attachments.ts`). */
function browserPicksFolders(): boolean {
  if (typeof document === 'undefined') return false;
  return canPickFolders({
    attribute: 'webkitdirectory' in document.createElement('input'),
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    touchScreen: isTouchScreen(),
    iteratorHelpers: typeof (globalThis as { Iterator?: { prototype?: { map?: unknown } } }).Iterator?.prototype?.map === 'function',
  });
}

/** Why a picked file or folder was not sent, for the user. */
function refusalText(t: Messages, r: UploadRefusal): string {
  switch (r.why) {
    case 'name':
      return `${t.filesEdit.badName(r.name)}${t.filesEdit.sentenceGap}${t.filesEdit.nameProblem[r.problem]}`;
    case 'size':
      return t.filesEdit.refusedSize(r.name, FILE_EDIT_LIMITS.maxUploadBytes / 1024 / 1024);
    case 'duplicate':
      return t.filesEdit.refusedDuplicate(r.name);
    case 'isFolder':
      return t.filesEdit.refusedIsFolder(r.name);
    case 'isFile':
      return t.filesEdit.refusedIsFile(r.conflict);
    case 'tooMany':
      return t.filesEdit.refusedTooMany(FILE_EDIT_LIMITS.maxUploadFiles);
    case 'tooDeep':
      return t.filesEdit.refusedTooDeep(FILE_EDIT_LIMITS.maxUploadDepth);
  }
}

/**
 * The Upload button in the Files panel: offers Files… or Folder… from a menu where the browser can
 * pick a folder, or opens the file picker directly otherwise.
 */
function FileUploadPicker({
  folderName,
  disabled,
  onFiles,
  onFolder,
}: {
  folderName: string;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  onFolder: (files: File[]) => void;
}) {
  const t = useT();
  const filePicker = useRef<HTMLInputElement>(null);
  const folderPicker = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [folders] = useState(browserPicksFolders);
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<{ top: number; left: number } | null>(null);

  const close = (focusButton = false) => {
    setOpen(false);
    setPlace(null);
    if (focusButton) button.current?.focus();
  };

  useEffect(() => {
    if (disabled && open) close(false);
  }, [disabled, open]);

  useLayoutEffect(() => {
    if (!open || !menu.current || !button.current) return;
    const b = button.current.getBoundingClientRect();
    const m = menu.current.getBoundingClientRect();
    const room = 8;
    const below = b.bottom + 6;
    const top = below + m.height > window.innerHeight - room ? Math.max(room, b.top - 6 - m.height) : below;
    const left = Math.max(room, Math.min(b.left, window.innerWidth - m.width - room));
    setPlace({ top, left });
  }, [open]);

  const placed = place !== null;
  useEffect(() => {
    if (!open || !placed) return;
    menu.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
  }, [open, placed]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    const scrolled = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) close(false);
    };
    const resized = () => close(false);
    document.addEventListener('pointerdown', away);
    document.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', resized);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', resized);
    };
  }, [open]);

  const pick = (input: HTMLInputElement | null) => {
    close(true);
    input?.click();
  };

  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === 'Escape') {
      // Only the menu closes, not the Files dialog.
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      close(true);
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      items[(at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      items[e.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (e.key === 'Tab') {
      close(false);
    }
  };

  return (
    <span className="file-upload-picker">
      <button
        ref={button}
        type="button"
        className="ghost small-button file-action-icon"
        disabled={disabled}
        onClick={() => (folders ? (open ? close(false) : setOpen(true)) : filePicker.current?.click())}
        onKeyDown={(e) => {
          if (!folders || open || disabled || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
          e.preventDefault();
          setOpen(true);
        }}
        aria-label={folders ? t.filesEdit.uploadFilesOrFolder : t.filesEdit.upload}
        title={folders ? t.filesEdit.uploadFilesOrFolderHint(folderName) : t.filesEdit.uploadHint(folderName)}
        {...(folders ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': open } : {})}
      >
        <UploadIcon />
      </button>
      {open && (
        <div
          ref={menu}
          className="file-upload-menu"
          role="menu"
          aria-label={t.filesEdit.uploadFilesOrFolder}
          onKeyDown={onMenuKey}
          style={place ? { top: place.top, left: place.left } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => pick(filePicker.current)}>
            <UploadIcon size={15} />
            {t.filesEdit.uploadFiles}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => pick(folderPicker.current)}>
            <FolderIcon size={15} />
            {t.filesEdit.uploadFolder}
          </button>
        </div>
      )}
      <input
        ref={filePicker}
        type="file"
        multiple
        hidden
        aria-label={t.filesEdit.uploadHint(folderName)}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          onFiles(files);
        }}
      />
      {folders && (
        <input
          ref={(el) => {
            folderPicker.current = el;
            // A folder picker (as `webkitdirectory` in markup: React does not know the attribute).
            el?.setAttribute('webkitdirectory', '');
          }}
          type="file"
          hidden
          aria-label={t.filesEdit.uploadFilesOrFolderHint(folderName)}
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            e.target.value = '';
            onFolder(files);
          }}
        />
      )}
    </span>
  );
}

/**
 * New file, upload (files and folders) and delete for the folder on screen: their buttons (`buttons`,
 * for the row of the folder's actions), the new file's name and what they say (`panel`, below it), the
 * handlers that take files and folders dropped on the list (`dropProps`, `dropping` while files are over
 * it), and `remove`, which deletes one of the folder's files or folders once the user agreed. In a root
 * the panel may not write in (`readOnly`), there are no buttons and the panel says why.
 */
export function useFolderWrites({
  convId,
  root,
  dir,
  folderName,
  entries,
  writable,
  readOnly,
  onWritten,
  onCreated,
  onDeleted,
}: {
  convId: string;
  root: string;
  dir: string;
  folderName: string;
  entries: FileEntry[];
  writable: boolean;
  readOnly?: string;
  /** Files were written into the folder: list it again. */
  onWritten: () => void;
  /** A new file was made, to open for editing. */
  onCreated: (path: string) => void;
  /** A file or folder was deleted (the root it was in, and its path): the file on screen goes when it was it or in it. */
  onDeleted: (root: string, path: string) => void;
}): {
  buttons: ReactNode;
  panel: ReactNode;
  dropProps: Record<string, (e: DragEvent) => void>;
  dropping: boolean;
  remove: (entry: FileEntry) => void;
  busy: boolean;
} {
  const t = useT();
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [dropping, setDropping] = useState(false);
  /** Stop background uploads and prompts if the dialog closes, and avoid writing status onto another folder. */
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const location = useRef(`${convId}\0${root}\0${dir}`);
  location.current = `${convId}\0${root}\0${dir}`;

  // Another folder, another root: what was said was about the last one.
  useEffect(() => {
    setStatus('');
    setErrors([]);
    setCreating(false);
  }, [root, dir]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    const problem = newFileProblem(name, entries);
    if (problem) {
      setErrors([problem === 'exists' ? t.filesEdit.exists(name) : `${t.filesEdit.badName(name)} ${t.filesEdit.nameProblem[problem]}`]);
      return;
    }
    setBusy(true);
    setErrors([]);
    try {
      const path = joinPath(dir, name);
      await api.saveFile(convId, { root, path, text: '', version: null });
      setCreating(false);
      setNewName('');
      onWritten();
      onCreated(path);
    } catch (err) {
      setErrors([(err as Error).message]);
    } finally {
      setBusy(false);
    }
  };

  /** Sends `files` (and empty folders) into the folder one at a time, replacing existing files only once the user agreed. */
  const upload = async (
    picked: PickedFile[],
    files: (File | null)[],
    opts: { skippedGit?: boolean; truncated?: boolean; readErrors?: string[]; alreadyBusy?: boolean } = {},
  ) => {
    if (!mounted.current || (busy && !opts.alreadyBusy)) return;
    const targetLoc = `${convId}\0${root}\0${dir}`;
    const onSameFolder = () => mounted.current && location.current === targetLoc;
    if (!writable) {
      if (onSameFolder()) setErrors(readOnly ? [readOnly] : []);
      if (opts.alreadyBusy && mounted.current) {
        setBusy(false);
        if (onSameFolder()) setStatus('');
      }
      return;
    }
    const plan = uploadPlan(picked, entries);
    const problems = plan.refused.filter((r, i, all) => {
      if (r.why === 'tooMany' || r.why === 'tooDeep') return all.findIndex((x) => x.why === r.why) === i;
      if (r.why === 'isFile') return all.findIndex((x) => x.why === 'isFile' && x.conflict === r.conflict) === i;
      return true;
    });
    const said = [...(opts.readErrors ?? []).map((p) => t.filesEdit.folderReadFailed(p)), ...problems.map((r) => refusalText(t, r))];
    if (opts.truncated && !problems.some((r) => r.why === 'tooMany')) {
      said.push(t.filesEdit.refusedTooMany(FILE_EDIT_LIMITS.maxUploadFiles));
    }
    const replace = plan.replaces.length > 0 && confirm(t.filesEdit.replaceConfirm(plan.replaces));
    const send = plan.send.filter((s) => !s.replace || replace);
    if (onSameFolder()) setErrors(said);
    if (!send.length) {
      if (opts.alreadyBusy && mounted.current) {
        setBusy(false);
        if (onSameFolder()) setStatus('');
      }
      return;
    }
    setBusy(true);
    let doneFiles = 0;
    let doneFolders = 0;
    let replaceNested: boolean | undefined;
    try {
      for (const [n, item] of send.entries()) {
        if (!mounted.current) break;
        if (onSameFolder()) setStatus(t.filesEdit.uploading(n + 1, send.length, item.path));
        try {
          if (item.emptyFolder) {
            await api.createFolder(convId, { root, dir, path: item.path });
            doneFolders++;
            continue;
          }
          const file = files[item.index];
          if (!file) throw new Error(t.filesEdit.folderReadFailed(item.path));
          const data = await toBase64(file);
          if (!mounted.current) break;
          const request = { root, dir, ...(item.subdir ? { subdir: item.subdir } : {}), name: item.name, data };
          const forceReplace = item.replace || (Boolean(item.subdir) && replaceNested === true);
          try {
            await api.uploadFile(convId, { ...request, replace: forceReplace });
          } catch (err) {
            if (!mounted.current) break;
            // A file of that name the list did not show (inside an existing folder, another letter case, or new since).
            if (!(err instanceof ApiError && err.code === FILE_EXISTS) || forceReplace) throw err;
            if (item.subdir) {
              if (replaceNested === undefined) {
                const moreNested = send.slice(n + 1).some((x) => !x.emptyFolder && Boolean(x.subdir));
                replaceNested = confirm(moreNested ? t.filesEdit.replaceInFolder(item.path) : t.filesEdit.replaceOne(item.path));
              }
              if (!replaceNested) continue;
              await api.uploadFile(convId, { ...request, replace: true });
            } else {
              if (!confirm(t.filesEdit.replaceOne(item.path))) throw err;
              await api.uploadFile(convId, { ...request, replace: true });
            }
          }
          doneFiles++;
        } catch (err) {
          said.push(`${item.path}: ${(err as Error).message}`);
          if (onSameFolder()) setErrors([...said]);
          // A run writes in the folder: the others would be refused too.
          if (err instanceof ApiError && err.code === FOLDER_BUSY) break;
        }
      }
    } finally {
      if (mounted.current) {
        setBusy(false);
        const total = doneFiles + doneFolders;
        if (onSameFolder()) setStatus(total ? t.filesEdit.uploaded(doneFiles, doneFolders, Boolean(opts.skippedGit)) : '');
        if (total) onWritten();
      }
    }
  };

  /** Uploads a folder chosen from `<input webkitdirectory>`, noting when it has no uploadable files. */
  const uploadFolderSelection = (selected: File[]) => {
    if (busy) return;
    if (!writable) {
      setErrors(readOnly ? [readOnly] : []);
      return;
    }
    if (!selected.length) {
      setStatus('');
      setErrors([t.filesEdit.folderEmpty]);
      return;
    }
    const { picked, files, skippedGit } = pickedFromFolderUpload(selected);
    if (!picked.length) {
      setStatus('');
      setErrors([t.filesEdit.folderEmpty]);
      return;
    }
    void upload(picked, files, { skippedGit });
  };

  /** Deletes one of the folder's entries once the user agreed: a folder with all it holds, a link as a link. */
  const remove = async (entry: FileEntry) => {
    if (busy || !writable) return;
    const ask = entry.link
      ? t.filesEdit.deleteLinkConfirm(entry.name)
      : entry.kind === 'dir'
        ? t.filesEdit.deleteFolderConfirm(entry.name)
        : t.filesEdit.deleteFileConfirm(entry.name);
    if (!confirm(ask)) return;
    const path = joinPath(dir, entry.name);
    setBusy(true);
    setErrors([]);
    setStatus(t.filesEdit.deleting(entry.name));
    try {
      await api.deleteFile(convId, { root, path });
      setStatus(t.filesEdit.deleted(entry.name));
      onDeleted(root, path);
    } catch (err) {
      setStatus('');
      setErrors([(err as Error).message]);
    } finally {
      setBusy(false);
      // Also after a refusal: a folder may be gone in part.
      onWritten();
    }
  };

  const hasFiles = (e: DragEvent) => [...e.dataTransfer.types].includes('Files');
  const dropProps = {
    onDragEnter: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      if (writable) setDropping(true);
    },
    onDragOver: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = writable ? 'copy' : 'none';
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false);
    },
    // Taken here also where the panel may not write, so that the browser does not open the file instead.
    onDrop: (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setDropping(false);
      if (busy) return;
      if (!writable) {
        setErrors(readOnly ? [readOnly] : []);
        return;
      }
      // Capture entries synchronously: DataTransfer items are cleared once the drop handler returns.
      const rawItems = [...(e.dataTransfer.items ?? [])].filter((i) => i.kind === 'file');
      if (!rawItems.length) {
        const dropped = [...e.dataTransfer.files];
        void upload(
          dropped.map((f) => ({ name: f.name, size: f.size })),
          dropped,
        );
        return;
      }
      const captured: DroppedUploadItem[] = rawItems.map((i) => ({
        entry: (i.webkitGetAsEntry?.() ?? null) as DroppedEntry | null,
        file: i.getAsFile(),
      }));
      if (!captured.some((c) => c.entry?.isDirectory)) {
        const dropped = captured.map((c) => c.file).filter((f): f is File => f !== null);
        void upload(
          dropped.map((f) => ({ name: f.name, size: f.size })),
          dropped,
        );
        return;
      }
      const dropLoc = `${convId}\0${root}\0${dir}`;
      setBusy(true);
      setErrors([]);
      setStatus(t.filesEdit.readingFolder);
      void readDroppedUploads(captured).then(
        ({ picked, files, skippedGit, truncated, readErrors }) => {
          if (!mounted.current) return;
          return upload(picked, files, { skippedGit, truncated, readErrors, alreadyBusy: true });
        },
        () => {
          if (!mounted.current) return;
          setBusy(false);
          if (location.current === dropLoc) {
            setStatus('');
            setErrors([t.filesEdit.folderReadFailed(folderName)]);
          }
        },
      );
    },
  };

  const closeForm = () => {
    setCreating(false);
    setErrors([]);
  };
  const buttons = writable && (
    <>
      {/* Icons, named for screen readers and in their tooltips: the row keeps to one line in the narrow list column. */}
      <button
        type="button"
        className="ghost small-button file-action-icon"
        disabled={busy}
        onClick={() => {
          setCreating((c) => !c);
          setErrors([]);
        }}
        aria-expanded={creating}
        aria-label={t.filesEdit.newFile}
        title={t.filesEdit.newFile}
      >
        <PlusIcon size={14} />
      </button>
      <FileUploadPicker
        folderName={folderName}
        disabled={busy}
        onFiles={(files) =>
          void upload(
            files.map((f) => ({ name: f.name, size: f.size })),
            files,
          )
        }
        onFolder={uploadFolderSelection}
      />
    </>
  );
  const panel = (
    <>
      {!writable && readOnly && <p className="muted small">{readOnly}</p>}
      {creating && (
        <form className="file-new" onSubmit={(e) => void create(e)}>
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t.filesEdit.newFilePlaceholder}
            aria-label={t.filesEdit.newFileName}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(e) => {
              // Escape closes this form, not the dialog.
              if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              closeForm();
            }}
          />
          <button type="submit" className="primary small-button" disabled={busy || !newName.trim()}>
            {t.filesEdit.create}
          </button>
          <button type="button" className="ghost small-button" onClick={closeForm}>
            {t.common.cancel}
          </button>
        </form>
      )}
      {status && (
        <p className="muted small" role="status">
          {status}
        </p>
      )}
      {errors.length > 0 && (
        <ul className="file-write-errors error-line small" role="alert">
          {errors.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
    </>
  );
  return { buttons, panel, dropProps, dropping, remove: (entry) => void remove(entry), busy };
}

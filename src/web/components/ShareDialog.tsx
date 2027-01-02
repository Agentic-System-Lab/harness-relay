import { useEffect, useId, useRef, useState } from 'react';
import {
  GH_MISSING,
  SHARE_FILES_MAX,
  SHARE_FILES_MAX_BYTES,
  SHARE_FILE_MAX_BYTES,
  SHARE_FILE_REFUSED,
  SHARE_MAX_BYTES,
  type Conversation,
  type GH_SIGNED_OUT,
  type ShareFileInfo,
  type ShareFileRef,
  type SharedPage,
} from '../../shared/types';
import { ApiError, api } from '../api';
import { conversationMarkdown, speaker } from '../copy';
import { useI18n } from '../i18n';
import { settingsHref } from '../route';
import { megabytesOver, shareSize } from '../../shared/share';
import { chosenFileRefs, fileSelection, ghProblem, looksSecret, messagesUpTo, nextFileSelection, stillStreaming } from '../share';
import { ShareTooLargeError, linkedFiles, sharePage } from '../sharePage';
import { CopyButton } from './CopyButton';
import { DialogShell } from './DialogShell';
import { GhHelp } from './GhHelp';
import { useLookupMemberProfile, useMemberAvatars, useMemberProviders } from './MemberAvatar';
import { CopyIcon, ShareIcon } from './icons';

interface Props {
  conv: Conversation;
  /**
   * The agent reply it was opened from: up to and including it by default, or the whole conversation
   * if the user picks that; without it, the whole conversation.
   */
  upTo?: string;
  /** ChatView's root element: the page is made from the chat on screen. */
  chat: () => HTMLElement | null;
  onClose: () => void;
}

type Phase = 'idle' | 'preparing' | 'uploading' | 'done';

/** The same links, in the same order. */
const sameRefs = (a: ShareFileRef[], b: ShareFileRef[]) =>
  a.length === b.length && a.every((r, i) => r.messageId === b[i]!.messageId && r.path === b[i]!.path);

/**
 * The files the shared messages link to, as the server found them (`refs`: the links asked about), and
 * which are chosen. `checking`: they are being checked again (the list stays until the answer comes).
 */
interface LinkedFiles {
  refs: ShareFileRef[];
  list: ShareFileInfo[];
  chosen: boolean[];
  /** They could not be checked: none goes along. */
  error?: string;
  checking?: boolean;
}

const NO_FILES: LinkedFiles = { refs: [], list: [], chosen: [] };

/**
 * Share the conversation, or the part of it up to one reply, without tool calls and thinking: put it on
 * the web as a page that looks like the chat (a secret gist, on Harness Relay's viewer), or copy it as
 * Markdown. The files its replies link to can go along, in a second secret gist, for anyone with the
 * link to download. The link, once made, shows in the dialog itself (design §11.1).
 */
export function ShareDialog({ conv, upTo: replyId, chat, onClose }: Props) {
  const { t, lang } = useI18n();
  const s = t.share;
  const avatarsEnabled = useMemberAvatars();
  const lookupProfile = useLookupMemberProfile();
  const providers = useMemberProviders();
  const scopeName = useId();
  const [phase, setPhase] = useState<Phase>('idle');
  const [link, setLink] = useState<SharedPage>();
  const [notes, setNotes] = useState<string[]>([]);
  const [error, setError] = useState<{ message: string; tooLarge?: boolean }>();
  /** The GitHub CLI is missing or not signed in: what to do about it is shown instead of the error. */
  const [gh, setGh] = useState<typeof GH_MISSING | typeof GH_SIGNED_OUT>();

  // Who wrote the reply it was opened from, as when the dialog opened: still named once that reply is gone.
  const [name] = useState(() => {
    const reply = replyId ? conv.messages.find((m) => m.id === replyId) : undefined;
    return reply ? speaker(reply, conv.agents).name : undefined;
  });
  /** Opened from a reply: the whole conversation instead, if the user picks it. */
  const [whole, setWhole] = useState(false);
  const upTo = whole ? undefined : replyId;
  // Undefined once the reply it is up to is gone (retried or edited away).
  const range = messagesUpTo(conv.messages, upTo);
  const streaming = range !== undefined && stillStreaming(range);
  const markdown = () => (range ? conversationMarkdown({ ...conv, messages: range }, t) : '');

  // The files the shared replies link to, checked again when those replies change (or after a share
  // was refused for one), the user's choices kept: null until they are first checked.
  const [files, setFiles] = useState<LinkedFiles | null>(() => {
    // Nothing to check when no reply links a file: say nothing about files, not even for a moment.
    const el = chat();
    return el && range && linkedFiles({ chat: el, messages: conv.messages, upTo, convId: conv.id }).length ? null : NO_FILES;
  });
  const [recheck, setRecheck] = useState(0);
  /** The links last asked about (and for which recheck), and the latest request: only its answer counts. */
  const asked = useRef<{ refs: ShareFileRef[]; recheck: number } | undefined>(undefined);
  const request = useRef(0);
  const last = range?.[range.length - 1];
  useEffect(() => {
    if (!range || streaming) return;
    const el = chat();
    const refs = el ? linkedFiles({ chat: el, messages: conv.messages, upTo, convId: conv.id }) : [];
    // The same links as before: what the user chose stays.
    if (asked.current && asked.current.recheck === recheck && sameRefs(asked.current.refs, refs)) return;
    asked.current = { refs, recheck };
    const n = ++request.current;
    if (!refs.length) {
      setFiles(NO_FILES);
      return;
    }
    setFiles((f) => f && { ...f, checking: true });
    api.shareFiles(conv.id, refs, upTo).then(
      (r) => {
        if (n !== request.current) return;
        // A file seen before keeps what the user chose for it.
        setFiles((f) => ({ refs, list: r.files, chosen: nextFileSelection(r.files, f && !f.error ? f : undefined) }));
      },
      (e: Error) => {
        if (n !== request.current) return;
        setFiles({ ...NO_FILES, error: e.message });
      },
    );
    // The replies it holds, as they are now: a new or rewritten one (or a finished stream) may link others.
  }, [conv.id, upTo, range?.length, last?.id, last?.status, streaming, recheck]);
  const selection = files ? fileSelection(files.list, files.chosen) : { count: 0, bytes: 0 };
  const toggle = (i: number) => setFiles((f) => f && { ...f, chosen: f.chosen.map((v, j) => (j === i ? !v : v)) });

  // One at a time: a click, and the gh sign-in's own retry (`GhHelp`), may come together.
  const creating = useRef(false);
  const canCreate = phase === 'idle' && Boolean(range) && !streaming && Boolean(files) && !files?.checking && selection.over === undefined;
  // As it is when the sign-in's retry comes, not when the help last rendered.
  const canCreateNow = useRef(canCreate);
  canCreateNow.current = canCreate;
  const create = async () => {
    const el = chat();
    if (!el || creating.current) return;
    creating.current = true;
    setError(undefined);
    setGh(undefined);
    setNotes([]);
    setPhase('preparing');
    try {
      const take = files && !files.error ? chosenFileRefs(files.refs, files.list, files.chosen) : [];
      const page = await sharePage({
        chat: el,
        messages: conv.messages,
        pause: conv.pause,
        agents: conv.agents,
        providers,
        avatarsEnabled,
        lookupProfile,
        sideFollowUps: conv.sideFollowUps,
        title: conv.title,
        upTo,
        t,
        lang,
        convId: conv.id,
        files: take,
      });
      const said: string[] = [];
      if (page.shrunk) said.push(t.share.shrunk(shareSize(SHARE_MAX_BYTES)));
      if (page.dropped > 0) said.push(t.share.dropped(page.dropped, shareSize(SHARE_MAX_BYTES)));
      setNotes(said);
      setPhase('uploading');
      const shared = await api.share(conv.id, page.html, upTo, take);
      if (shared.files) setNotes([...said, t.share.files.included(shared.files)]);
      setLink(shared);
      setPhase('done');
    } catch (e) {
      const problem = ghProblem(e);
      if (problem) setGh(problem);
      else
        setError(
          e instanceof ShareTooLargeError
            ? { message: t.share.tooLarge(megabytesOver(e.bytes), shareSize(SHARE_MAX_BYTES)), tooLarge: true }
            : { message: (e as Error).message },
        );
      // A file changed since it was checked: check them all again.
      if (e instanceof ApiError && e.code === SHARE_FILE_REFUSED) setRecheck((n) => n + 1);
      setPhase('idle');
    } finally {
      creating.current = false;
    }
  };

  const busy = phase === 'preparing' || phase === 'uploading';
  const showFiles = files === null ? range && !streaming : files.error || files.list.length > 0 || files.checking;
  const scopeChoice = Boolean(replyId && name) && !link;
  // The dialog opens before its files are checked, its main button off: once it can be pressed, it takes the
  // focus the dialog was given meanwhile (a disabled button cannot have it).
  const primary = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (canCreate && !scopeChoice && document.activeElement?.getAttribute('role') === 'dialog') primary.current?.focus();
  }, [canCreate, scopeChoice]);

  return (
    <DialogShell
      title={s.title}
      className="share-dialog"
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
            <button
              type="button"
              className="primary relay-dialog-primary share-action"
              disabled={!canCreate}
              onClick={create}
              ref={primary}
              data-autofocus={scopeChoice ? undefined : true}
            >
              <ShareIcon size={15} />
              <span>{busy ? s.creating : s.create}</span>
            </button>
          </>
        )
      }
    >
      <p className="relay-dialog-intro">{s.intro}</p>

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
      ) : scopeChoice ? (
        <fieldset className="choice-cards share-scope" disabled={busy}>
          <legend>{s.scope}</legend>
          <label className="choice-card">
            <input type="radio" name={scopeName} checked={!whole} onChange={() => setWhole(false)} data-autofocus={!whole || undefined} />
            <span className="choice-card-text">
              <strong>{s.scopeUpToTitle(name!)}</strong>
              <small>{s.scopeUpTo(name!)}</small>
            </span>
          </label>
          <label className="choice-card">
            <input type="radio" name={scopeName} checked={whole} onChange={() => setWhole(true)} data-autofocus={whole || undefined} />
            <span className="choice-card-text">
              <strong>{s.scopeAllTitle}</strong>
              <small>{s.scopeAllHint}</small>
            </span>
          </label>
        </fieldset>
      ) : (
        range && <p className="muted small share-scope">{s.scopeAll}</p>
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
                        onChange={() => toggle(i)}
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
      {!range && (
        <p className="error-line" role="alert">
          {s.gone}
        </p>
      )}
      {streaming && phase === 'idle' && !link && <p className="muted small">{s.streaming}</p>}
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
            <button type="button" className="ghost small-button" disabled={!canCreate} onClick={create}>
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
            disabled={!range}
          />
        </p>
      )}
      {!link && (
        <details className="dialog-details">
          <summary>{t.dialogs.details}</summary>
          <p>{s.linkHint}</p>
        </details>
      )}
    </DialogShell>
  );
}

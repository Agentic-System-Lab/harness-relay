import { useEffect, useMemo, useReducer, useRef, useState, type ClipboardEvent, type DragEvent } from 'react';
import {
  REPORT_SCREENSHOT_EXTENSIONS,
  REPORT_SCREENSHOT_LIMITS,
  type AboutInfo,
  type GH_MISSING,
  type GH_SIGNED_OUT,
  type ProviderStatus,
} from '../../shared/types';
import { ApiError, api } from '../api';
import { copyText } from '../copy';
import { useI18n } from '../i18n';
import {
  EMPTY_REPORT,
  GMAIL_MAX,
  MAILTO_MAX,
  REPORT_DESCRIPTION_MAX,
  REPORT_EMAIL,
  REPORT_KINDS,
  REPORT_SUBJECT_MAX,
  fitLink,
  gmailUrl,
  infoLines,
  mailtoUrl,
  reportBody,
  reportReady,
  reportState,
  reportSubject,
  reportText,
  countsAsSent,
  sentLinks,
  uploadUnlinked,
  screenshotProblem,
  ShotUploads,
  type MailLink,
  type ReportDraft,
  type ReportKind,
  type Sent,
} from '../report';
import { ghProblem } from '../share';
import { isAppWindow } from '../update';
import { formatBytes, toBase64 } from '../util';
import { CopyButton } from './CopyButton';
import { DialogShell } from './DialogShell';
import { GhHelp } from './GhHelp';
import { CopyIcon, MailIcon } from './icons';
import { Loading } from './Loading';

/** A screenshot added to the report: only the File lives across dialog closes; preview object URLs are scoped to mount. */
interface Shot {
  id: string;
  file: File;
}

/**
 * What was typed and added, kept while the page is open, so closing the dialog by mistake loses
 * nothing; and the screenshots' upload, which goes on when the dialog closes (src/web/report.ts).
 * Forgotten once the report was sent and the dialog closed (an upload stays on GitHub: the mail links
 * to it).
 */
let kept: ReportDraft = EMPTY_REPORT;
let keptShots: Shot[] = [];
const uploads = new ShotUploads({
  upload: (images) => api.uploadScreenshots(images),
  remove: (id) => api.removeScreenshots(id),
  // Not known to the server (it restarted): its message says to delete the gist on GitHub.
  gone: (err) => err instanceof ApiError && err.status === 404,
});

function forget() {
  kept = EMPTY_REPORT;
  keptShots = [];
  uploads.forget();
}

interface Props {
  /** Each CLI's status, as the sidebar has it: their versions go along with the report. */
  providers: ProviderStatus[];
  /** Optional starting tab when opened from a specific context (e.g. 'idea' from scenario tool kits). */
  initialKind?: ReportKind;
  onClose: () => void;
}

/**
 * Report a problem or an idea by email: the user's mail app (or Gmail) opens with the mail filled in,
 * for them to send. Screenshots, which a mail link cannot carry, go up to GitHub as a secret gist when
 * the user uploads them, and the mail links to it. Rendered on the page's body, as the sidebar it is
 * opened from is moved on a phone (a transform), which would carry a fixed dialog with it.
 */
export function ReportDialog({ providers, initialKind, onClose }: Props) {
  const { t, lang } = useI18n();
  const r = t.report;
  const picker = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<ReportDraft>(() => (initialKind ? { ...kept, kind: initialKind } : kept));
  const [shots, setShots] = useState<Shot[]>(keptShots);
  // Reconcile object URLs incrementally so adding/removing one shot never flickers unchanged thumbnails,
  // and revoke every preview URL when the dialog unmounts.
  const shotUrlMap = useRef(new Map<string, string>());
  const [shotUrls, setShotUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    const map = shotUrlMap.current;
    const keepIds = new Set(shots.map((s) => s.id));
    for (const [id, url] of map) {
      if (!keepIds.has(id)) {
        URL.revokeObjectURL(url);
        map.delete(id);
      }
    }
    for (const s of shots) {
      if (!map.has(s.id)) map.set(s.id, URL.createObjectURL(s.file));
    }
    setShotUrls(Object.fromEntries(map));
  }, [shots]);
  useEffect(
    () => () => {
      for (const url of shotUrlMap.current.values()) URL.revokeObjectURL(url);
      shotUrlMap.current.clear();
    },
    [],
  );
  // The upload, and what goes on (uploading, removing), as `uploads` has them.
  const [, uploadsChanged] = useReducer((n: number) => n + 1, 0);
  useEffect(() => uploads.subscribe(uploadsChanged), []);
  const upload = uploads.done;
  const busy = uploads.busy;
  /** Why images could not be added. */
  const [notice, setNotice] = useState('');
  /** Why the upload, or removing it, failed. */
  const [failure, setFailure] = useState('');
  /** The GitHub CLI could not be used for it (missing, or signed out), and which of the two to do again. */
  const [gh, setGh] = useState<{ problem: typeof GH_MISSING | typeof GH_SIGNED_OUT; action: 'upload' | 'remove' }>();
  /** undefined while it loads; null when it could not be loaded (the report goes without it). */
  const [about, setAbout] = useState<AboutInfo | null>();
  const [sent, setSent] = useState<Sent>();

  const close = () => {
    if (countsAsSent(sent)) forget();
    onClose();
  };
  /** Whether the dialog is still open, for what an upload says once it is done (set on each mount: StrictMode mounts twice). */
  const live = useRef(true);
  const restoreFocus = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  useEffect(() => {
    kept = draft;
    keptShots = shots;
  }, [draft, shots]);
  useEffect(() => {
    let live = true;
    api.about().then(
      (a) => live && setAbout(a),
      () => live && setAbout(null),
    );
    return () => {
      live = false;
    };
  }, []);

  const update = (patch: Partial<ReportDraft>) => setDraft((d) => ({ ...d, ...patch }));
  const info = useMemo(() => infoLines({ about, providers, userAgent: navigator.userAgent, lang }, t), [about, providers, lang, t]);
  const { editable, waiting, ready } = reportState({
    draft,
    shots: shots.length,
    uploaded: !!upload,
    busy: !!busy,
    aboutKnown: about !== undefined,
  });
  const subject = reportSubject(draft, t);
  const body = reportBody(draft, info, t, upload?.url);
  const whole = () => reportText(REPORT_EMAIL, subject, body, t);

  const addShots = (files: File[]) => {
    if (!editable || !files.length) return;
    let problem = '';
    const added: Shot[] = [];
    for (const file of files) {
      const why = screenshotProblem(file, shots.length + added.length);
      if (why === 'tooMany') {
        problem = r.shots.tooMany(REPORT_SCREENSHOT_LIMITS.maxFiles);
        break;
      }
      if (why === 'notImage') problem = r.shots.notImage(file.name);
      else if (why === 'tooLarge') problem = r.shots.tooLarge(file.name, formatBytes(REPORT_SCREENSHOT_LIMITS.maxBytes));
      else added.push({ id: crypto.randomUUID(), file });
    }
    setNotice(problem);
    setFailure('');
    setShots((prev) => [...prev, ...added]);
  };

  const removeShot = (id: string) => {
    setShots((prev) => prev.filter((s) => s.id !== id));
    setNotice('');
    setFailure('');
    // Another screenshot changes nothing for gh (a sign-in may be under way); none left, nothing to upload.
    if (shots.length <= 1) setGh(undefined);
  };

  /**
   * Says why it failed while the dialog is open: a GitHub CLI that is missing or signed out gets the
   * share dialog's help, with its sign-in (`GhHelp`), anything else its own words.
   */
  const failed = (action: 'upload' | 'remove') => (err: unknown) => {
    if (!live.current) return;
    const problem = ghProblem(err);
    if (problem) setGh({ problem, action });
    else setFailure((err as Error).message);
  };
  // Opened again while the screenshots go up: says how that upload went.
  useEffect(() => {
    uploads.pending?.catch(failed('upload'));
  }, []);

  const uploadShots = () => {
    setNotice('');
    setFailure('');
    setGh(undefined);
    uploads.upload(() => Promise.all(shots.map((s) => toBase64(s.file)))).catch(failed('upload'));
  };

  const removeUpload = () => {
    setFailure('');
    setGh(undefined);
    uploads.remove().catch(failed('remove'));
  };

  // Images pasted anywhere in the dialog, or dropped on it, become screenshots.
  const onPaste = (e: ClipboardEvent) => {
    const images = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (!images.length) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    addShots(images);
  };
  const onDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  const onDrop = (e: DragEvent) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    addShots([...e.dataTransfer.files]);
  };

  /**
   * Opens `link`; a report too long for it goes on the clipboard, for the user to paste (started first,
   * and the link opened at once after, both while the click still counts as the user's). In the desktop
   * app's window, a mail link goes through its window handler (to the mail app); a page cannot move to it.
   */
  const open = async (link: MailLink, how: 'mail' | 'gmail') => {
    const copied = link.cut ? copyText(whole()) : undefined;
    if (how === 'gmail' || isAppWindow(navigator.userAgent)) window.open(link.url, '_blank', 'noopener,noreferrer');
    else window.location.href = link.url;
    const went: Sent = copied ? ((await copied) ? 'cut' : 'cutCopyFailed') : how;
    // The mail links to the upload done now, if any (it stays on GitHub): not when it holds no report.
    if (countsAsSent(went)) uploads.sent();
    setSent(went);
  };
  const sendMail = () =>
    open(
      fitLink((s, b) => mailtoUrl(REPORT_EMAIL, s, b), subject, body, r.mail.pasteHere, MAILTO_MAX),
      'mail',
    );
  const sendGmail = () =>
    open(
      fitLink((s, b) => gmailUrl(REPORT_EMAIL, s, b), subject, body, r.mail.pasteHere, GMAIL_MAX),
      'gmail',
    );

  // Closing keeps what was typed (`kept`), so it never asks first: nothing would be lost.
  return (
    <DialogShell
      title={r.title}
      wide
      portal
      className="report-dialog"
      onClose={close}
      restoreFocus={restoreFocus}
      dialogProps={{ onPaste, onDragOver, onDrop }}
      footer={(cancel) => (
        <>
          {/* Kept at the bottom of the dialog while the rest scrolls above it (a phone's screen is short
              for all of it): the ways to send, in reach from anywhere, and what sending did, in sight. */}
          <div className="report-foot">
            {waiting && reportReady(draft) && <p className="small warn-text">{r.shots.uploadFirst}</p>}
            {sent && (
              <p className={sent === 'cutCopyFailed' ? 'small warn-text' : 'small report-sent'} role="status">
                {sentLinks(sent, upload?.id, uploads.linkedId) ? r.sentLinked[sent] : r.sent[sent]}
              </p>
            )}
            {uploadUnlinked(sent, upload?.id, uploads.linkedId) && (
              <p className="small warn-text" role="status">
                {r.shots.notLinked}
              </p>
            )}
            <div className="report-alt">
              <span className="muted small report-alt-label" title={r.noMailApp}>
                {r.noMailApp}
              </span>
              <button type="button" className="ghost small-button" disabled={!ready} onClick={sendGmail}>
                {r.gmail}
              </button>
              <CopyButton
                className="ghost small-button report-copy"
                label={r.copy}
                // Its name where a narrow footer shows the icon alone (styles.css, .report-copy).
                title={r.copy}
                icon={<CopyIcon size={14} />}
                text={whole}
                // Copied to send by hand, it counts as sent: the mail links to the upload done now, which then
                // stays on GitHub, and the report is forgotten once the dialog closes. Not when copying failed.
                onDone={(copied) => {
                  if (!copied) return;
                  uploads.sent();
                  setSent('copied');
                }}
                disabled={!ready}
              />
            </div>
          </div>
          <button type="button" className="ghost" onClick={cancel}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary relay-dialog-primary report-send" disabled={!ready} onClick={sendMail}>
            <MailIcon size={16} />
            <span>{r.send}</span>
          </button>
        </>
      )}
    >
      <p className="relay-dialog-intro">{r.intro}</p>

      <div className="field">
        <span>{r.kind}</span>
        <div className="segmented" role="group" aria-label={r.kind}>
          {REPORT_KINDS.map((k) => (
            <button
              key={k}
              type="button"
              className={draft.kind === k ? 'on' : ''}
              aria-pressed={draft.kind === k}
              onClick={() => update({ kind: k })}
              data-autofocus={draft.kind === k || undefined}
            >
              {r.kinds[k]}
            </button>
          ))}
        </div>
      </div>
      <label className="field">
        <span>{r.subject}</span>
        <input
          value={draft.subject}
          maxLength={REPORT_SUBJECT_MAX}
          placeholder={r.subjectPlaceholder}
          onChange={(e) => update({ subject: e.target.value })}
        />
      </label>
      <label className="field">
        <span>{r.description}</span>
        <textarea
          value={draft.description}
          rows={7}
          maxLength={REPORT_DESCRIPTION_MAX}
          placeholder={r.placeholder[draft.kind]}
          onChange={(e) => update({ description: e.target.value })}
        />
      </label>

      <div className="field report-shots">
        <span>{r.shots.label}</span>
        {shots.length > 0 && (
          <ul className="attach-tray" aria-label={r.shots.label}>
            {shots.map((s, i) => (
              <li key={s.id} className="attach-thumb" title={s.file.name}>
                {shotUrls[s.id] && <img src={shotUrls[s.id]} alt={r.shots.alt(i + 1)} />}
                {editable && (
                  <button type="button" className="attach-remove" onClick={() => removeShot(s.id)} aria-label={r.shots.remove(i + 1)}>
                    ×
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">{r.shots.hint}</p>
        {/* What uploading them does, once there are some to upload. */}
        {waiting && <p className="muted small">{r.shots.uploadHint(REPORT_SCREENSHOT_LIMITS.maxFiles)}</p>}
        <div className="report-shots-actions">
          {editable && shots.length < REPORT_SCREENSHOT_LIMITS.maxFiles && (
            <button type="button" className="ghost small-button" onClick={() => picker.current?.click()}>
              {r.shots.add}
            </button>
          )}
          {waiting && (
            <button type="button" className="ghost small-button" disabled={!!busy} onClick={uploadShots}>
              {busy === 'upload' ? r.shots.uploading : r.shots.upload}
            </button>
          )}
          {upload && (
            <>
              <span className="small report-sent">{r.shots.uploaded}</span>
              <a className="small" href={upload.url} target="_blank" rel="noopener noreferrer">
                {r.shots.view}
              </a>
              <button type="button" className="ghost small-button" disabled={!!busy} onClick={removeUpload}>
                {busy === 'remove' ? r.shots.removing : r.shots.removeUpload}
              </button>
            </>
          )}
        </div>
        <input
          ref={picker}
          type="file"
          // Endings only: image/jpeg would have the system list .jfif, .jpe and the like too.
          accept={REPORT_SCREENSHOT_EXTENSIONS.join(',')}
          multiple
          hidden
          onChange={(e) => {
            addShots([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
        {notice && (
          <p className="small warn-text" role="status">
            {notice}
          </p>
        )}
        {failure && (
          <p className="small warn-text" role="alert">
            {failure} {waiting && r.shots.fallback}
          </p>
        )}
        {gh && (
          <>
            {/* Signed in here, it does again what failed: the screenshots go up by themselves. */}
            <GhHelp
              problem={gh.problem}
              retry={gh.action === 'upload' ? r.shots.retryUpload : t.share.gh.retryRemove}
              onSignedIn={gh.action === 'upload' ? uploadShots : removeUpload}
              onNavigate={() => {
                restoreFocus.current = false;
                close();
              }}
            />
            {waiting && <p className="small muted">{r.shots.fallback}</p>}
          </>
        )}
      </div>

      <details className="report-info">
        <summary className="muted small">{r.infoSummary}</summary>
        <p className="muted small">{r.infoHint}</p>
        {about === undefined && <Loading label={r.infoLoading} />}
        <pre className="report-info-lines">{info.join('\n')}</pre>
      </details>
    </DialogShell>
  );
}

import { useEffect, useId, useRef, useState } from 'react';
import { DRAFT_APPS } from '../../shared/apps';
import type { VoiceScope } from '../../shared/types';
import { canConfirmSelectedApp, draftAppName, requestedApps, type DraftAppSelection } from '../draftApps';
import { useT } from '../i18n';
import { itemHref, settingsHref } from '../route';
import { insertTranscript } from '../voice';
import { AttachmentPicker, AttachmentTray, useMessageFiles, type PendingFile, type SavedFiles } from './MessageFiles';
import { AppsIcon } from './icons';
import { VoiceButton } from './VoiceInput';
import { SkillLine, useSkillMenu, type SkillBox } from './SkillMenu';

interface Props {
  id: string;
  /** What voice input is for (`VoiceButton`'s `scope`): a project's New task form names its project. */
  voiceScope?: VoiceScope;
  text: string;
  onText: (text: string) => void;
  files: PendingFile[];
  onFiles: (files: PendingFile[]) => void;
  saved?: SavedFiles;
  disabled?: boolean;
  creation?: boolean;
  /** A modal draft stays open while the user changes settings in another tab. */
  settingsInNewTab?: boolean;
  rows?: number;
  apps?: DraftAppSelection;
  placeholder?: string;
  maxLength?: number;
  /**
   * The `/` menu: skills picked at the start of the text (one goes straight to its member; several through the lead
   * member's design), shown below the box with the line saying where they go.
   */
  skills?: SkillBox;
}

/** The first question, project goal or message an automation will send. */
export function TaskInput({
  id,
  text,
  onText,
  files,
  onFiles,
  saved,
  disabled,
  creation,
  settingsInNewTab,
  apps,
  skills,
  rows = 4,
  voiceScope,
  ...textarea
}: Props) {
  const t = useT();
  const choicesId = useId();
  const choices = useRef<HTMLFieldSetElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [choosingApps, setChoosingApps] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const skillMenu = useSkillMenu({
    box: skills,
    text,
    caret,
    apply: (next, at) => {
      onText(next);
      requestAnimationFrame(() => {
        const field = ref.current;
        if (!field) return;
        field.focus();
        // Only while nothing was typed since: a letter typed meanwhile keeps its place.
        if (field.value !== next) return;
        field.setSelectionRange(at, at);
        setCaret(at);
      });
    },
  });
  const [notice, setNotice] = useState('');
  const { addFiles, removeFile, onPaste, dragging, dropZone } = useMessageFiles(files, onFiles, setNotice, saved?.files);
  const insertVoice = (piece: string) => {
    const field = ref.current;
    if (!field || disabled) return;
    const next = insertTranscript(field.value, field.selectionStart, field.selectionEnd, piece);
    onText(next.text);
    setNotice('');
    const previousFocus = document.activeElement;
    requestAnimationFrame(() => {
      // A user who moved on to the next field while the transcript was rendering keeps that field.
      if (
        document.activeElement === previousFocus &&
        (previousFocus === field || previousFocus === document.body || previousFocus?.closest('.mic-button'))
      )
        field.focus();
      field.setSelectionRange(next.caret, next.caret);
    });
  };
  const checkingApps = apps && DRAFT_APPS.some((app) => !apps.states[app] && !apps.failed.includes(app));
  const focusChoices = () => {
    const group = choices.current;
    const destination =
      group?.querySelector<HTMLElement>('input:enabled') ??
      (group?.dataset.checking !== 'true' ? group?.querySelector<HTMLElement>('button:enabled, a') : group);
    destination?.focus();
  };
  useEffect(() => {
    if (choosingApps && choices.current === document.activeElement) {
      const group = choices.current;
      const target =
        group?.querySelector<HTMLElement>('input:enabled') ??
        (!checkingApps ? group?.querySelector<HTMLElement>('button:enabled, a') : null);
      target?.focus();
    }
  }, [choosingApps, apps?.states, checkingApps]);
  const tray = <AttachmentTray files={files} removeFile={removeFile} saved={saved} />;
  return (
    <fieldset disabled={disabled} className={dragging ? 'first-input dragging' : 'first-input'} {...(disabled ? {} : dropZone)}>
      <textarea
        {...textarea}
        className={creation ? 'task-input' : undefined}
        id={id}
        ref={ref}
        required
        rows={rows}
        value={text}
        aria-autocomplete={skills?.load ? 'list' : undefined}
        onChange={(e) => {
          onText(e.target.value);
          setCaret(e.target.selectionStart);
          skillMenu.onInput();
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME (注音/拼音) candidate selection
          skillMenu.onKeyDown(e);
        }}
        onPaste={onPaste}
      />
      {skillMenu.list}
      {skills && (
        <SkillLine
          className="follow-up-route skill-line"
          picks={skillMenu.picks}
          design={skills.design}
          waits={false}
          disabled={disabled}
          onCancel={skillMenu.drop}
        />
      )}
      {!creation && tray}
      <div className="first-input-tools">
        {apps && (
          <button
            type="button"
            ref={toggle}
            className="icon-button draft-app-toggle"
            // An icon like the paperclip and the microphone beside it; the apps chosen are named below the row.
            aria-label={apps.selected.length ? `${t.apps.title} (${apps.selected.length})` : t.apps.title}
            title={t.apps.title}
            aria-expanded={choosingApps}
            aria-controls={choicesId}
            onClick={(event) => {
              if (!choosingApps) apps.open();
              setChoosingApps(!choosingApps);
              if (!choosingApps && event.detail === 0) {
                requestAnimationFrame(focusChoices);
              }
            }}
          >
            <AppsIcon />
          </button>
        )}
        <AttachmentPicker addFiles={addFiles} onNotice={setNotice} />
        <VoiceButton
          fixedButton={creation}
          settingsInNewTab={settingsInNewTab}
          scope={voiceScope}
          onError={setNotice}
          onText={insertVoice}
        />
      </div>
      {apps && (
        <>
          <fieldset
            className="draft-app-choices"
            id={choicesId}
            hidden={!choosingApps}
            aria-label={t.apps.title}
            data-checking={Boolean(checkingApps)}
            ref={choices}
            tabIndex={-1}
            onKeyDown={(event) => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              setChoosingApps(false);
              toggle.current?.focus();
            }}
          >
            <p className="small muted">{t.apps.draftHint}</p>
            <div className="draft-app-list">
              {DRAFT_APPS.map((app) => {
                const state = apps.states[app];
                const checked = apps.selected.includes(app);
                const enabled = state === 'ready' || (checked && canConfirmSelectedApp(app, state));
                const name = draftAppName(app, t);
                const reason = apps.failed.includes(app)
                  ? t.apps.draftUnknown
                  : state && state !== 'ready'
                    ? t.apps.draftStates[state]
                    : undefined;
                return (
                  <div key={app}>
                    <label>
                      <input
                        type="checkbox"
                        disabled={!enabled}
                        id={choicesId + '-choice-' + app}
                        aria-label={name}
                        aria-describedby={reason ? choicesId + '-' + app : undefined}
                        checked={checked}
                        onChange={(e) => {
                          if (enabled)
                            apps.onChange(e.target.checked ? [...apps.selected, app] : apps.selected.filter((item) => item !== app));
                        }}
                      />
                      <span>
                        {name}
                        {reason && <small id={choicesId + '-' + app}>{reason}</small>}
                      </span>
                    </label>
                    {/* What it needs, one click away on its own row of Apps and tools; the draft waits here. */}
                    {!checked && state && state in t.apps.draftFix && (
                      <a className="draft-app-fix" href={itemHref(app)} target={settingsInNewTab ? '_blank' : undefined}>
                        {t.apps.draftFix[state as keyof typeof t.apps.draftFix](name)}
                      </a>
                    )}
                    {app === 'slack' && state === 'needs-verification' && (
                      <div className="draft-slack-verify">
                        <small id={choicesId + '-slack-check'}>{t.apps.draftSlackProfile}</small>
                        <button
                          type="button"
                          className="link-button"
                          aria-describedby={choicesId + '-slack-check'}
                          onClick={async (event) => {
                            const keyboard = event.detail === 0;
                            if (!(await apps.verifySlack()) || !keyboard) return;
                            requestAnimationFrame(() => {
                              if (document.activeElement === document.body && choices.current && !choices.current.hidden) {
                                document.getElementById(choicesId + '-choice-slack')?.focus();
                              }
                            });
                          }}
                        >
                          {t.apps.draftVerifySlack}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <a href={settingsHref('apps')} target={settingsInNewTab ? '_blank' : undefined}>
              {t.apps.manageConnections}
            </a>
          </fieldset>
          {(choosingApps || apps.selected.length > 0) && (checkingApps || apps.failed.length > 0) && (
            <div className="draft-app-status">
              <span className="small muted" role="status">
                {apps.failed.length ? t.apps.draftCheckFailed : t.apps.draftChecking}
              </span>
              {apps.failed.length > 0 && (
                <button type="button" className="ghost small-button" onClick={apps.retry}>
                  {t.apps.draftRetry}
                </button>
              )}
              {apps.failed.length > 0 && apps.selected.length > 0 && (
                <button type="button" className="ghost small-button" onClick={() => apps.onChange([])}>
                  {t.apps.clearDraftApps}
                </button>
              )}
            </div>
          )}
          {apps.removed.length > 0 && (
            <p className="small warn-text" role="status">
              {t.apps.draftRemoved(apps.removed.map((app) => draftAppName(app, t)))}
            </p>
          )}
          {apps.selected.length > 0 && <p className="small draft-app-selection">{requestedApps(apps.selected, t)}</p>}
        </>
      )}
      {creation && tray}
      {notice && (
        <p role="alert" className="error-line">
          {notice}
        </p>
      )}
    </fieldset>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { decisionReminder, followUpRoute } from '../followUpRoute';
import { LogoSpinner } from './Logo';
import { addressedFollowUp, asksTeam, inferFollowUp, type FollowUpSource } from '../../shared/followUp';
import { mentionsInMarkdown } from '../../shared/mentions';
import { PROVIDER_LABEL, type AgentConfig, type SkillMenu, type SkillRequest } from '../../shared/types';
import type { AttachmentUpload } from '../api';
import { enterSends, isTouchScreen, restoredText } from '../chat';
import { useT } from '../i18n';
import { PROVIDER_COLOR, initials } from '../util';
import { insertTranscript } from '../voice';
import {
  insertSkill,
  skillRequest,
  skillRows,
  skillsAllowed,
  skillTyped,
  slashToken,
  targetGroups,
  withoutSkill,
  type SkillRow,
} from '../skills';
import { AttachmentPicker, AttachmentTray, readUploads, useMessageFiles, type PendingFile } from './MessageFiles';
import { VoiceButton } from './VoiceInput';

interface Props {
  sources: FollowUpSource[];
  followUpChoice?: { id: string };
  selectedName?: string;
  onChooseFollowUp: (id?: string) => void;
  autoFocus?: boolean;
  agents: AgentConfig[];
  /** The team is replying: what is sent waits for the next turn, and Stop is offered. */
  running: boolean;
  /** A fixed command's run of this chat holds its folder: Stop is offered. */
  commandRunning?: boolean;
  /**
   * Something holds the chat's folder while no run goes (a fixed or interactive command, Files deleting):
   * nothing is sent (Send, Enter and Continue), which the placeholder and the line under the box say (the
   * placeholder is the reason given); what is typed stays for later.
   */
  held?: boolean;
  canContinue: boolean;
  /** The team is being designed or waits for confirmation: what is sent waits for it (no Continue, no interrupting). */
  locked?: boolean;
  /** The lead agent reviews the team's replies: sending stops the review and sends the message now. */
  reviewing?: boolean;
  /** Steering is on: while the team replies, what is sent goes into the running turn when it can. */
  steering?: boolean;
  placeholder: string;
  /** `interrupt`: stop the team and send this now (Cmd/Ctrl+Enter while it replies). `skill`: one picked with `/`. */
  onSend: (text: string, attachments: AttachmentUpload[], interrupt: boolean, followUp?: string, skill?: SkillRequest) => Promise<boolean>;
  /**
   * The `/` menu's skills (`GET /api/conversations/:id/skills`), asked when the user first types `/` in an idle
   * chat; none: no menu.
   */
  loadSkills?: (signal: AbortSignal) => Promise<SkillMenu>;
  onStop: () => void;
  onContinue: () => Promise<unknown>;
  /**
   * Text to put in the composer (a withdrawn message to edit, or a lead review's next step, `once`);
   * a new object each time.
   */
  restore?: { text: string; once?: boolean };
  /** Optional file injected from outside (e.g. a live screen/video frame snapped in the meeting panel). */
  attachFile?: { file: File; token: number };
  /** An agent asked the user something: Continue lets the team go on without the answer. */
  skipQuestion?: boolean;
  /** Messages wait in the queue: no skill is picked or sent until they are (`skillsAllowed()`). */
  queued?: boolean;
  /** The lead agent designs a team for each new question: asking the whole team means a new team. */
  autoTeam?: boolean;
  /** Cards waiting for the user's decision (sending, an approval, the browser handed over): the reminder above the box. */
  decisions?: number;
  /** One of those cards is on screen: the reminder stays neutral, the card has the colour. */
  decisionInView?: boolean;
  /** Go back to the first of those cards. */
  onDecisions?: () => void;
}

const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent) ? '⌘' : 'Ctrl';

const TOKEN = /(^|[\s(（])@([\p{L}\p{N}_-]*)$/u;

export function Composer({
  sources,
  followUpChoice,
  selectedName,
  onChooseFollowUp,
  autoFocus,
  agents,
  running,
  commandRunning = false,
  held = false,
  canContinue,
  locked = false,
  reviewing = false,
  steering = false,
  placeholder,
  onSend,
  onStop,
  onContinue,
  restore,
  attachFile,
  skipQuestion = false,
  queued = false,
  autoTeam = false,
  decisions = 0,
  decisionInView = false,
  onDecisions,
  loadSkills,
}: Props) {
  const t = useT();
  const [text, setText] = useState('');
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [notice, setNotice] = useState('');
  const { addFiles, removeFile, onPaste, dragging, dropZone } = useMessageFiles(files, setFiles, setNotice);
  const [preparing, setPreparing] = useState(false);
  const [focused, setFocused] = useState(false);
  // A ref, not just state: a quick double Enter / click arrives before React re-renders.
  const sendingRef = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const textRef = useRef(text);
  textRef.current = text;

  const explicitMention = Boolean(
    (followUpChoice || sources.length) &&
    addressedFollowUp(
      text,
      agents.map((a) => a.name),
    ),
  );
  // Who answers what is sent now: a member picked or the one who just answered alone, else the
  // team (a new team in an auto-team chat), or the member the words point back to. Only while the chat
  // is idle, or with a reply (or the whole team) picked, a choice ChatView clears whenever a run starts:
  // while the team works or the lead member designs it, what is sent waits for the next turn or goes with
  // the question, and the box's placeholder says which. Never while a design is made or waits to be
  // confirmed, a choice or not.
  const route =
    !locked && ((!running && !commandRunning) || followUpChoice)
      ? followUpRoute({
          sources,
          choice: followUpChoice?.id,
          choiceName: selectedName,
          explicitMention,
          asksTeam: asksTeam(text),
          infer: () => (files.length ? undefined : inferFollowUp(text, sources)),
        })
      : undefined;
  useEffect(() => {
    if (followUpChoice) ref.current?.focus();
  }, [followUpChoice]);

  // A withdrawn message (or a lead review's next step) comes in, ahead of anything typed since.
  useEffect(() => {
    if (!restore) return;
    setText((cur) => restoredText(cur, restore));
    requestAnimationFrame(() => ref.current?.focus());
  }, [restore]);

  // A captured meeting/video frame attaches straight into the message's file tray.
  const lastAttachToken = useRef(0);
  useEffect(() => {
    if (!attachFile || attachFile.token === lastAttachToken.current) return;
    lastAttachToken.current = attachFile.token;
    addFiles([attachFile.file]);
    requestAnimationFrame(() => ref.current?.focus());
  }, [attachFile, addFiles]);

  // Auto-grow the textarea. Empty, it stays one line: Safari counts a wrapped placeholder in
  // scrollHeight, and the placeholder is cut to one line (styles.css) so it fits on a phone.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    if (text) el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [text]);

  const token = TOKEN.exec(text.slice(0, caret));
  const query = token?.[2]?.toLowerCase() ?? '';
  const options = token && !dismissed ? agents.filter((a) => a.name.toLowerCase().startsWith(query)) : [];

  // The `/` menu: only in an idle chat (a skill goes now, to one member), never with a question or the queue waiting.
  const skillsOpen =
    Boolean(loadSkills) && skillsAllowed({ running, commandRunning, locked, held, reviewing, waitingAnswer: skipQuestion, queued });
  const slash = skillsOpen && !dismissed && !options.length ? slashToken(text.slice(0, caret)) : undefined;
  const agentsKey = agents.map((a) => `${a.id}:${a.name}`).join('\0');
  const [skills, setSkills] = useState<{ key: string; at: number; menu?: SkillMenu; error?: string }>();
  const [chosen, setChosen] = useState<SkillRow>();
  const loading = useRef<AbortController>(undefined);
  const wantsSkills = Boolean(slash);
  useEffect(() => {
    if (!wantsSkills || !loadSkills) return;
    // Asked again when the team changed, or a while after the last time (the library or a CLI may have changed).
    if (skills?.key === agentsKey && Date.now() - skills.at < 30_000) return;
    if (loading.current) return;
    const ctrl = new AbortController();
    loading.current = ctrl;
    loadSkills(ctrl.signal)
      .then((menu) => setSkills({ key: agentsKey, at: Date.now(), menu }))
      .catch((e: Error) => {
        if (!ctrl.signal.aborted) setSkills({ key: agentsKey, at: Date.now(), error: e.message });
      })
      .finally(() => {
        if (loading.current === ctrl) loading.current = undefined;
      });
  }, [wantsSkills, agentsKey, loadSkills, skills]);
  useEffect(() => () => loading.current?.abort(), []);
  // A picked skill lasts while its `/name` stays in the box. When the team starts meanwhile (an automation, a
  // background job, another browser), it waits: never sent as an ordinary message, queued or steered.
  useEffect(() => {
    if (chosen && !skillTyped(text, chosen.skill.name)) setChosen(undefined);
  }, [text, chosen]);
  const skillWaits = Boolean(chosen) && !skillsOpen;
  const menuSkills = skills?.key === agentsKey ? skills.menu : undefined;
  // Only the skills of the member the message is for: one it @mentions, or the one a follow-up goes to.
  const mentioned =
    slash && menuSkills
      ? mentionsInMarkdown(
          text,
          agents.map((a) => a.name),
        )
      : [];
  const forGroups = (routedName?: string) =>
    targetGroups(
      menuSkills?.groups ?? [],
      mentioned.flatMap((n) => agents.find((a) => a.name === n)?.id ?? []),
      routedName ? agents.find((a) => a.name === routedName)?.id : undefined,
    );
  const menuOpen = options.length > 0;

  const groups = slash ? forGroups(route?.to === 'member' ? route.name : undefined) : [];
  const skillOptions = slash && menuSkills ? skillRows(groups, slash.query) : [];
  const unknownSkills = groups.filter((g) => g.unknown).map((g) => g.name);
  // While it loads (or failed), a line in its place; with no skill matching what is typed, nothing.
  const skillsNote =
    slash && !menuSkills
      ? skills?.key === agentsKey && skills.error
        ? t.composer.skills.failed(skills.error)
        : t.composer.skills.loading
      : '';
  const skillMenuOpen = skillOptions.length > 0;
  const pickSkill = (row: SkillRow) => {
    const next = insertSkill(text, caret, row.skill.name);
    setText(next.text);
    setChosen(row);
    setPick(0);
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(next.caret, next.caret);
      setCaret(next.caret);
    });
  };
  const dropSkill = () => {
    if (chosen) setText((cur) => withoutSkill(cur, chosen.skill.name));
    setChosen(undefined);
    requestAnimationFrame(() => ref.current?.focus());
  };
  const skillMenuRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    skillMenuRef.current?.querySelector('li.on')?.scrollIntoView({ block: 'nearest' });
  }, [pick, skillMenuOpen]);

  const insertMention = (a: AgentConfig) => {
    const before = text.slice(0, caret).replace(/@([\p{L}\p{N}_-]*)$/u, `@${a.name} `);
    const next = before + text.slice(caret);
    setText(next);
    setPick(0);
    requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(before.length, before.length);
      setCaret(before.length);
    });
  };

  /** A voice transcript goes where the caret is (or replaces the selection); it is not sent by itself. */
  const insertVoice = (piece: string) => {
    const el = ref.current;
    const cur = textRef.current;
    const start = el ? el.selectionStart : cur.length;
    const end = el ? el.selectionEnd : cur.length;
    const next = insertTranscript(cur, start, end, piece);
    setText(next.text);
    setCaret(next.caret);
    setNotice('');
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(next.caret, next.caret);
    });
  };

  // While the team replies (or its design waits), a message waits for the next turn: sending is always fine.
  // A dropped folder still being read is sent once it is: Send waits for it.
  // A picked skill waiting for the team (`skillWaits`) is not sent until it can be, or the user cancels it.
  const canSend = (text.trim().length > 0 || files.length > 0) && !preparing && !files.some((f) => f.reading) && !held && !skillWaits;

  /** Run one send (or Continue) at a time. */
  const once = async (fn: () => Promise<void>) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setPreparing(true);
    try {
      await fn();
    } finally {
      sendingRef.current = false;
      setPreparing(false);
    }
  };

  const submit = (interrupt = false) =>
    once(async () => {
      const trimmed = text.trim();
      if (!canSend) return;
      let attachments: AttachmentUpload[];
      try {
        attachments = await readUploads(files, t.composer.readFailed);
      } catch {
        setNotice(t.composer.readFailed);
        return;
      }
      // A skill goes to its member alone: no follow-up route with it.
      const skill = chosen && skillTyped(trimmed, chosen.skill.name) ? skillRequest(chosen) : undefined;
      const ok = await onSend(trimmed, attachments, interrupt && running && !locked, skill ? undefined : route?.send, skill);
      if (ok) {
        setText('');
        setCaret(0);
        setFiles([]);
        setNotice('');
        setChosen(undefined);
      }
    });

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME (注音/拼音) candidate selection
    if (skillMenuOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : skillOptions.length - 1)) % skillOptions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        pickSkill(skillOptions[Math.min(pick, skillOptions.length - 1)]!);
        return;
      }
      if (e.key === 'Escape') {
        setDismissed(true);
        return;
      }
    }
    if (menuOpen) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setPick((p) => (p + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        insertMention(options[Math.min(pick, options.length - 1)]!);
        return;
      }
      if (e.key === 'Escape') {
        setDismissed(true);
        return;
      }
    }
    // On a phone or tablet Enter starts a new line, and the send button sends.
    if (enterSends(e, isTouchScreen())) {
      e.preventDefault();
      void submit(e.metaKey || e.ctrlKey);
    }
  };

  const c = t.composer;
  const hint = isTouchScreen()
    ? locked
      ? c.hintConfirmTouch
      : reviewing
        ? c.hintReviewTouch
        : running
          ? steering
            ? c.hintSteerTouch
            : c.hintBusyTouch
          : c.hintTouch
    : locked
      ? c.hintConfirm
      : reviewing
        ? c.hintReview
        : running
          ? steering
            ? c.hintSteer(MOD_KEY)
            : c.hintBusy(MOD_KEY)
          : c.hint;

  const draft = text.length > 0 || files.length > 0;
  const reminder = decisionReminder(decisions, { focused, draft });
  // With a draft, Send is the one main action; empty, the team can go on (Continue) instead.
  const idle = !running && !commandRunning;
  const offerContinue = idle && canContinue && !locked && !held && !draft;
  // What is sent during a turn waits for the next one; the button says so.
  const queueing = running && !locked && !reviewing;
  // The route and its choice keep what is typed; the box is focused again for it.
  const choose = (id?: string) => {
    onChooseFollowUp(id);
    requestAnimationFrame(() => ref.current?.focus());
  };

  return (
    <div className="composer-wrap" {...dropZone}>
      {(route || reminder || chosen) && (
        <div className="composer-context">
          {chosen && reminder !== 'full' ? (
            <div className="follow-up-route">
              <span role="status">
                {skillWaits ? t.composer.skills.waits(chosen.skill.name) : t.composer.skills.route(chosen.skill.name, chosen.group.name)}
              </span>
              <span aria-hidden>·</span>
              <button type="button" className="route-choice" disabled={preparing} onClick={dropSkill}>
                {t.composer.skills.cancel}
              </button>
            </div>
          ) : null}
          {/* Idle and empty, the reminder takes the line in full; in use, who answers and its count share it. */}
          {route && !chosen && reminder !== 'full' && (
            <div className="follow-up-route">
              <span role="status">
                {route.to === 'member' ? t.composer.memberNext(route.name ?? '?') : autoTeam ? t.composer.newTeam : t.composer.teamNext}
              </span>
              {route.to === 'member' ? (
                <>
                  <span aria-hidden>·</span>
                  <button type="button" className="route-choice" disabled={preparing} onClick={() => choose('team')}>
                    {t.composer.askTeam}
                  </button>
                </>
              ) : (
                route.back && (
                  <>
                    <span aria-hidden>·</span>
                    <button type="button" className="route-choice" disabled={preparing} onClick={() => choose(undefined)}>
                      {t.composer.askMember(route.back.name)}
                    </button>
                  </>
                )
              )}
            </div>
          )}
          {reminder && (
            <button
              type="button"
              className={`decision-reminder${decisionInView ? '' : ' alert'}`}
              onClick={onDecisions}
              aria-label={t.composer.decisionsLabel(decisions)}
            >
              <span className="decision-dot" aria-hidden />
              <span aria-hidden>{reminder === 'full' ? t.composer.decisions(decisions) : decisions} ›</span>
            </button>
          )}
        </div>
      )}
      {notice && <p className="error-line composer-notice">{notice}</p>}
      {menuOpen && (
        <ul className="mention-menu" role="listbox">
          {options.map((a, i) => (
            <li
              key={a.id}
              role="option"
              aria-selected={i === pick}
              className={i === pick ? 'on' : ''}
              onMouseDown={(e) => {
                e.preventDefault();
                insertMention(a);
              }}
              style={{ ['--accent' as string]: PROVIDER_COLOR[a.provider] }}
            >
              <span className="avatar sm">{initials(a.name)}</span>
              <strong>@{a.name}</strong>
              <span className="muted small">{PROVIDER_LABEL[a.provider]}</span>
              <span className="muted small ellipsis">{a.role.split('\n')[0]}</span>
            </li>
          ))}
        </ul>
      )}
      {(skillMenuOpen || skillsNote) && (
        <ul className="mention-menu skill-menu" role="listbox" aria-label={t.composer.skills.menuLabel} ref={skillMenuRef}>
          {skillsNote ? (
            <li className="skill-menu-note muted small" aria-disabled>
              {skillsNote}
            </li>
          ) : (
            skillOptions.map((row, i) => (
              <li
                key={row.key}
                role="option"
                aria-selected={i === pick}
                className={i === pick ? 'on' : ''}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pickSkill(row);
                }}
                style={{ ['--accent' as string]: PROVIDER_COLOR[row.group.provider] }}
                title={row.skill.description}
              >
                <strong className="skill-name">/{row.skill.name}</strong>
                <span className={`skill-source ${row.skill.source}`}>{t.composer.skills.sources[row.skill.source]}</span>
                <span className="skill-agent muted small">{row.group.agentId ? `@${row.group.name}` : row.group.name}</span>
                {row.description && <span className="skill-desc muted small">{row.description}</span>}
              </li>
            ))
          )}
          {skillMenuOpen && unknownSkills.length > 0 && (
            <li className="skill-menu-note muted small" aria-disabled>
              {t.composer.skills.unknown(unknownSkills.join(t.common.listSeparator), unknownSkills.length)}
            </li>
          )}
        </ul>
      )}
      <div className={`composer ${dragging ? 'dragging' : ''}`}>
        <AttachmentTray files={files} removeFile={removeFile} />
        <div className="composer-row">
          <AttachmentPicker addFiles={addFiles} onNotice={setNotice} />
          <textarea
            autoFocus={autoFocus}
            ref={ref}
            value={text}
            rows={1}
            // While it is sent the question stays, as it will go.
            readOnly={preparing}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={route?.to === 'member' && !held ? t.composer.followUpPlaceholder : placeholder}
            aria-autocomplete={loadSkills ? 'list' : undefined}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart);
              setDismissed(false);
              setPick(0);
            }}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
          />
          <div className="composer-actions">
            <VoiceButton onText={insertVoice} onError={setNotice} />
            {running || commandRunning ? (
              <button className="stop" onClick={onStop} aria-label={t.composer.stopLabel}>
                {t.composer.stop}
              </button>
            ) : (
              offerContinue && (
                <button
                  className="ghost resume"
                  disabled={preparing}
                  onClick={() => void once(async () => void (await onContinue()))}
                  title={skipQuestion ? t.composer.skipTitle : t.composer.continueTitle}
                >
                  {skipQuestion ? t.composer.skip : t.composer.continue}
                </button>
              )
            )}
            {/* Never replaced by Stop: what is sent while the team replies waits for the next turn. Idle with
                nothing typed, Continue stands in for it. */}
            {!offerContinue && (
              <button
                className={`send${preparing ? ' sending' : ''}`}
                onClick={() => void submit()}
                disabled={!canSend}
                // While the team replies it adds to the discussion; during a review it sends now (stopping it).
                aria-label={queueing ? t.composer.queueLabel : t.composer.sendLabel}
                title={queueing ? t.composer.queueLabel : undefined}
              >
                {preparing ? (
                  <>
                    <LogoSpinner size={14} />
                    {t.composer.sending}
                  </>
                ) : (
                  t.composer.sendLabel
                )}
              </button>
            )}
          </div>
        </div>
      </div>
      {/* Held: why nothing can be sent stays in sight once something is typed (the placeholder is gone then), also on a phone. */}
      <p className={`composer-hint muted small${held ? ' held' : ''}`}>{held ? placeholder : hint}</p>
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import { pendingPlan, permissionLevel, type Conversation, type FixedCommand } from '../../shared/types';
import { leadOnlySkills } from '../../shared/skills';
import { api } from '../api';
import { savedCommandsKey } from '../chat';
import { useI18n } from '../i18n';
import { hashFor } from '../route';
import {
  combinedWatch,
  draftChanged,
  draftFrom,
  draftProblems,
  formatWhen,
  scheduleStatus,
  scheduleTrouble,
  shownZone,
  skillsDesignOnSave,
  toUpdate,
  withCommand,
  type ScheduleDraft,
} from '../schedule';
import { LAST_STEP, newAutomationForm, scheduleStepProblems, type FlowStep } from '../flows';
import { FlowBack, FlowNext } from './Flow';
import { MemberDots } from './MemberDots';
import { readUploads } from './MessageFiles';
import { ScheduleForm } from './ScheduleForm';
import { ScheduleHookPanel, ScheduleProgress } from './ScheduleTracking';
import { DialogClose } from './DialogShell';
import { useDialog } from './useDialog';

/** The form of a saved schedule, or of a new one (every day at nine, the suggested time). */
const formOf = (saved: Conversation['schedule'], now: number) =>
  saved ? draftFrom(saved, now) : newAutomationForm(draftFrom(undefined, now));

/**
 * The conversation's schedule: a message the team is sent at set times, and what happens when nobody
 * is watching. The team itself is changed in the team drawer (`onEditTeam`). A new one is made in the
 * automation flow's three steps; a saved one (or one a reply proposed) opens at the summary, each step
 * a click away, and can be saved from any step.
 */
export function ScheduleDrawer({
  conv,
  running,
  leadKey = '',
  onClose,
  onEditTeam,
  proposal,
}: {
  conv: Conversation;
  /** The team (or the lead agent designing it) is at work. */
  running: boolean;
  /** Changes when the configured lead member changes, so the `/` menu reloads its built-in group. */
  leadKey?: string;
  onClose: () => void;
  onEditTeam: () => void;
  /** A schedule a reply proposed, opened to be changed before saving it: the form starts with it. */
  proposal?: { messageId: string; draft: ScheduleDraft };
}) {
  const { t, lang } = useI18n();
  const saved = conv.schedule;
  const [draft, setDraft] = useState<ScheduleDraft>(() => proposal?.draft ?? formOf(saved, Date.now()));
  /** Something to confirm already (a saved schedule, a proposed one): it opens at the summary. */
  const existing = Boolean(saved || proposal);
  const [step, setStep] = useState<FlowStep>(existing ? LAST_STEP : 0);
  /** "Fill it in for me" is open. */
  const [assist, setAssist] = useState(false);
  /** The user changed the form (or it holds a proposed schedule): it no longer follows the saved schedule (which the server may update). */
  const [touched, setTouched] = useState(Boolean(proposal));
  /** The lead agent drafts the form: it cannot be saved meanwhile. */
  const [drafting, setDrafting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  /** The conversation "Run now" just opened (a schedule that opens a new one each time). */
  const [ranIn, setRanIn] = useState<string>();
  const dialog = useRef<HTMLElement>(null);
  useDialog(dialog, onClose);

  // The schedule changes when it sends (a one-time schedule switches off): follow it until edited.
  useEffect(() => {
    if (!touched) setDraft(formOf(saved, Date.now()));
  }, [saved, touched]);

  const edit = (patch: Partial<ScheduleDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setTouched(true);
    setError('');
    setInfo('');
    setRanIn(undefined);
  };

  const problems = draftProblems(draft, Date.now(), t);
  const stepProblems = scheduleStepProblems(draft, step, Date.now(), t);
  const status = saved && scheduleStatus(saved, t, lang);
  const changed = draftChanged(draft, saved);
  // Scheduled messages go to the current team (the lead agent designs none when one comes due),
  // unless every picked/saved skill runs directly on the configured lead member (`leadOnlySkills`).
  const waitingPlan = Boolean(pendingPlan(conv.messages));
  const leadOnlyDraft = leadOnlySkills(draft.skills);
  const teamReady = (conv.agents.length > 0 || leadOnlyDraft) && !waitingPlan;
  // One that only runs its fixed command never goes to the team: it needs none (the server agrees).
  const onlyCommand = (s?: { command?: string; commandOnly?: boolean; kind?: string }) =>
    Boolean(s?.command && s.commandOnly && s.kind !== 'event');
  // The latest team design is for the schedule's message (New schedule), not for a question.
  const forSchedule = Boolean(conv.messages.findLast((m) => m.plan)?.plan?.forSchedule);
  const { mode, rounds, maxHops, permission, cwd } = conv.settings;
  /** The team the scheduled message goes to; none yet while the lead agent still has to design one. */
  const teamNames = useMemo(() => (conv.agents.length ? conv.agents.map((a) => a.name) : undefined), [conv.agents]);
  /** A saved schedule without a team, in a chat whose lead agent may design one for it now. */
  const mayDesign = Boolean(saved) && !teamReady && !waitingPlan && !running && Boolean(conv.settings.autoTeam);
  const [designing, setDesigning] = useState(false);
  // The working directory's fixed commands, which the schedule may run first: read again when a card of the
  // chat saves one (the command a proposal named, saved while the form is open).
  const [commands, setCommands] = useState<FixedCommand[]>();
  const commandsKey = useMemo(() => savedCommandsKey(conv.messages), [conv.messages]);
  useEffect(() => {
    let live = true;
    api.conversationCommands(conv.id).then(
      (list) => {
        if (!live) return;
        setCommands(list);
        // A command removed meanwhile (in Settings): not one the form could save, nor show. The one a
        // proposal named, found by its name.
        setDraft((d) => withCommand(d, list));
      },
      () => live && setCommands([]),
    );
    return () => {
      live = false;
    };
  }, [conv.id, commandsKey]);

  const design = async () => {
    setDesigning(true);
    setError('');
    try {
      await api.designSchedule(conv.id);
      onClose(); // the team's card is in the chat
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDesigning(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const attachments = await readUploads(draft.files, t.composer.readFailed);
      // The drawer can be dismissed while a file is still being read. Drop that unfinished edit.
      if (!dialog.current) return;
      await api.saveSchedule(conv.id, {
        ...toUpdate(draft),
        ...(attachments.length ? { attachments } : {}),
        ...(draft.removeAttachments.length ? { removeAttachments: draft.removeAttachments } : {}),
        // The reply whose proposed schedule this is: its card then says it was created.
        ...(proposal ? { fromProposal: proposal.messageId } : {}),
      });
      if (dialog.current) onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (saving || !confirm(t.schedule.confirmRemove)) return;
    setSaving(true);
    try {
      await api.deleteSchedule(conv.id);
      if (dialog.current) onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const runNow = async () => {
    setSending(true);
    setError('');
    setInfo('');
    setRanIn(undefined);
    try {
      const { queued, ran, noted, chatId } = await api.runSchedule(conv.id);
      setInfo(
        noted
          ? t.schedule.notedNow
          : ran
            ? conv.schedule?.commandOnly
              ? t.schedule.ranOnlyNow
              : t.schedule.ranNow
            : chatId
              ? t.schedule.sentInNewChat
              : queued
                ? t.schedule.queuedNow
                : t.schedule.sentNow,
      );
      setRanIn(chatId);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSending(false);
    }
  };

  const checkNow = async () => {
    setChecking(true);
    setError('');
    setInfo('');
    setRanIn(undefined);
    try {
      // What the check found shows, also while the automation is off (its state then says paused only).
      const after = await api.checkSchedule(conv.id);
      // Every trigger was checked: as one (the first error, the last check).
      const w = after ? combinedWatch(after) : undefined;
      // On, the status line above says how it went (its error too); off, it says only paused.
      if (after?.enabled) setInfo(t.schedule.watch.done);
      else if (w?.error) setError(t.schedule.watch.error(w.error));
      else if (w?.checkedAt) setInfo(t.schedule.watch.checked(formatWhen(w.checkedAt, lang)));
      else setInfo(t.schedule.watch.done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };

  return (
    <div className="drawer-scrim" onClick={onClose}>
      <aside
        ref={dialog}
        className="drawer schedule-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t.schedule.title}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{t.schedule.title}</h2>
          <DialogClose onClick={onClose} />
        </header>
        <p className="muted small">{t.schedule.intro}</p>

        {saved && status && (
          <div className={`schedule-status ${scheduleTrouble(saved) ? 'warn' : ''}`}>
            <div className="schedule-status-text">
              <strong>{status.title}</strong>
              {/* Several things to wait for: how each one's checks go, one line each. */}
              {status.lines.map((line, i) => (
                <span key={i} className="small schedule-trigger-state">
                  {line}
                </span>
              ))}
              {saved.lastResult && saved.lastRunAt !== undefined && (
                <span className="small">
                  {t.schedule.last(formatWhen(saved.lastRunAt, lang, shownZone(saved)), t.schedule.results[saved.lastResult])}
                  {saved.lastError && (scheduleTrouble(saved) ? t.common.listSeparator + saved.lastError : '')}
                  {saved.lastChatId && saved.lastResult === 'sent' && (
                    <>
                      {' · '}
                      <a className="link-button" href={hashFor({ page: 'chat', id: saved.lastChatId })}>
                        {t.schedule.openChat}
                      </a>
                    </>
                  )}
                </span>
              )}
              {info && (
                <span className="small schedule-info">
                  {info}
                  {ranIn && (
                    <>
                      {' · '}
                      <a className="link-button" href={hashFor({ page: 'chat', id: ranIn })}>
                        {t.schedule.openChat}
                      </a>
                    </>
                  )}
                </span>
              )}
            </div>
            <div className="schedule-status-actions">
              {saved.repeat.kind === 'event' && (
                <button
                  type="button"
                  className="ghost small-button"
                  disabled={checking || changed}
                  title={changed ? t.schedule.watch.checkSaveFirst : t.schedule.watch.checkNowTitle}
                  onClick={checkNow}
                >
                  {t.schedule.watch.checkNow}
                </button>
              )}
              <button
                type="button"
                className="ghost small-button"
                disabled={sending || changed || (!teamReady && !onlyCommand(saved && { ...saved, kind: saved.repeat.kind }))}
                title={changed ? t.schedule.runNowSaveFirst : t.schedule.runNowTitle}
                onClick={runNow}
              >
                {t.schedule.runNow}
              </button>
              <button type="button" className="ghost small-button danger" disabled={saving} onClick={remove}>
                {t.schedule.remove}
              </button>
            </div>
          </div>
        )}

        {saved?.goal && <ScheduleProgress schedule={saved} />}
        {saved &&
          (saved.commandOnly ? (
            <p className="small muted">{t.schedule.hookCommandOnly}</p>
          ) : (
            <ScheduleHookPanel convId={conv.id} schedule={saved} onError={setError} />
          ))}

        {!teamReady && !onlyCommand(draft) && (
          <p className="warn-line">
            {waitingPlan && forSchedule
              ? t.schedule.confirmTeamFirst
              : running && forSchedule
                ? t.schedule.designingTeam
                : mayDesign
                  ? t.schedule.noTeamYet
                  : t.schedule.needsTeam}
            {mayDesign && (
              <button type="button" className="link-button" disabled={designing} onClick={design}>
                {t.schedule.designTeam}
              </button>
            )}
          </p>
        )}

        {/* Its several skills: the lead member designs the team for them when it is saved with a new one; a design that
            failed or was stopped, or one wanted afresh, starts again here (`designForSchedule()`). */}
        {saved && (saved.skills?.length ?? 0) > 1 && teamReady && !running && (
          <p className="small muted schedule-skills-design">
            <span>{t.schedule.savedSkills(saved.skills!.map((u) => `/${u.name}`).join(t.common.listSeparator))}</span>
            {/* The design is for the saved skills: unsaved changes would be lost when the drawer closes for it. */}
            <button
              type="button"
              className="ghost small-button"
              disabled={designing || changed}
              title={changed ? t.schedule.designAgainSaveFirst : undefined}
              onClick={design}
            >
              {t.schedule.designAgain}
            </button>
          </p>
        )}

        <div className="schedule-form">
          <ScheduleForm
            disabled={saving}
            draft={draft}
            onEdit={edit}
            saved={saved}
            settings={conv.settings}
            team={teamNames}
            convId={conv.id}
            // Its members' skills (none before the chat has a team): several it did not have have the lead member design
            // the team for them once it is saved (the server does: `designForSchedule()`); its saved ones go to the
            // chat's team, each with its member.
            skillMenu={
              conv.agents.length
                ? {
                    load: (signal) => api.skills(conv.id, signal),
                    loadKey: `${leadKey}\0${conv.agents.map((a) => `${a.id}:${a.name}`).join('\0')}`,
                    design: skillsDesignOnSave(draft, saved) ? 'save' : false,
                  }
                : leadOnlySkills(saved?.skills) || leadOnlyDraft
                  ? {
                      load: async (signal) => {
                        const menu = await api.skills(conv.id, signal);
                        return {
                          groups: menu.groups
                            .map((g) => ({ ...g, skills: g.skills.filter((s) => s.source === 'builtin') }))
                            .filter((g) => g.skills.length),
                        };
                      },
                      loadKey: `lead-only\0${leadKey}`,
                      design: false,
                    }
                  : undefined
            }
            onDrafting={setDrafting}
            commands={commands}
            step={step}
            onStep={setStep}
            assist={assist}
            onAssist={setAssist}
            summaryRows={[
              {
                label: t.schedule.team,
                value: (
                  <span className="schedule-team-summary">
                    <span className="schedule-team">
                      <MemberDots agents={conv.agents} className="preset-dots" max={8} />
                      <span className="badge">
                        {t.modes[mode].label} · {mode === 'relay' ? t.chat.hops(maxHops) : t.chat.rounds(rounds)}
                      </span>
                      <span className={`badge ${permission === 'full' ? 'danger' : ''}`}>
                        {t.permissions[permissionLevel(conv.settings)].label}
                      </span>
                      <span className="muted small schedule-cwd" title={cwd}>
                        {cwd}
                      </span>
                      <button type="button" className="link-button" onClick={onEditTeam}>
                        {t.schedule.editTeam}
                      </button>
                    </span>
                    {conv.settings.autoTeam && <span className="small muted">{t.schedule.currentTeam}</span>}
                    {permission === 'full' && draft.enabled && <span className="small danger-text">{t.schedule.fullWarning}</span>}
                  </span>
                ),
              },
            ]}
          />
        </div>

        <footer className="drawer-foot">
          {step > 0 && <FlowBack disabled={saving} onClick={() => setStep((step - 1) as FlowStep)} />}
          {error ? (
            <span className="error-line">{error}</span>
          ) : (
            // A new one says what keeps this step from going on; a saved one, what keeps it from being saved.
            touched &&
            (existing ? problems : stepProblems)[0] && <span className="error-line">{(existing ? problems : stepProblems)[0]}</span>
          )}
          {/* No set times: nothing to switch on or off, Run once now and the webhook send it; one its
              reached goal switched off is turned on again by saving it. */}
          {draft.kind === 'manual' && saved && !saved.enabled && <span className="small muted">{t.schedule.manualOff}</span>}
          {draft.kind !== 'manual' && (existing || step === LAST_STEP) && (
            <label className="check-row schedule-enabled">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => edit({ enabled: e.target.checked })} />
              {t.schedule.enabled}
            </label>
          )}
          {step < LAST_STEP && (
            <FlowNext secondary={existing} disabled={stepProblems.length > 0} onClick={() => setStep((step + 1) as FlowStep)} />
          )}
          {(existing || step === LAST_STEP) && (
            <button
              className="primary"
              disabled={saving || drafting || problems.length > 0 || !changed || (draft.enabled && !teamReady && !onlyCommand(draft))}
              onClick={save}
            >
              {saving ? t.schedule.saving : existing ? t.common.save : t.flow.create}
            </button>
          )}
        </footer>
      </aside>
    </div>
  );
}

import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import {
  LEAD_SKILL_AGENT_ID,
  providerLabel,
  TASK_LIMITS,
  isFolderAttachment,
  isInlineImage,
  normalizeAutoTeamMemberPermission,
  normalizePlannedMemberPermission,
  planSavable,
  type AgentConfig,
  type ApprovalAnswer,
  type ChatMessage,
  type EventSource,
  type FixedCommand,
  type MessageMeta,
  type MessagePart,
  type Permission,
  type PlanEntry,
  type ProgressStatus,
  type ReviewHighlight,
  type ScheduleProposal,
  type SideFollowUpThread,
} from '../../shared/types';
import { mostSerious, type ReplyMarks } from '../../shared/review';
import { scrollInContainer } from '../scroll';
import { sideFollowUpQuestionCount } from '../../shared/sideFollowUp';
import { buildPlainExplainPrompt, delegateAskAllowed } from '../../shared/communication';

let explainAutoKeySeq = 1;
const nextExplainAutoKey = () => explainAutoKeySeq++;
import { resolveSideFollowUpThread, threadsForMessage, type SideFollowUpHighlight, type SideFollowUpTarget } from '../sideFollowUp';
import { subscribeReplySelection, type ReplySelectionPrompt } from '../replySelection';
import { splitAsk } from '../../shared/ask';
import { withoutStepsTail } from '../../shared/steps';
import { withoutGenerativeUiStreaming } from '../../shared/ui';
import { withoutProgressTail } from '../../shared/tracking';
import { withoutMemoryBlocks } from '../../shared/memory';
import { withoutTaskBlocks } from '../../shared/task';
import '../taskBoard.css';
import { withoutHandoffBlocks } from '../../shared/handoffs';
import { withoutPolicyHandoff } from '../../shared/policyHandoff';
import { cardEntry, folderName } from '../memory';
import { approvalExplanation, approvalImpacts, folderShortName } from '../commandExplain';
import { api } from '../api';
import { hashFor, settingsHref } from '../route';
import { SkillPreviewDialog, type SkillPreviewTarget } from './SkillPreviewDialog';
import {
  aroundNames,
  activityCounts,
  approvalDisplayMode,
  approvalOutcome,
  dedupeApprovals,
  effectiveApprovalStatus,
  enterSends,
  foldedDetail,
  isPathDetail,
  isSubagent,
  isTeamResult,
  isTouchScreen,
  notePieces,
  resultOwner,
  runningStep,
  segments,
  shownSegments,
  subagentName,
  steeredNames,
  summarizeApprovals,
  thoughtTail,
  thoughtTitle,
  type ActivityItem,
  type ApprovalOutcome,
  type ApprovalPart,
  type ToolItem,
  type ToolPart,
  type MemoryPart,
  type MemoryRecalledPart,
  type TaskPart,
  type SchedulePart,
  type MemberHandoffPart,
  type OutboxPart,
} from '../chat';
import { fallbackExplanation, mentionWarning, messageText, planChecksMentions, planHeadline, planWording, speaker } from '../copy';
import { useI18n, useT } from '../i18n';
import { providerColor, formatBytes, formatDuration, formatTokens, leadLabel, modelSummary } from '../util';
import { MemberAvatarButton, MemberIdentity } from './MemberAvatar';
import { ChangesCard, type ApplyState } from './ChangesCard';
import { StepsCard } from './StepsCard';
import { RelayUiCard, StreamingUiCard } from './RelayUi';
import { htmlWidgetArtifactKey, inlineBlockArtifactKey } from '../artifacts';
import { parseAnnotationMessage, splitAnnotationAttachments, type ParsedAnnotationMessage } from '../widget';
import { HtmlWidgetCard } from './HtmlWidget';
import { HandoverCard } from './HandoverCard';
import { JobCard } from './JobCard';
import { ChecksCard } from './ChecksCard';
import { CopyButton } from './CopyButton';
import { GrokTrustNote, asksGrokTrust } from './GrokTrust';
import { isSafeSettingsHref } from '../../shared/capabilities';
import {
  AppsIcon,
  ArrowUpRightIcon,
  BranchIcon,
  ClockIcon,
  CommandIcon,
  CopyIcon,
  FolderIcon,
  MemoryIcon,
  BoardIcon,
  PaperclipIcon,
  PencilIcon,
  FollowUpIcon,
  RetryIcon,
  ShareIcon,
  SpeakerIcon,
  StopSquareIcon,
} from './icons';
import { ttsPlayer } from '../ttsPlayer';
import { useTtsSnapshot } from '../useTts';
import { AnimatedLogo, Logo, LogoSpinner } from './Logo';
import { Markdown } from './Markdown';
import { DocumentPreview, DocumentResult } from './DocumentPreview';
import { CommandCard, CommandChanges, InteractiveCard, SecretsCard } from './HandoffCards';
import { NotePreview } from './NotePreview';
import { RoleText } from './RoleText';
import { markQuotes, planElementId, replyElementId, revealMessage, revealQuote, reviewElementId, UNFOLD_EVENT } from '../review';
import { answerIndex, flagged, foldsAway, leadCut, replyFolds, segmentLayers, waitsOnUser } from '../focus';
import { browserTimeZone, describeRepeat, formatWhen, shownEvent } from '../schedule';
import { proposalGaps, proposalUpdate, withoutScheduleBlocks } from '../../shared/scheduleProposal';
import { ResultCards, type FilePlace } from './ResultCard';

/**
 * A tool call's detail on one line. A path too long for it loses its start, not its file name: it is
 * laid out right to left around a left-to-right run, so the ellipsis goes at its start.
 */
function ToolDetail({ detail, className }: { detail: string; className: string }) {
  return isPathDetail(detail) ? (
    <span className={`${className} path`} title={detail}>
      <bdi dir="ltr">{detail}</bdi>
    </span>
  ) : (
    <span className={className} title={detail}>
      {detail}
    </span>
  );
}

function ToolLine({ x }: { x: ToolPart }) {
  const t = useT();
  return (
    <span className="tool-line">
      <span className="tool-status" aria-label={t.activity.status[x.status]}>
        {x.status === 'running' ? '…' : x.status === 'done' ? '✓' : '✗'}
      </span>
      <code className="tool-name">{x.name}</code>
      {x.detail && <ToolDetail detail={x.detail} className="tool-detail" />}
    </span>
  );
}

function ToolStep({ x }: { x: ToolPart }) {
  const t = useT();
  return (
    <li className={`tool ${x.status}`}>
      {x.output ? (
        <details className="tool-row">
          <summary>
            <ToolLine x={x} />
          </summary>
          <pre className="tool-output" aria-label={t.activity.output}>
            {x.output}
          </pre>
        </details>
      ) : (
        <ToolLine x={x} />
      )}
      {x.status === 'error' && x.error && <div className="tool-error">{x.error}</div>}
    </li>
  );
}

/**
 * A call that started a subagent: the subagent's name, model and how many actions it took, opening to
 * its own calls (joined to it by a line, a subagent of its own the same way, one level further in), then
 * what it reported back.
 */
function SubagentStep({ item }: { item: ToolItem }) {
  const t = useT();
  const x = item.part;
  const steps = item.steps ?? [];
  const { actions, failed } = activityCounts(steps);
  const name = subagentName(x);
  return (
    <li className={`tool subagent ${x.status}`}>
      <details className="tool-row subagent-row">
        <summary>
          <span className="tool-line">
            <span className="tool-status" aria-label={t.activity.status[x.status]}>
              {x.status === 'running' ? '…' : x.status === 'done' ? '✓' : '✗'}
            </span>
            <code className="tool-name" title={x.agent ? x.name : undefined}>
              {name}
            </code>
            {x.model && <span className="subagent-model">{x.model}</span>}
            {x.detail && <ToolDetail detail={x.detail} className="tool-detail" />}
            {actions > 0 && <span className="activity-count">{t.message.actions(actions)}</span>}
            {failed > 0 && <span className="tool-failed">{t.message.failed(failed)}</span>}
          </span>
        </summary>
        {steps.length > 0 && (
          <ul className="subagent-steps" aria-label={t.activity.subagentSteps(name)}>
            {steps.map((i) => (
              <ActivityStep key={i.key} item={i} />
            ))}
          </ul>
        )}
        {x.output && (
          <pre className="tool-output subagent-result" aria-label={t.activity.subagentResult}>
            {x.output}
          </pre>
        )}
      </details>
      {x.status === 'error' && x.error && <div className="tool-error">{x.error}</div>}
    </li>
  );
}

/** One step in an open activity list: a subagent, a tool call or a stretch of reasoning. */
function ActivityStep({ item }: { item: ActivityItem }) {
  if (item.kind === 'thinking') return <ThoughtStep text={item.text} />;
  return isSubagent(item) ? <SubagentStep item={item} /> : <ToolStep x={item.part} />;
}

/** A stretch of reasoning in the open list: its first line, click to read all of it. */
function ThoughtStep({ text }: { text: string }) {
  const t = useT();
  return (
    <li className="tool thought">
      <details className="tool-row">
        <summary>
          <span className="tool-line">
            <span className="tool-status" aria-hidden>
              💭
            </span>
            <span className="thought-title">{thoughtTitle(text) || t.activity.thought}</span>
          </span>
        </summary>
        <div className="thinking-body">{text.trim()}</div>
      </details>
    </li>
  );
}

/**
 * The tool calls and thinking between two pieces of reply text, as one collapsed row: how many actions
 * and thoughts, or while it streams, the step in progress. Open it to see every step in order.
 */
function ActivityGroup({
  items,
  live,
  last,
  label,
  children,
  className,
}: {
  items: ActivityItem[];
  live: boolean;
  last: boolean;
  label?: string;
  children?: ReactNode;
  /** Focus reading's layer class (`focus-detail`): what a folded reply hides. */
  className?: string;
}) {
  const t = useT();
  const { actions, thoughts, failed } = activityCounts(items);
  const tail = items[items.length - 1];
  const thinking = live && last && tail.kind === 'thinking' ? tail.text : undefined;
  // Inside a subagent, the step it is on, after the names of the subagents it is in (`Explore › Read`).
  const at = live ? runningStep(items) : undefined;
  const running = at?.part;
  const runningName = at ? [...at.agents, subagentName(at.part)].join(' › ') : undefined;
  const counts = [actions > 0 && t.message.actions(actions), thoughts > 0 && t.message.thoughts(thoughts)].filter(Boolean).join(' · ');
  const busy = thinking !== undefined || running !== undefined;
  return (
    <details className={`tool-group${className ? ` ${className}` : ''}`} aria-label={label}>
      <summary>
        <span className="tool-icon" aria-hidden>
          {busy ? <LogoSpinner /> : actions > 0 ? '⚙' : '💭'}
        </span>
        {thinking !== undefined ? (
          <span className="tool-summary">
            <span className="thinking-label">{t.activity.thinking}</span> <span className="thinking-tail">{thoughtTail(thinking)}</span>
          </span>
        ) : running ? (
          <span className="tool-summary running-step">
            <span className="running-name" title={runningName}>
              {runningName}
            </span>
            {running.detail && (
              <span className="running-more">
                <span className="running-sep" aria-hidden>
                  ·
                </span>
                <ToolDetail detail={running.detail} className="running-detail" />
              </span>
            )}
          </span>
        ) : (
          <span className="tool-summary">{label ?? (actions === 0 && thoughts === 1 ? t.activity.thought : counts)}</span>
        )}
        {(label || (busy && items.length > 1)) && <span className="activity-count">{counts}</span>}
        {failed > 0 && <span className="tool-failed">{t.message.failed(failed)}</span>}
      </summary>
      <ul>
        {items.map((i) => (
          <ActivityStep key={i.key} item={i} />
        ))}
      </ul>
      {children}
    </details>
  );
}

/**
 * Something the agent asked to send (an outbox item): what goes where, as it will go out, with Send
 * and Discard while it waits; then what became of it. Only Send sends it.
 */
function OutboxCard({ part, convId, agentName }: { part: OutboxPart; convId: string; agentName: string }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const answer = async (action: 'send' | 'discard') => {
    setBusy(true);
    setError('');
    try {
      await api.answerOutbox(convId, part.id, action);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const waiting = part.status === 'pending';
  const note = part.preview.note;
  const doc = part.preview.document;
  const toolReq = part.preview.toolRequest;
  const safeHref = toolReq && isSafeSettingsHref(toolReq.settingsHref) ? toolReq.settingsHref : '#/settings/apps';
  const saving = note || doc;
  const approve =
    doc && doc.before === null ? t.outbox.document.create : note && note.before === null ? t.outbox.note.create : t.outbox.note.save;
  const posting = part.tool === 'slack_send_message' || part.tool === 'teams_send_message';
  // A mail goes out as a mail ("Confirm and send"); a post or an invitation is confirmed as such.
  const mail = part.tool === 'mail_send';
  // A fixed command's run whose code changed since it was pinned: Send waits for the user's approval, here.
  const changed = waiting && part.command?.changed?.length ? part.command : undefined;
  const status = toolReq
    ? waiting && toolReq.status === 'needs-setup'
      ? t.outbox.toolRequest.needsSetupBadge
      : t.outbox.toolRequest.status[part.status]
    : doc && part.status === 'failed'
      ? t.outbox.document.check
      : saving
        ? t.outbox.note.status[part.status]
        : posting && part.status === 'failed'
          ? t.outbox.deliveryFailed
          : mail && part.status === 'sent'
            ? t.outbox.mailSent
            : t.outbox.status[part.status];
  return (
    <section
      id={`outbox-${part.id}`}
      tabIndex={-1}
      className={`outbox-card outbox-${part.status}${waiting ? ' decision-card' : ''}${toolReq ? ' tool-request-card' : ''}`}
      aria-label={
        toolReq
          ? t.outbox.toolRequest.label(agentName)
          : doc
            ? t.outbox.document.label(agentName)
            : note
              ? t.outbox.note.label(agentName)
              : t.outbox.label(agentName)
      }
    >
      <header className="approval-head">
        <span className="approval-icon" aria-hidden>
          {toolReq ? <AppsIcon size={16} /> : saving ? <PencilIcon /> : '✉'}
        </span>
        <strong>{part.title}</strong>
        <span className="approval-waiting">{status}</span>
      </header>
      {part.preview.fields.length > 0 && (
        <dl className="outbox-fields">
          {part.preview.fields.map((f, i) => (
            <div key={i}>
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {toolReq?.warning && <p className="local-chrome-warn small">{toolReq.warning}</p>}
      {toolReq?.setupHint && <p className="muted small tool-request-hint">{toolReq.setupHint}</p>}
      {doc && <DocumentPreview document={doc} />}
      {note && <NotePreview note={note} />}
      {part.preview.body && <pre className="outbox-body">{part.preview.body}</pre>}
      {part.result && <p className="approval-reason">{doc ? <DocumentResult text={part.result} /> : part.result}</p>}
      {error && <p className="error-line">{error}</p>}
      {changed && (
        <>
          <p className="warn-line small">{t.handoffs.command.outboxChanged}</p>
          <CommandChanges convId={convId} commandId={changed.id} changed={changed.changed ?? []} />
        </>
      )}
      {waiting && (
        <>
          <p className="muted small">
            {toolReq
              ? toolReq.status === 'can-enable'
                ? t.outbox.toolRequest.hintEnable
                : t.outbox.toolRequest.hintSetup
              : doc
                ? t.outbox.document.hint
                : note
                  ? t.outbox.note.hint
                  : t.outbox.hint(mail)}
          </p>
          <div className="approval-actions">
            {toolReq ? (
              toolReq.status === 'can-enable' ? (
                <>
                  <button type="button" className="primary small-button" disabled={busy} onClick={() => answer('send')}>
                    {t.outbox.toolRequest.enable}
                  </button>
                  <a className="ghost small-button tool-request-link" href={safeHref}>
                    {t.outbox.toolRequest.openSettings}
                  </a>
                  <button type="button" className="ghost small-button" disabled={busy} onClick={() => answer('discard')}>
                    {t.outbox.toolRequest.dismiss}
                  </button>
                </>
              ) : (
                <>
                  <a className="primary small-button tool-request-link" href={safeHref}>
                    {t.outbox.toolRequest.openSettingsToConnect}
                  </a>
                  <button type="button" className="ghost small-button" disabled={busy} onClick={() => answer('discard')}>
                    {t.outbox.toolRequest.dismiss}
                  </button>
                </>
              )
            ) : (
              <>
                <button type="button" className="primary small-button" disabled={busy} onClick={() => answer('send')}>
                  {saving ? approve : mail ? t.outbox.send : t.outbox.confirm}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => answer('discard')}>
                  {t.outbox.discard}
                </button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}

/**
 * A fixed command a schedule ran did not run, its code having changed since it was pinned (the note of
 * that time holds it): what changed and the approval it waits for, or that it was approved since.
 */
function CommandChangedCard({ part, convId }: { part: Extract<MessagePart, { type: 'command-changed' }>; convId: string }) {
  const c = useT().handoffs.command;
  return (
    <section className={`outbox-card ${part.approved ? 'outbox-sent' : 'outbox-pending'}`} aria-label={c.changedTitle(part.name)}>
      <header className="approval-head">
        <span className="approval-icon" aria-hidden>
          <CommandIcon size={16} />
        </span>
        <strong>{c.changedTitle(part.name)}</strong>
        <span className="approval-waiting">{part.approved ? c.changedApproved : c.changedWaiting}</span>
      </header>
      {!part.approved && <CommandChanges convId={convId} commandId={part.commandId} changed={part.changed} />}
    </section>
  );
}

/**
 * Policy-refusal member handoff card: shown when a member hit its model's content/safety policy.
 * Offers existing team members first, then locally ready CLIs, plus Dismiss; never switches without a click.
 */
function PolicyHandoffCard({
  part,
  convId,
  messageId,
  agentName,
  isLead,
  running,
}: {
  part: MemberHandoffPart;
  convId: string;
  messageId: string;
  agentName: string;
  isLead?: boolean;
  running?: boolean;
}) {
  const t = useT().policyHandoff;
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const waiting = part.status === 'pending';

  const switchTo = async (optionId: string) => {
    setBusyId(optionId);
    setError('');
    try {
      await api.answerPolicyHandoff(convId, messageId, { action: 'switch', optionId });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const dismiss = async () => {
    setBusyId('__dismiss__');
    setError('');
    try {
      await api.answerPolicyHandoff(convId, messageId, { action: 'dismiss' });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const stateClass = part.status === 'switched' ? 'outbox-sent' : part.status === 'dismissed' ? 'outbox-discarded' : 'outbox-pending';

  return (
    <section className={`outbox-card policy-handoff-card ${stateClass}`} aria-label={t.ariaLabel(agentName, isLead)}>
      <header className="approval-head">
        <span className="approval-icon" aria-hidden>
          <FollowUpIcon size={16} />
        </span>
        <strong>{t.title}</strong>
        <span className="approval-waiting">{t.status[part.status]}</span>
      </header>
      {waiting ? (
        <>
          <p className="policy-handoff-note small">{t.intro(agentName, isLead)}</p>
          {part.reason && <p className="policy-handoff-reason muted small">{part.reason}</p>}
          {error && <p className="error-line">{error}</p>}
          <div className="approval-actions policy-handoff-actions">
            {part.options.map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                className={`${idx === 0 ? 'primary' : 'ghost'} small-button policy-handoff-btn`}
                disabled={busyId !== null || Boolean(running)}
                onClick={() => switchTo(opt.id)}
              >
                <span className="policy-handoff-dot" style={{ background: providerColor(opt.provider) }} aria-hidden />
                <span>{busyId === opt.id ? t.switching : opt.kind === 'member' ? t.askMember(opt.name) : t.addAndAsk(opt.name)}</span>
              </button>
            ))}
            <button type="button" className="ghost small-button" disabled={busyId !== null} onClick={dismiss}>
              {t.dismiss}
            </button>
          </div>
        </>
      ) : part.status === 'switched' && part.chosen ? (
        <p className="policy-handoff-note muted small">
          {part.chosen.added ? t.switchedAdded(part.chosen.name) : t.switched(part.chosen.name)}
        </p>
      ) : null}
    </section>
  );
}

/**
 * A schedule the reply proposed (its `<schedule>` block): what it would send and when, and, while it
 * waits, creating it as it is, changing it in the schedule's form first, or dismissing it. Its times are
 * this browser's time zone's.
 */
function ScheduleCard({
  part,
  convId,
  messageId,
  agentName,
  hasSchedule,
  commandsKey,
  onEdit,
}: {
  part: SchedulePart;
  convId: string;
  messageId: string;
  agentName: string;
  hasSchedule: boolean;
  commandsKey?: string;
  onEdit?: (messageId: string, proposal: ScheduleProposal) => void;
}) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const p = part.proposal;
  const zone = browserTimeZone();
  const waiting = !part.status;
  // The fixed command it names, as saved in the working directory (read while it waits: the user may save it meanwhile).
  const [saved, setSaved] = useState<FixedCommand[]>();
  const named = p.command;
  const readSaved = useMemo(
    () => () =>
      named
        ? api.conversationCommands(convId).then(
            (list) => setSaved(list),
            () => setSaved(undefined),
          )
        : Promise.resolve(),
    [convId, named],
  );
  // Again whenever a command card of the chat is saved: the command it names is often proposed in the same reply.
  useEffect(() => {
    if (waiting) void readSaved();
  }, [waiting, readSaved, commandsKey]);
  const command = named ? saved?.find((c) => c.name === named) : undefined;
  const gaps = proposalGaps(
    p,
    zone,
    Date.now(),
    saved?.map((c) => c.name),
  );
  const when = describeRepeat(proposalUpdate(p, zone).repeat, t, lang);
  const answer = async (action: 'create' | 'dismiss') => {
    setBusy(true);
    setError('');
    try {
      await api.answerProposal(convId, messageId, action, zone);
    } catch (e) {
      setError((e as Error).message);
      // Its command may have been saved, or removed, since it was read.
      void readSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className={`outbox-card schedule-proposal ${part.status ? `outbox-${part.status === 'created' ? 'sent' : 'discarded'}` : 'outbox-pending'}`}
      aria-label={`${t.proposal.title} · @${agentName}`}
    >
      <header className="approval-head">
        <span className="approval-icon" aria-hidden>
          <ClockIcon size={16} />
        </span>
        <strong>{t.proposal.title}</strong>
        {part.status && <span className="approval-waiting">{part.status === 'created' ? t.proposal.created : t.proposal.dismissed}</span>}
      </header>
      <dl className="outbox-fields">
        <div>
          <dt>{t.proposal.message}</dt>
          <dd className="schedule-proposal-text">{p.text}</dd>
        </div>
        <div>
          <dt>{t.proposal.when}</dt>
          <dd>{when}</dd>
        </div>
        {p.goal && (
          <div>
            <dt>{t.proposal.goal}</dt>
            <dd>{p.goal}</dd>
          </div>
        )}
        {named && (
          <div>
            <dt>{t.proposal.command}</dt>
            <dd>
              <code>{named}</code> {p.commandOnly ? t.proposal.commandOnly : t.proposal.commandFirst}
            </dd>
          </div>
        )}
      </dl>
      {p.newChat && <p className="small">{t.proposal.newChat}</p>}
      {named && waiting && (
        <p className="warn-line small">{command?.publishes ? t.proposal.commandPublishes : t.proposal.commandUnattended}</p>
      )}
      {error && <p className="error-line">{error}</p>}
      {waiting && (
        <>
          <p className="muted small">
            {gaps.includes('past')
              ? t.proposal.gapPast
              : gaps.includes('account')
                ? t.proposal.gapAccount
                : gaps.includes('command')
                  ? t.proposal.gapCommand(named ?? '')
                  : t.proposal.note}
            {hasSchedule ? ` ${t.proposal.replaces}` : ''}
          </p>
          <div className="approval-actions">
            {/* A command not saved yet (as far as this card read) leaves Create on: the server says whether it is. */}
            <button
              type="button"
              className="primary small-button"
              disabled={busy || gaps.some((g) => g !== 'command')}
              onClick={() => answer('create')}
            >
              {busy ? t.proposal.creating : t.proposal.create}
            </button>
            {onEdit && (
              <button type="button" className="ghost small-button" disabled={busy} onClick={() => onEdit(messageId, p)}>
                {t.proposal.edit}
              </button>
            )}
            <button type="button" className="ghost small-button" disabled={busy} onClick={() => answer('dismiss')}>
              {t.proposal.dismiss}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** A quote this long or longer, of what a block not sent or applied said, is folded: it may be as long as the agent wrote. */
const QUOTE_FOLD_AT = 280;

/** What a block not sent or applied said, which its reply's text no longer has: folded when long. */
function WrittenQuote({ text }: { text: string }) {
  const p = useT().taskGroup.part;
  if (!text) return null;
  if (text.length < QUOTE_FOLD_AT) return <span className="task-part-quote">{text}</span>;
  return (
    <details className="task-part-fold">
      <summary>{p.showWritten(text.length)}</summary>
      <span className="task-part-quote">{text}</span>
    </details>
  );
}

/**
 * What a reply did in its task group: the messages it sent other threads (or why one was not sent), the
 * cards it added or moved, and what it said this thread handles; a link to the project's board (its page, opened at
 * the Board section).
 */
function TaskPartCard({ part }: { part: TaskPart }) {
  const t = useT();
  const k = t.taskGroup;
  const p = k.part;
  return (
    <section className="task-part" aria-label={p.title(part.name)}>
      <header className="task-part-head">
        <BoardIcon size={15} />
        <span>{p.title(part.name)}</span>
        {part.groupId && (
          <a className="task-part-board task-inline-link" href={hashFor({ page: 'task', id: part.groupId, section: 'board' })}>
            <span className="task-link-text">{p.openBoard}</span>
            <span className="task-link-icon" aria-hidden="true">
              <ArrowUpRightIcon size={13} />
            </span>
          </a>
        )}
      </header>
      <ul>
        {part.actions.map((a, i) => {
          // Secrets blanked before the other chats saw it (`taskGroups.ts`): said under its line.
          const hidden = 'hidden' in a && a.hidden ? <span className="task-part-hidden">{p.hidden(a.hidden)}</span> : null;
          if (a.kind === 'message') {
            // Not sent: why, and what it said (taken out of the reply's text, so shown here).
            if (a.status === 'skipped')
              return (
                <li key={i} className="skipped">
                  {p.notSent[a.reason ?? 'empty']({
                    ...(a.to !== undefined ? { to: a.to } : {}),
                    ...(a.toUser ? { toUser: true } : {}),
                    // As the server counted it (set only when over the limit): what is shown is blanked, so it may differ.
                    chars: a.chars ?? 0,
                    max: TASK_LIMITS.messageChars,
                  })}
                  <WrittenQuote text={a.text} />
                  {hidden}
                </li>
              );
            return (
              <li key={i}>
                {a.toUser ? p.sentToUser : a.to ? p.sentTo(a.to) : p.sentAll}
                {a.held && <span className="task-tag task-message-held">{k.heldMessage}</span>}
                {a.expectReply && <span className="task-tag">{k.expectReplyMessage}</span>}
                {a.replyCycle && <span className="task-tag task-message-held">{k.replyCycleMessage}</span>}
                <span className="task-part-quote">{a.text}</span>
                {hidden}
              </li>
            );
          }
          // Not applied for where or how it was written, or its reply not finished: why, and what it said, if taken.
          if (a.kind === 'unapplied')
            return (
              <li key={i} className="skipped">
                {p.unapplied({
                  block: a.block,
                  reason: a.reason,
                  ...(a.why ? { why: a.why } : {}),
                  ...(a.to !== undefined ? { to: a.to } : {}),
                  ...(a.toUser ? { toUser: true } : {}),
                  ...(a.block === 'card' && a.text ? { title: a.text } : {}),
                  max: TASK_LIMITS.blocksPerReply,
                })}
                {a.block !== 'card' && <WrittenQuote text={a.text} />}
                {hidden}
              </li>
            );
          if (a.kind === 'card') {
            // Not done: why; one too long never cut, so what it said is shown here (its title, or its notes).
            if (a.skipped) {
              const long = a.skipped === 'too-long' ? (a.field ?? 'title') : undefined;
              return (
                <li key={i} className="skipped">
                  {p.cardSkipped[a.skipped]({
                    title: a.title,
                    ...(a.id ? { id: a.id } : {}),
                    ...(long ? { field: long } : {}),
                    chars: a.chars ?? 0,
                    max: long === 'notes' ? TASK_LIMITS.cardNotesChars : TASK_LIMITS.cardTitleChars,
                  })}
                  {long && <WrittenQuote text={long === 'notes' ? (a.notes ?? '') : a.title} />}
                  {hidden}
                </li>
              );
            }
            const line = a.op === 'created' ? p.cardCreated(a.title, k.columns[a.status]) : p.cardUpdated(a.title, k.columns[a.status]);
            return (
              <li key={i}>
                {a.thread ? `${line} · ${p.cardOn(a.thread)}` : line}
                {a.notes && <span className="task-part-quote">{a.notes}</span>}
                {a.notesKept && <span className="task-part-hidden">{p.notesKept}</span>}
                {hidden}
              </li>
            );
          }
          if (a.kind === 'share') {
            // The chat's folder shared with the project's: which files, or why not (what looked like a secret, a
            // line each, or the conflict); nothing to say of a share that had nothing to do but that.
            if (a.status === 'shared')
              return (
                <li key={i}>
                  {p.shared(a.files?.length ?? 0)}
                  {a.text && <span className="task-part-quote">{a.text}</span>}
                  {a.files?.length ? <span className="task-part-hidden">{a.files.join(', ')}</span> : null}
                </li>
              );
            // One with a summary too long: what it wrote, never sent cut.
            if (a.reason === 'too-long')
              return (
                <li key={i} className="skipped">
                  {p.shareTooLong({ chars: a.chars ?? a.text.length, max: TASK_LIMITS.messageChars })}
                  <WrittenQuote text={a.text} />
                </li>
              );
            return (
              <li key={i} className="skipped">
                {p.notShared[a.reason ?? 'nothing']}
                {a.detail && <span className="task-part-quote">{a.detail}</span>}
              </li>
            );
          }
          return a.skipped ? (
            <li key={i} className="skipped">
              {p.purposeSkipped[a.skipped]({ chars: a.chars ?? a.text.length, max: TASK_LIMITS.purposeChars })}
              {a.skipped === 'too-long' && <WrittenQuote text={a.text} />}
              {hidden}
            </li>
          ) : (
            <li key={i}>
              {p.purpose(a.text)}
              {hidden}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * Collapsible disclosure showing the exact long-term memory notes injected into this turn's prompt
 * (budgeted pinned notes on fresh sessions plus turn-recalled notes). Dropped on shared pages.
 */
function MemoryRecalledDisclosure({ part, className }: { part: MemoryRecalledPart; className?: string }) {
  const t = useT();
  const r = t.longTerm.recalled;
  const count = part.notes.length;
  return (
    <details className={`memory-recalled${className ? ` ${className}` : ''}`} aria-label={r.title(count)}>
      <summary className="memory-recalled-summary">
        <span className="memory-recalled-icon" aria-hidden>
          <MemoryIcon size={14} />
        </span>
        <span className="memory-recalled-label">{r.title(count)}</span>
        <svg className="memory-recalled-caret" width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M4 6l4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </summary>
      <ul className="memory-recalled-list">
        {part.notes.map((n, i) => {
          const scopeLabel =
            n.scope === 'project' && n.cwd
              ? t.longTerm.folder(folderName(n.cwd))
              : n.scope === 'group'
                ? r.groupScope
                : t.longTerm.everywhere;
          return (
            <li key={`${n.id}-${i}`} className="memory-recalled-item">
              <p className="memory-recalled-text">{n.text}</p>
              <div className="memory-recalled-meta">
                <span className={`memory-recalled-pill memory-recalled-source-${n.source}`}>{r.source[n.source]}</span>
                <span className="memory-recalled-pill" title={n.cwd}>
                  {scopeLabel}
                </span>
                {n.kind && <span className="memory-recalled-pill">{t.longTerm.kinds[n.kind]}</span>}
                {n.basis && <span className="memory-recalled-pill">{t.longTerm.basis[n.basis]}</span>}
              </div>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

/**
 * What a reply saved to long-term memory: each note, where it stands now (the server updates the card
 * when the note changes), and what the user can do with it here; the rest is in Settings.
 */
function MemoryCard({ part }: { part: MemoryPart }) {
  const t = useT();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const act = async (id: string, call: () => Promise<unknown>) => {
    setBusy(id);
    setError('');
    try {
      await call();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  };
  const c = t.longTerm.card;
  return (
    <section className="memory-card" aria-label={c.title}>
      <header className="memory-card-head">
        <MemoryIcon size={16} />
        <strong>{c.title}</strong>
      </header>
      <ul className="memory-card-notes">
        {part.notes.map((n, i) => {
          const id = n.id;
          const entry = cardEntry(n);
          return (
            <li key={`${id ?? ''}-${i}`} className={`memory-card-note memory-${n.status}`}>
              <span className="memory-op">{c.op[n.op]}</span>
              <span className="memory-text">{n.text || id}</span>
              {entry.status && (
                <span className="memory-status">{n.status === 'skipped' && n.skipped ? c.skipped[n.skipped] : c.status[n.status]}</span>
              )}
              {id && entry.action === 'keep' && (
                <span className="memory-actions">
                  <button
                    type="button"
                    className="primary small-button"
                    disabled={busy === id}
                    onClick={() => void act(id, () => api.editMemoryNote(id, { state: 'active' }))}
                  >
                    {t.longTerm.keep}
                  </button>
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={busy === id}
                    onClick={() => void act(id, () => api.deleteMemoryNote(id))}
                  >
                    {t.longTerm.discard}
                  </button>
                </span>
              )}
              {id && (entry.action === 'archive' || entry.action === 'restore') && (
                <span className="memory-actions">
                  <button
                    type="button"
                    className="ghost small-button"
                    disabled={busy === id}
                    onClick={() =>
                      void act(id, () => api.editMemoryNote(id, { state: entry.action === 'archive' ? 'archived' : 'active' }))
                    }
                  >
                    {entry.action === 'archive' ? t.longTerm.archive : t.longTerm.restore}
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p className="error-line">{error}</p>}
    </section>
  );
}

/** What a reply said about the goal its schedule tracks (its `<progress>` block). */
function ProgressCard({ status, text }: { status: ProgressStatus; text: string }) {
  const t = useT();
  return (
    <div className={`progress-card progress-${status}`} role="note" aria-label={t.schedule.progress.label}>
      <span className="progress-status">{t.schedule.progress.status[status]}</span>
      {text && <span className="progress-text">{text}</span>}
    </div>
  );
}

/** The body a program sent through the schedule's webhook with this message: data, shown as it came. */
function EventBlock({ event, source }: { event: string; source?: EventSource }) {
  const t = useT();
  return (
    <details className="event-block">
      <summary>{source && source !== 'webhook' ? t.schedule.watch.eventTags[source] : t.schedule.hook.eventTag}</summary>
      <pre>{shownEvent(event, source)}</pre>
    </details>
  );
}

/** The agent's plan / to-do list. */
function TodoList({ entries, className }: { entries: PlanEntry[]; className?: string }) {
  const t = useT();
  const done = entries.filter((e) => e.status === 'completed').length;
  return (
    <div className={`todo${className ? ` ${className}` : ''}`}>
      <div className="todo-head">
        <strong>{t.activity.todo}</strong>
        <span className="muted small">
          {done} / {entries.length}
        </span>
      </div>
      <ul>
        {entries.map((e, i) => (
          <li key={i} className={`todo-item ${e.status}`}>
            <span className="todo-mark" aria-hidden>
              {e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '◐' : '○'}
            </span>
            <span>{e.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** One resolved approval line (optionally with a repeat count when identical requests were deduplicated). */
function ApprovalDoneLine({
  part,
  outcome,
  agentName,
  count = 1,
  className,
}: {
  part: ApprovalPart;
  outcome: ApprovalOutcome;
  agentName: string;
  count?: number;
  className?: string;
}) {
  const t = useT();
  const status = outcome === 'denied' || outcome === 'withdrawn' || outcome === 'expired' ? outcome : 'allowed';
  const heading = `@${agentName} ${t.approval.heading[part.kind]}${part.kind === 'other' && part.tool ? ` ${part.tool}` : ''}`;
  const outcomeText =
    outcome === 'allowedAuto'
      ? t.approval.allowedAuto
      : outcome === 'reviewApproved'
        ? t.approval.reviewApproved
        : outcome === 'allowedAlways'
          ? t.approval.allowedAlways
          : outcome === 'allowed'
            ? t.approval.allowed
            : outcome === 'denied'
              ? t.approval.denied
              : outcome === 'withdrawn'
                ? t.approval.withdrawn
                : t.approval.expired;
  // The lead agent's reason it approved it ("Approve for me").
  const why = outcome === 'reviewApproved' && part.review?.reason ? part.review.reason : '';
  const countBadge =
    count > 1 ? (
      <span className="approval-count" aria-label={t.approval.times(count)}>
        ×{count}
      </span>
    ) : null;
  const said = (
    <span className="approval-outcome">
      {part.grantedFolder ? (
        t.approval.grantedFolderDone(part.grantedFolder)
      ) : (
        <>
          {outcomeText}
          {why ? t.approval.withNote(why) : ''}
          {part.note ? t.approval.withNote(part.note) : ''}
        </>
      )}
      {countBadge}
    </span>
  );
  const mark = (
    <span className="approval-mark" aria-hidden>
      {status === 'allowed' ? '✓' : status === 'denied' ? '✗' : status === 'withdrawn' ? '↩' : '–'}
    </span>
  );
  const extra = className ? ` ${className}` : '';
  // A long command: its first line beside the answer, click it to read all of it. Never the files a
  // change names, whose names a cut at the end would hide (they wrap as they are).
  const fold = part.detail && part.kind !== 'edit' ? foldedDetail(part.detail) : undefined;
  if (fold) {
    return (
      <details className={`approval-done approval-fold ${status}${extra}`}>
        <summary>
          {mark}
          <span className="approval-text">
            <code className="approval-head-line">{fold.head}</code>
            {fold.more > 0 && <span className="approval-more">{t.approval.moreLines(fold.more)}</span>}
            {said}
          </span>
        </summary>
        <pre className="approval-full">{part.detail}</pre>
      </details>
    );
  }
  return (
    <div className={`approval-done ${status}${extra}`}>
      {mark}
      {/* One run of text, so a command that wraps goes under itself and the mark stays beside it. */}
      <span className="approval-text">
        <span className="approval-what">{part.detail ? <code>{part.detail}</code> : heading}</span>
        {said}
      </span>
    </div>
  );
}

/**
 * Resolved approvals from one work stretch: a single quiet line (with `×N` when repeated) when every
 * approval deduplicates to one entry, or one collapsible summary row when several distinct actions or
 * outcomes occurred, keeping every detail one click away.
 */
function ApprovalGroup({
  parts,
  agentName,
  live,
  className,
}: {
  parts: ApprovalPart[];
  agentName: string;
  live: boolean;
  className?: string;
}) {
  const t = useT();
  const entries = useMemo(() => dedupeApprovals(parts, live), [parts, live]);
  const summary = useMemo(() => summarizeApprovals(parts, live), [parts, live]);
  const mode = approvalDisplayMode(entries.length);
  if (mode === 'empty') return null;
  if (mode === 'inline') {
    const only = entries[0]!;
    return <ApprovalDoneLine part={only.part} outcome={only.outcome} agentName={agentName} count={only.count} className={className} />;
  }

  const g = t.approval.group;
  const tone = summary.allowed > 0 ? 'allowed' : summary.denied > 0 ? 'denied' : summary.withdrawn > 0 ? 'withdrawn' : 'expired';
  const markGlyph = tone === 'allowed' ? '✓' : tone === 'denied' ? '✗' : tone === 'withdrawn' ? '↩' : '–';
  const headline =
    summary.allowed > 0
      ? summary.auto === summary.allowed
        ? g.allowedAuto(summary.allowed)
        : summary.review === summary.allowed
          ? g.reviewApproved(summary.allowed)
          : g.allowed(summary.allowed)
      : summary.denied > 0
        ? g.denied(summary.denied)
        : summary.withdrawn > 0
          ? g.withdrawn(summary.withdrawn)
          : g.expired(summary.expired);

  // Breakdown of allowed sources only when mixed (pure auto / pure lead-review / pure manual already say so in headline).
  const breakdown: string[] = [];
  if (summary.allowed > 0 && summary.auto !== summary.allowed && summary.review !== summary.allowed) {
    if (summary.review > 0) breakdown.push(g.reviewCount(summary.review));
    if (summary.auto > 0) breakdown.push(g.autoCount(summary.auto));
  }
  const extras: string[] = [];
  if ((summary.allowed > 0 || summary.denied > 0) && summary.withdrawn > 0) extras.push(g.withdrawnCount(summary.withdrawn));
  if ((summary.allowed > 0 || summary.denied > 0 || summary.withdrawn > 0) && summary.expired > 0)
    extras.push(g.expiredCount(summary.expired));
  const extraClass = className ? ` ${className}` : '';

  return (
    <details className={`approval-done approval-group ${tone}${extraClass}`}>
      <summary>
        <span className="approval-mark" aria-hidden>
          {markGlyph}
        </span>
        <span className="approval-group-main">
          <span className="approval-group-summary">{headline}</span>
          {breakdown.length > 0 && <span className="approval-group-breakdown">· {breakdown.join(' · ')}</span>}
        </span>
        {summary.allowed > 0 && summary.denied > 0 && <span className="approval-group-denied">{g.deniedCount(summary.denied)}</span>}
        {extras.length > 0 && <span className="approval-group-extra">{extras.join(' · ')}</span>}
      </summary>
      <ul>
        {entries.map((entry, idx) => (
          <li key={`${entry.part.id}-${idx}`}>
            <ApprovalDoneLine part={entry.part} outcome={entry.outcome} agentName={agentName} count={entry.count} />
          </li>
        ))}
      </ul>
    </details>
  );
}

/** An agent asks to do something its permission does not cover. */
function ApprovalCard({
  part,
  agentName,
  live,
  onAnswer,
  onExplain,
  showApproveForMeTip,
}: {
  part: ApprovalPart;
  agentName: string;
  live: boolean;
  onAnswer: ((approvalId: string, answer: ApprovalAnswer) => Promise<void>) | undefined;
  onExplain: ((approvalId: string) => Promise<void>) | undefined;
  showApproveForMeTip?: boolean;
}) {
  const t = useT();
  const [note, setNote] = useState('');
  const [sending, setSending] = useState(false);
  const [requestingExplain, setRequestingExplain] = useState(false);
  const [commandExpanded, setCommandExpanded] = useState(false);
  const status = effectiveApprovalStatus(part, live);
  // Read once per command, not at every render of a streaming reply (a long here-document takes a while),
  // and only while it waits: an answered card shows no such line.
  const explained = useMemo(
    () => (status === 'pending' ? approvalExplanation({ kind: part.kind, detail: part.detail }, t.approval) : undefined),
    [status, part.kind, part.detail, t],
  );
  const impacts = useMemo(
    () =>
      status === 'pending'
        ? approvalImpacts({
            kind: part.kind,
            detail: part.detail,
            outsideSandbox: part.outsideSandbox,
            blockedFolder: part.blockedFolder,
          })
        : [],
    [status, part.kind, part.detail, part.outsideSandbox, part.blockedFolder],
  );
  const heading = `@${agentName} ${t.approval.heading[part.kind]}${part.kind === 'other' && part.tool ? ` ${part.tool}` : ''}`;

  const outcome = approvalOutcome(part, live);
  if (outcome !== 'pending') {
    return <ApprovalDoneLine part={part} outcome={outcome} agentName={agentName} />;
  }

  const reviewing = part.review?.status === 'reviewing';
  const explaining = requestingExplain || part.explain?.status === 'explaining';
  const answer = async (a: ApprovalAnswer) => {
    if (!onAnswer) return;
    setSending(true);
    try {
      await onAnswer(part.id, a);
    } finally {
      setSending(false);
    }
  };
  const triggerExplain = async () => {
    if (!onExplain || explaining) return;
    setRequestingExplain(true);
    try {
      await onExplain(part.id);
    } finally {
      setRequestingExplain(false);
    }
  };

  // Multi-line commands (> 3 lines) on outside-sandbox cards preview the first 2 lines with a toggle
  // so non-technical users see the plain-language guide and actions without scrolling past a long script.
  const detailLines = part.detail ? part.detail.split('\n') : [];
  const foldLongOutside = Boolean(part.outsideSandbox && detailLines.length > 3);
  const shownDetail = foldLongOutside && !commandExpanded ? `${detailLines.slice(0, 2).join('\n')}\n…` : part.detail;

  // Structured plain-language guide from either on-demand explain or Approve-for-me's flagged review.
  const guide =
    part.explain?.status === 'done'
      ? {
          summary: part.explain.summary,
          whyOutside: part.explain.whyOutside,
          risk: part.explain.risk,
          suggestion: part.explain.suggestion,
        }
      : part.review?.status === 'flagged' && (part.review.summary || part.review.risk || part.review.suggestion)
        ? {
            summary: part.review.summary,
            whyOutside: undefined,
            risk: part.review.risk,
            suggestion: part.review.suggestion,
          }
        : undefined;
  const canAskExplain = Boolean(!reviewing && !part.noExplain && onExplain && part.detail?.trim() && !guide);
  const blockedFolderName = part.blockedFolder ? folderShortName(part.blockedFolder) : undefined;

  // "Approve for me" still reviewing it: nothing waits for the user yet, so the card does not look as if
  // it did (no pause sign, no warning colour, its answers secondary), and says what happens next.
  return (
    <section className={`approval-card${reviewing ? ' reviewing' : ''}`} id={`approval-${part.id}`} aria-label={heading}>
      <header className="approval-head">
        <span className="approval-icon" aria-hidden>
          {reviewing ? <LogoSpinner size={14} /> : '⏸'}
        </span>
        <strong>{heading}</strong>
        <span className={`approval-waiting${reviewing ? ' approval-reviewing' : ''}`}>
          {reviewing ? t.approval.reviewing : t.approval.waiting}
        </span>
      </header>
      {/* What the command does, in plain words, before the command itself: Harness Relay's own reading of
          it, never the agent's (its CLI's description, often a tool's title, stays under the command). */}
      {explained && <p className="approval-explain">{explained}</p>}
      {impacts.length > 0 && (
        <ul className="approval-impacts" aria-label={t.approval.explainRisk}>
          {impacts.map((imp) => (
            <li key={imp.key} className={`approval-impact-chip ${imp.tone}`} title={imp.key === 'folder' ? imp.path : undefined}>
              {imp.key === 'folder' ? t.approval.impacts.folder(folderShortName(imp.path)) : t.approval.impacts[imp.key]}
            </li>
          ))}
        </ul>
      )}
      {shownDetail && <pre className="approval-detail">{shownDetail}</pre>}
      {foldLongOutside && (
        <button
          type="button"
          className="ghost small-button approval-cmd-toggle"
          onClick={() => setCommandExpanded((v) => !v)}
          aria-expanded={commandExpanded}
        >
          {commandExpanded ? t.approval.hideCommand : t.approval.showCommand(detailLines.length)}
        </button>
      )}
      {part.reason && part.reason !== part.detail && <p className="approval-reason">{part.reason}</p>}
      {part.outsideSandbox && <p className="approval-reason approval-sandbox">{t.approval.outsideSandbox}</p>}
      {part.blockedFolder && <p className="approval-reason approval-grant-hint">{t.approval.grantFolderHint(part.blockedFolder)}</p>}
      {part.readOnlySandbox && <p className="approval-reason approval-sandbox">{t.approval.readOnlySandbox}</p>}
      {/* "Approve for me": what the lead agent says of it, or Harness Relay's reason it was never reviewed.
          One it approved goes through at once, so nothing is said of it here. */}
      {part.review && part.review.status !== 'approved' && (
        <p className={`approval-reason approval-review ${part.review.status}`} role={reviewing ? 'status' : undefined}>
          {reviewing
            ? t.approval.reviewingHint
            : part.review.status === 'flagged'
              ? t.approval.reviewFlagged(part.review.reason ?? '')
              : part.review.status === 'skipped'
                ? part.review.reason
                : t.approval.reviewFailed(part.review.reason ?? '')}
        </p>
      )}
      {guide && (
        <div className="approval-plain-guide">
          <strong className="approval-guide-title">{t.approval.explainHeading}</strong>
          {guide.summary && (
            <p className="approval-guide-row">
              <span className="approval-guide-label">{t.approval.explainWhat}</span>
              <span>{guide.summary}</span>
            </p>
          )}
          {guide.whyOutside && (
            <p className="approval-guide-row">
              <span className="approval-guide-label">{t.approval.explainWhyOutside}</span>
              <span>{guide.whyOutside}</span>
            </p>
          )}
          {guide.risk && (
            <p className="approval-guide-row">
              <span className="approval-guide-label">{t.approval.explainRisk}</span>
              <span>{guide.risk}</span>
            </p>
          )}
          {guide.suggestion && (
            <p className="approval-guide-row">
              <span className="approval-guide-label">{t.approval.explainSuggestion}</span>
              <span>{guide.suggestion}</span>
            </p>
          )}
        </div>
      )}
      {part.explain?.status === 'failed' && part.explain.error && (
        <p className="approval-reason approval-explain-error" role="status">
          {part.explain.error}
        </p>
      )}
      {part.outsideSandbox ? (
        <p className="muted small approval-once">{t.approval.outsideOnce}</p>
      ) : (
        part.review?.status === 'flagged' && part.ruleLabel && <p className="muted small approval-once">{t.approval.flaggedOnce}</p>
      )}
      {/* While the lead agent reviews, a reason to give when declining waits for its verdict. */}
      {!reviewing && (
        <input
          className="approval-note"
          value={note}
          placeholder={t.approval.notePlaceholder}
          onChange={(e) => setNote(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && note.trim()) void answer({ allow: false, note });
          }}
        />
      )}
      <div className="approval-actions">
        <button
          type="button"
          className={`${reviewing ? 'ghost' : 'primary'} small-button`}
          disabled={sending || !onAnswer}
          onClick={() => answer({ allow: true })}
        >
          {reviewing ? t.approval.allowNow : t.approval.allow}
        </button>
        {!reviewing && part.blockedFolder && blockedFolderName && (
          <button
            type="button"
            className="ghost small-button"
            disabled={sending || !onAnswer}
            title={part.blockedFolder}
            onClick={() => answer({ allow: false, grantFolder: true })}
          >
            {t.approval.grantFolder(blockedFolderName)}
          </button>
        )}
        {!reviewing && part.outsideSandbox && (
          <button
            type="button"
            className="ghost small-button"
            disabled={sending || !onAnswer}
            onClick={() => answer({ allow: false, note: t.approval.stayInSandboxNote })}
          >
            {t.approval.stayInSandbox}
          </button>
        )}
        {/* One the lead agent flagged or running outside the sandbox is allowed once only: a rule would let
            the next one like it through unreviewed. */}
        {part.ruleLabel && !part.outsideSandbox && part.review?.status !== 'flagged' && (
          <button
            type="button"
            className="ghost small-button"
            disabled={sending || !onAnswer}
            onClick={() => answer({ allow: true, always: true })}
          >
            {part.kind === 'edit' ? t.approval.alwaysEdits : part.ruleExact ? t.approval.alwaysExact : t.approval.always(part.ruleLabel)}
          </button>
        )}
        {canAskExplain && (
          <button
            type="button"
            className="ghost small-button approval-explain-btn"
            disabled={sending || explaining}
            aria-label={part.explain?.status === 'failed' ? t.approval.explainRetry : t.approval.explainButton}
            onClick={() => void triggerExplain()}
          >
            {explaining ? (
              <LogoSpinner size={14} />
            ) : part.explain?.status === 'failed' ? (
              t.approval.explainRetry
            ) : (
              t.approval.explainButton
            )}
          </button>
        )}
        <button
          type="button"
          className="ghost small-button approval-deny"
          disabled={sending || !onAnswer}
          onClick={() => answer({ allow: false, note: note.trim() || undefined })}
        >
          {reviewing ? t.approval.denyNow : t.approval.deny}
        </button>
      </div>
      {!reviewing && part.outsideSandbox && showApproveForMeTip && <p className="muted small approval-tip">{t.approval.approveForMeTip}</p>}
    </section>
  );
}

export function hasMeta(m?: MessageMeta): m is MessageMeta {
  return Boolean(m && (m.durationMs || m.costUsd || m.outputTokens));
}

/** How long a reply (or the lead agent) took, what it cost, and its tokens. */
export function MetaText({ m }: { m: MessageMeta }) {
  const t = useT();
  return (
    <span className="msg-meta">
      {formatDuration(m.durationMs)}
      {m.costUsd !== undefined && ` · $${m.costUsd.toFixed(3)}`}
      {m.inputTokens !== undefined && ` · ${t.message.tokensIn(formatTokens(m.inputTokens))}`}
      {m.outputTokens !== undefined && ` / ${t.message.tokensOut(formatTokens(m.outputTokens))}`}
    </span>
  );
}

// Every prop must keep its identity while other messages stream, so this item skips re-rendering.
interface Props {
  msg: ChatMessage;
  /** The conversation's id (for links to attached files). */
  convId: string;
  /** The conversation's working directory (whether Grok trusts it, for a team design to confirm). */
  cwd: string;
  /** The conversation's file permission (for showing stricter per-member caps on team design cards). */
  permission?: Permission;
  /** The team (the conversation's array, which only changes when the team does). */
  agents: AgentConfig[];
  /** Memoised list of the team's names. */
  mentionNames: string[];
  /** Label replies with their round (roundtable / parallel with more than one round). */
  showRound: boolean;
  applyState?: ApplyState;
  /**
   * A project's chat working in the project's folder: its team's result is shared with the project (checked
   * first) rather than applied (docs/architecture.md, "Project folders").
   */
  sharesTeam?: boolean;
  /** The team is replying: messages cannot be edited until it stops. */
  running: boolean;
  onPreview?: (messageId: string, agentName: string, path: string) => void;
  /** Fill the composer with text suggested by an interactive card or canvas (never auto-sends). */
  onPrefill?: (text: string) => void;
  /** Open a conversation artifact (interactive canvas, SVG, or Mermaid diagram) in the right-hand side panel. */
  onExpandArtifact?: (key: string) => void;
  /** Per-part version badge info (`v2 / 3`) for `html-widget` parts in this message, when grouped. */
  artifactVersions?: ReadonlyMap<string, { version: number; total: number }>;
  onDiff: (msg: ChatMessage, scope: 'turn' | 'agent') => void;
  /** Applies (or, `sharesTeam`, shares) a result; what became of it, to show on its card. */
  onApply: (agentId: string) => Promise<string | void>;
  /** Opens the Files panel on a file a reply made (its result card's Open). */
  onOpenFile?: (place: FilePlace) => void;
  /** The conversation's worktrees, as one string (`worktreesKey()`): where a result card looks for its file. */
  worktreesKey?: string;
  /** Replace a user message and run the team again from it; resolves true once sent. Omitted when the conversation is read-only. */
  onResend?: (messageId: string, text: string) => Promise<boolean>;
  /** Accept the team the lead agent designed for a question (auto team), so it answers. */
  onConfirmPlan: (messageId: string, applyRecommendations?: string[]) => Promise<void>;
  /** Apply recommended tools from an already-confirmed (or auto-confirmed) plan card. */
  onApplyPlanRec?: (messageId: string, itemIds: string[]) => Promise<void>;
  /** Dismiss a recommended tool on a plan card (optionally disabling it globally). */
  onDismissPlanRec?: (messageId: string, itemId: string, disable?: boolean) => Promise<void>;
  /** Decline it: the current team answers instead. */
  onDeclinePlan: (messageId: string) => Promise<void>;
  /** The conversation's latest team design: one used at once still says how Grok trusts the folder. */
  latestPlan?: boolean;
  /**
   * A team design's members who answered its question since (`@A、@B`), and whether one still answers:
   * a design used at once folds into one line then, the answer getting the room.
   */
  answeredBy?: string;
  answering?: boolean;
  /** What the user can do now, only on a fallback card for the current question. */
  fallbackStatus?: string;
  /** The message of the conversation's schedule: a team design should have the members it @mentions. */
  scheduleText?: string;
  /** Save the team the lead agent designed (auto team) as a template. */
  onSavePlan: (messageId: string, name: string) => Promise<void>;
  /** Whether the conversation has lead review on (given to team design cards and review cards only). */
  leadReview?: boolean;
  /** A stopped or failed review card: the next review reads the replies it left (`nextReviewStart()`). */
  readNext?: boolean;
  /** Turn lead review on or off (the latest team design card's box); resolves whether the server took it. */
  onLeadReview?: (on: boolean) => Promise<boolean>;
  onAdjustTeam: () => void;
  /** Answer an agent's approval request. */
  onApproval: ((approvalId: string, answer: ApprovalAnswer) => Promise<void>) | undefined;
  onExplainApproval?: (approvalId: string) => Promise<void>;
  showApproveForMeTip?: boolean;
  /** Let the agent answer again (drops this reply and what follows). Omitted when the conversation is read-only. */
  onRetry?: (messageId: string) => Promise<void>;
  /** Have the replies reviewed again (a failed or skipped review's card that ends the chat, the team not working). */
  onReviewAgain?: (messageId: string) => void;
  /** Process waiting project messages directly from an active `task-wakes`, `task-permission`, or `task-reply-cycle` hand-back note. */
  onReadTaskMessages?: () => Promise<void>;
  /** Approve the task's finished work from its active `task-review` hand-back note: the project goes on. */
  onApproveTask?: () => Promise<void>;
  /** Share the task's unshared worktree changes directly from an active `task-unshared` hand-back note. */
  onShareTask?: () => Promise<void>;
  /** This reply's question waits for the user's answer (the team stopped for it). */
  waitingAnswer?: boolean;
  /** True when the waiting question came from the lead member during Auto Team design (`choice: "clarify"`). */
  clarifyDesign?: boolean;
  /** The other agents that wait for the user's answer too, as `@name`s (its steps card says an answer there is this reply's alone). */
  othersWaiting?: string;
  /** This reply's steps still wait for the user, while the team replies to another card's answer. */
  answerLater?: boolean;
  /** Let the team go on without answering. */
  onSkipQuestion?: () => void;
  onDelegateAsk?: () => void;
  connected?: boolean;
  /** Copy or share the conversation up to and including this reply. */
  onShare?: (messageId: string) => void;
  /** What the lead agent's reviews point out in this reply (lead review): marked in it. */
  marks?: ReplyMarks;
  /**
   * Focus reading is on (Settings → Members → Lead member): a finished reply folds to its answer's opening,
   * its cards always shown (`replyFolds` in src/web/focus.ts). A shared page never has it.
   */
  focus?: boolean;
  /** Put a next step the lead agent suggests in the message box (lead review). */
  onUseStep?: (text: string) => void;
  /** Open a private side follow-up panel for this reply (whole reply, selected text, or existing history). */
  onSideFollowUp?: (target: SideFollowUpTarget) => void;
  /** Whether new side follow-up questions (including text-selection follow-ups) can be started on this reply. */
  canSideFollowUp?: boolean;
  /** Existing private side follow-up threads anchored to this reply. */
  sideFollowUps?: readonly SideFollowUpThread[];
  /** Currently open side follow-up target (highlights the active button or passage). */
  activeSideFollowUp?: SideFollowUpTarget | null;
  onBranch?: (messageId: string) => void;
  /** A team checks card: whether it is the conversation's latest result (only it offers anything). */
  latestChecks?: boolean;
  /** Team checks: check the latest result again, go on without it, or ask a member to fix it. */
  onRecheckChecks?: (messageId: string, confirm?: boolean) => Promise<unknown>;
  onSkipChecks?: (messageId: string) => Promise<unknown>;
  onFixChecks?: (messageId: string, agentId: string) => Promise<unknown>;
  /** Apply a member's parallel-mode result the team checks held back. */
  onApplyAnyway?: (agentId: string, how: 'force' | 'confirm') => Promise<unknown>;
  /** Opens a schedule the reply proposed in the schedule's form, to change it before saving it. */
  onEditProposal?: (messageId: string, proposal: ScheduleProposal) => void;
  /** The conversation has a schedule already (a proposed one replaces it). */
  hasSchedule?: boolean;
  /**
   * The fixed commands the chat's cards saved, as a key that changes when one is saved or replaced
   * (`savedCommandsKey()`): a proposed schedule naming one reads the folder's commands again then.
   */
  commandsKey?: string;
}

/** Names the conversation's scheduled message @mentions that a team design does not have. */
function MissedMentions({ text, names }: { text: string; names: string[] }) {
  const t = useT();
  const warning = mentionWarning(text, names, t, 'card');
  return warning ? <p className="small warn-text plan-note">{warning}</p> : null;
}

/** The lead agent's team design for a question in an auto-team conversation. */
function PlanCard({
  msg,
  cwd,
  permission,
  agents,
  latestPlan,
  fallbackStatus,
  scheduleText,
  onConfirmPlan,
  onApplyPlanRec,
  onDismissPlanRec,
  onDeclinePlan,
  onSavePlan,
  onAdjustTeam,
  running,
  leadReview,
  onLeadReview,
  answeredBy,
  answering,
}: Pick<
  Props,
  | 'msg'
  | 'cwd'
  | 'permission'
  | 'agents'
  | 'latestPlan'
  | 'answeredBy'
  | 'answering'
  | 'fallbackStatus'
  | 'scheduleText'
  | 'onConfirmPlan'
  | 'onApplyPlanRec'
  | 'onDismissPlanRec'
  | 'onDeclinePlan'
  | 'onSavePlan'
  | 'onAdjustTeam'
  | 'running'
  | 'leadReview'
  | 'onLeadReview'
>) {
  const { t, lang } = useI18n();
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [recBusy, setRecBusy] = useState<string | null>(null);
  /** A folded design opened by the user (its details: the members, saving it as a template, lead review). */
  const [open, setOpen] = useState(false);
  const plan = msg.plan!;
  const [selectedRecs, setSelectedRecs] = useState<string[]>(() =>
    (plan.recommendedTools ?? []).filter((r) => r.auth === 'none' && !r.appliedAt && !r.skipped).map((r) => r.id),
  );
  const seenRecIdsRef = useRef<Set<string>>(new Set((plan.recommendedTools ?? []).map((r) => r.id)));
  const [previewTarget, setPreviewTarget] = useState<SkillPreviewTarget | null>(null);
  useEffect(() => {
    const recs = plan.recommendedTools ?? [];
    const valid = new Set(recs.filter((r) => !r.appliedAt && !r.skipped).map((r) => r.id));
    const newlyAddedDefaults = recs
      .filter((r) => !seenRecIdsRef.current.has(r.id) && r.auth === 'none' && !r.appliedAt && !r.skipped)
      .map((r) => r.id);
    for (const r of recs) seenRecIdsRef.current.add(r.id);
    setSelectedRecs((prev) => {
      const kept = prev.filter((id) => valid.has(id));
      return newlyAddedDefaults.length ? [...kept, ...newlyAddedDefaults.filter((id) => !kept.includes(id))] : kept;
    });
  }, [plan.recommendedTools]);
  const lead = leadLabel(plan.lead);
  const wording = planWording(plan, t, lead);
  const changeLead = plan.leadUnavailable && <a href={settingsHref('lead')}>{t.plan.leadUnavailableHint}</a>;
  const leadWarning = plan.leadUnavailable && (
    <div className="plan-lead-warning" role="status">
      <strong>{t.plan.leadUnavailable(lead)}</strong>
      {changeLead}
    </div>
  );

  if (plan.status === 'failed')
    return (
      <PlanCardLayout
        msg={msg}
        className="failed"
        head={
          <>
            {leadWarning}
            <div className="msg-error" role="status">
              ⚠ {plan.reason}
            </div>
          </>
        }
      />
    );

  if (plan.status === 'planning') {
    const live = msg.status === 'streaming';
    const status = plan.leadUnavailable ? t.plan.preparingFallback : wording.planning;
    return (
      <PlanCardLayout
        msg={msg}
        className="planning"
        head={
          <div className="plan-status" role="status">
            {/* While the lead agent designs the team: the home page's mark, turning until the design is in. */}
            {live ? (
              <AnimatedLogo className="plan-logo" turning />
            ) : (
              <span className="tool-icon plan-logo-stopped" aria-hidden>
                ✦
              </span>
            )}
            <span>{live ? status : wording.aborted}</span>
          </div>
        }
      >
        {leadWarning}
      </PlanCardLayout>
    );
  }

  const s = plan.settings!;
  const detail = s.mode === 'relay' ? t.chat.hops(s.maxHops) : t.chat.rounds(s.rounds);
  const save = async () => {
    const name = prompt(t.newChat.templateNamePrompt, plan.name ?? '');
    if (!name?.trim()) return;
    setSaving(true);
    try {
      await onSavePlan(msg.id, name.trim());
    } finally {
      setSaving(false);
    }
  };

  const awaiting = Boolean(plan.awaitingConfirmation);
  // Declining keeps the current team: offered when there is one and the design is another team.
  const keepsTeam = plan.source === 'kept' || (plan.source === 'fallback' && !plan.presetId);
  const declinable = awaiting && agents.length > 0 && !keepsTeam;
  // While agents are at work (the team answering, the lead agent reviewing), the team cannot be saved.
  const adjust = (
    <button
      type="button"
      className="ghost small-button"
      onClick={onAdjustTeam}
      disabled={running}
      title={running ? t.plan.adjustBusy : undefined}
    >
      {t.plan.adjust}
    </button>
  );
  const answer = async (fn: (id: string) => Promise<void>) => {
    setConfirming(true);
    try {
      await fn(msg.id);
    } finally {
      setConfirming(false);
    }
  };

  const toggleRec = (id: string) => {
    setSelectedRecs((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const activeRecs = plan.declinedAt ? [] : (plan.recommendedTools ?? []).filter((r) => !r.skipped || r.appliedAt);
  const canApplyPostConfirm = Boolean(plan.confirmedAt) && !awaiting && !plan.declinedAt;
  const recCopyMap = t.tools.recommendations.items as Record<string, { name: string; description: string } | undefined>;
  const recommendationsBlock = activeRecs.length > 0 && (
    <div className="plan-recommendations">
      <div className="plan-recommendations-head">
        <strong>{t.plan.recommendedTitle}</strong>
        <span className="muted small">
          {awaiting
            ? t.plan.recommendedHint
            : activeRecs.every((r) => Boolean(r.appliedAt))
              ? t.plan.recommendedHintApplied
              : t.plan.recommendedHintAfter}
        </span>
      </div>
      <ul className="plan-recommendations-list">
        {activeRecs.map((rec) => {
          const itemCopy = recCopyMap[rec.id];
          const label = itemCopy?.name ?? rec.slug;
          const checked = selectedRecs.includes(rec.id);
          const membersText = rec.members.map((m) => `@${m}`).join(t.common.listSeparator);
          const authNote =
            rec.auth === 'oauth' ? t.plan.recommendedNeedsSignIn : rec.auth === 'connection' ? t.plan.recommendedNeedsConnection : '';
          const attachedOnPlan = (plan.attachedTools ?? []).some(
            (a) => a.kind === rec.kind && (a.name === `${rec.kind}:${rec.slug}` || a.name === rec.slug),
          );
          const showAuthNote = Boolean(authNote) && (!rec.appliedAt || (rec.auth === 'oauth' && !attachedOnPlan));
          return (
            <li key={rec.id} className={`plan-rec-row${rec.appliedAt ? ' applied' : ''}`}>
              <div className="plan-rec-main">
                {awaiting && !rec.appliedAt ? (
                  <label className="plan-rec-check">
                    <input type="checkbox" checked={checked} onChange={() => toggleRec(rec.id)} disabled={confirming || running} />
                    <span className="plan-rec-name">{label}</span>
                  </label>
                ) : (
                  <span className="plan-rec-name">{label}</span>
                )}
                <span className="badge rec-kind">{t.tools.recommendations.kind[rec.kind]}</span>
                <span className="muted small">{t.plan.recommendedFor(membersText)}</span>
                {rec.appliedAt && <span className="badge plan-rec-applied">✓ {t.plan.recommendedApplied}</span>}
              </div>
              <p className="plan-rec-reason small muted">
                {rec.reason}
                {showAuthNote ? ` · ${authNote}` : ''}
              </p>
              {(!rec.appliedAt || rec.kind === 'skill') && (
                <div className="plan-rec-actions">
                  {rec.kind === 'skill' && (
                    <button
                      type="button"
                      className="ghost small-button"
                      onClick={() => setPreviewTarget({ kind: 'recommended', itemId: rec.id, title: label })}
                    >
                      {t.tools.recommendations.actions.preview}
                    </button>
                  )}
                  {!rec.appliedAt && canApplyPostConfirm && onApplyPlanRec && (
                    <button
                      type="button"
                      className="primary small-button"
                      disabled={recBusy !== null}
                      onClick={async () => {
                        setRecBusy(rec.id);
                        try {
                          await onApplyPlanRec(msg.id, [rec.id]);
                        } finally {
                          setRecBusy(null);
                        }
                      }}
                    >
                      {recBusy === rec.id ? t.plan.recommendedApplying : t.plan.recommendedApplyNow}
                    </button>
                  )}
                  {!rec.appliedAt && canApplyPostConfirm && onDismissPlanRec && (
                    <button
                      type="button"
                      className="ghost small-button"
                      disabled={recBusy !== null}
                      onClick={async () => {
                        setRecBusy(rec.id);
                        try {
                          await onDismissPlanRec(msg.id, rec.id, false);
                        } finally {
                          setRecBusy(null);
                        }
                      }}
                    >
                      {t.plan.recommendedDismiss}
                    </button>
                  )}
                  {!rec.appliedAt && (awaiting || canApplyPostConfirm) && onDismissPlanRec && (
                    <button
                      type="button"
                      className="link-button small-button"
                      disabled={recBusy !== null || confirming}
                      onClick={async () => {
                        setRecBusy(rec.id);
                        try {
                          await onDismissPlanRec(msg.id, rec.id, true);
                        } finally {
                          setRecBusy(null);
                        }
                      }}
                    >
                      {t.plan.recommendedNeverSuggest}
                    </button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );

  const confirmation = awaiting && (
    <div className="plan-confirm">
      <span className="small">{plan.checkOnConfirm ? t.plan.checkOnConfirm : wording.confirmHint}</span>
      <button
        type="button"
        className="primary small-button"
        onClick={() => answer((id) => onConfirmPlan(id, selectedRecs.length ? selectedRecs : undefined))}
        disabled={confirming || running}
      >
        {confirming || msg.status === 'streaming' ? t.plan.confirming : t.plan.confirm}
      </button>
      {adjust}
      {declinable && (
        <button type="button" className="ghost small-button" onClick={() => answer(onDeclinePlan)} disabled={confirming || running}>
          {t.plan.decline}
        </button>
      )}
    </div>
  );
  const fallback = plan.source === 'fallback' ? fallbackExplanation(plan, t, lang) : undefined;
  // One line, the answer gets the room: a team used at once, once it answers; a team the user confirmed, as
  // soon as they did. A design waiting for the user, or a fallback explaining itself, stays open.
  const foldable =
    !awaiting &&
    !fallback &&
    !plan.leadUnavailable &&
    !plan.declinedAt &&
    (plan.autoConfirmed ? Boolean(answeredBy) : Boolean(plan.confirmedAt));
  // One line (design 3): only the names give way, cut with an ellipsis, never the words around them
  // ("answered", before them in English and after them in Chinese) nor View team.
  const foldedSummary = (() => {
    if (!foldable) return null;
    const names = answeredBy ?? (plan.agents ?? []).map((a) => `@${a.name}`).join(t.common.listSeparator);
    const sentence = answeredBy ? (answering ? t.plan.answering : t.plan.answered) : t.plan.confirmedTeam;
    const [before, after] = aroundNames(sentence);
    return (
      <>
        <Logo size={16} />
        <span className="plan-folded-text">
          {before && <span>{before}</span>}
          <span className="plan-folded-names" title={names}>
            {names}
          </span>
          {after && <span>{after}</span>}
        </span>
        <span className="plan-fold-sep" aria-hidden>
          ·
        </span>
        <button type="button" className="route-choice plan-unfold" aria-expanded={false} onClick={() => setOpen(true)}>
          {t.plan.viewTeam}
        </button>
      </>
    );
  })();
  // The whole design; `copy`: kept hidden under its folded line, for a shared page (sharePage opens it there).
  const card = (copy: boolean) => (
    <PlanCardLayout
      msg={msg}
      copy={copy}
      className={`${plan.source ?? ''} ${awaiting ? 'awaiting' : ''}`}
      head={
        <header className="plan-head">
          <span className="plan-head-title">
            <Logo size={18} />
            <strong>{fallback ? planHeadline(plan, t) : t.plan.title}</strong>
          </span>
          {!fallback && !plan.leadUnavailable && <span className="muted small plan-head-by">{t.plan.by(lead)}</span>}
          {foldable && (
            <button type="button" className="route-choice plan-fold" aria-expanded onClick={() => setOpen(false)}>
              {t.plan.hideTeam}
            </button>
          )}
        </header>
      }
    >
      {fallback ? (
        <>
          {fallback.explanation && <p className="plan-reason">{fallback.explanation}</p>}
          {plan.fallback && plan.reason && <p className="plan-reason">{plan.reason}</p>}
          {changeLead && <p className="small">{changeLead}</p>}
          {confirmation}
          {fallbackStatus && (
            <p className="plan-next plan-reason" role="status">
              {fallbackStatus}
            </p>
          )}
          {fallback.diagnostic && (
            <details className="plan-diagnostic">
              <summary>{t.plan.technicalDetails}</summary>
              <pre>{fallback.diagnostic}</pre>
            </details>
          )}
          <span className="muted small">{t.plan.howTheyWork(t.modes[s.mode].label, detail)}</span>
        </>
      ) : (
        <>
          {leadWarning}
          <p className="plan-headline">
            <strong>{planHeadline(plan, t)}</strong>
            <span className="muted small">{t.plan.howTheyWork(t.modes[s.mode].label, detail)}</span>
          </p>
          {plan.reason && <p className="plan-reason">{plan.reason}</p>}
        </>
      )}
      <ul className="plan-members">
        {plan.agents?.map((a) => {
          const keepsManualCaps = plan.source === 'kept' || (plan.source === 'fallback' && !plan.presetId);
          const cap = permission
            ? keepsManualCaps
              ? normalizePlannedMemberPermission(permission, a.permission)
              : normalizeAutoTeamMemberPermission(permission, a.permission)
            : a.permission;
          return (
            <li key={a.id} style={{ ['--accent' as string]: providerColor(a.provider) }}>
              <div className="plan-member-head">
                <MemberIdentity
                  target={{
                    provider: a.provider,
                    name: a.name,
                    role: a.role,
                    modelSummary: modelSummary(a, t) || undefined,
                    permissionLabel: cap ? t.permissions[cap].label : undefined,
                  }}
                  size="sm"
                  className="plan-member-identity"
                />
                <span className="provider-tag">{providerLabel(a.provider)}</span>
                {cap && (
                  <span className="round-tag plan-perm" title={t.permissions[cap].hint}>
                    {t.permissions[cap].label}
                  </span>
                )}
                {/* The skills the user picked for the question that the lead member gave this member. */}
                {plan.skills
                  ?.filter((k) => k.member === a.name)
                  .map((k) => (
                    <span key={k.name} className="queued-tag plan-skill">
                      /{k.name}
                    </span>
                  ))}
                {/* On-demand library tools the lead member attached to this member for this task. */}
                {plan.attachedTools
                  ?.filter((tool) => tool.members.includes(a.name))
                  .map((tool) => (
                    <span key={tool.name} className="queued-tag plan-attached-tool" title={t.plan.attachedTools}>
                      {tool.name}
                    </span>
                  ))}
              </div>
              {a.role.trim() && <RoleText text={a.role.trim()} className="plan-member-role" />}
            </li>
          );
        })}
      </ul>
      {/* Lead review: the latest design has its box, for the conversation from now on. */}
      {latestPlan && onLeadReview && <LeadReviewBox on={Boolean(leadReview)} onChange={onLeadReview} />}
      {/* A team that misses someone the schedule's message @mentions (any design, in a chat with a schedule). */}
      {scheduleText && planChecksMentions(plan, Boolean(latestPlan)) && (
        <MissedMentions text={scheduleText} names={(plan.agents ?? []).map((a) => a.name)} />
      )}
      {/* Before the user lets a team with a Grok member answer: Grok may not load this project's own setup. */}
      {(awaiting || (plan.autoConfirmed && latestPlan)) && asksGrokTrust(plan.agents ?? [], cwd) && <GrokTrustNote cwd={cwd} />}
      {recommendationsBlock}
      {!fallback && confirmation}
      <div className="plan-actions">
        {plan.confirmedAt && <span className="small plan-saved">✓ {plan.autoConfirmed ? t.plan.autoConfirmed : t.plan.confirmed}</span>}
        {plan.declinedAt && <span className="small plan-saved">{t.plan.declined}</span>}
        {plan.adjustedAt && <span className="small plan-saved">✎ {t.plan.adjusted}</span>}
        {planSavable(plan) &&
          (plan.savedPresetId ? (
            <span className="small plan-saved">✓ {t.plan.saved(plan.name ?? '')}</span>
          ) : (
            <>
              <span className="small plan-ask-save">{t.plan.askSave}</span>
              <button type="button" className={`${awaiting ? 'ghost' : 'primary'} small-button`} onClick={save} disabled={saving}>
                {saving ? t.plan.saving : t.plan.save}
              </button>
            </>
          ))}
        {/* Only the latest design is the team now: an earlier card has nothing left to adjust. */}
        {!awaiting && latestPlan && adjust}
        {hasMeta(msg.meta) && <MetaText m={msg.meta} />}
      </div>
      {/* The folded one-line summary, kept hidden when expanded on screen so a shared page can still fold it. */}
      {foldable && !copy && (
        <div className="plan-folded-summary" hidden>
          {foldedSummary}
        </div>
      )}
      {!copy && previewTarget && <SkillPreviewDialog target={previewTarget} onClose={() => setPreviewTarget(null)} />}
    </PlanCardLayout>
  );
  if (foldable && !open) {
    return (
      <section className="plan-card plan-folded" aria-label={t.plan.title} id={planElementId(msg.id)}>
        {foldedSummary}
        {/* The whole design, kept in its line (a share copies each message on its own) for a shared page,
            where the line opens it (sharePage). */}
        <div className="plan-folded-full" hidden>
          {card(true)}
        </div>
      </section>
    );
  }
  return card(false);
}

/**
 * The card's head (its status while designing, its title once designed), the design's progress right
 * under it, then the rest. The progress keeps its place, so the disclosure stays mounted (and open or
 * shut) when the design changes from planning to its result.
 */
function PlanCardLayout({
  msg,
  className,
  copy,
  head,
  children,
}: {
  msg: ChatMessage;
  className: string;
  copy?: boolean;
  head: ReactNode;
  children?: ReactNode;
}) {
  const t = useT();
  return (
    <section
      className={`${copy ? 'plan-card-copy' : 'plan-card'} ${className}`}
      aria-label={copy ? undefined : t.plan.title}
      // Focus reading's digest links a design that waits for the user's confirmation (never the copy a folded design keeps).
      id={copy ? undefined : planElementId(msg.id)}
    >
      {head}
      <PlanActivity msg={msg} />
      {children}
    </section>
  );
}

function PlanActivity({ msg }: { msg: ChatMessage }) {
  const t = useT();
  const groups = segments(msg.parts, msg.status === 'streaming');
  const items = groups.flatMap((segment) => (segment.kind === 'activity' ? segment.items : []));
  const todo = groups.find((segment) => segment.kind === 'todo');
  return items.length ? (
    <ActivityGroup items={items} label={t.plan.activity} live={msg.status === 'streaming'} last>
      {todo && <TodoList entries={todo.entries} />}
    </ActivityGroup>
  ) : null;
}

/** The lead agent's review of the team's replies (lead review): what to look at closely, and what to do next. */
function ReviewCard({
  msg,
  convId,
  onUseStep,
  leadReview,
  readNext,
  onReviewAgain,
}: Pick<Props, 'msg' | 'convId' | 'onUseStep' | 'leadReview' | 'readNext' | 'onReviewAgain'>) {
  const { t, lang } = useI18n();
  const ttsSnap = useTtsSnapshot();
  const review = msg.review!;
  const lead = leadLabel(review.lead);
  const speaking = ttsSnap.current?.sourceId === msg.id && ttsSnap.state !== 'idle';
  // A stopped or failed review that the next one reads back over says so (and that it waits for lead
  // review to be on again, when it is off); one it will not reach says nothing of a next review.
  const later = readNext && (
    <>
      {' '}
      <span className="review-later">{leadReview === false ? t.review.later.off : t.review.later.on}</span>
    </>
  );

  if (review.status === 'reviewing') {
    const live = msg.status === 'streaming';
    return (
      <div className="plan-card planning review-card" role="status" id={reviewElementId(msg.id)}>
        {/* While the lead agent reviews: the team design card's mark, turning until the review is in. */}
        {live ? (
          <AnimatedLogo className="plan-logo" turning />
        ) : (
          <span className="tool-icon plan-logo-stopped" aria-hidden>
            ✦
          </span>
        )}
        <span>
          {live ? t.review.reviewing(lead) : t.review.aborted}
          {!live && later}
        </span>
      </div>
    );
  }

  if (review.status === 'failed' || review.status === 'skipped') {
    // A review that failed (its retries used up) or that the decision model skipped: why, and, on the card that
    // ends the chat while the team is not working, a way to have the replies reviewed all the same.
    const failed = review.status === 'failed';
    return (
      <div className={`plan-card planning review-card ${review.status}${onReviewAgain ? ' with-action' : ''}`} id={reviewElementId(msg.id)}>
        <span className="tool-icon plan-logo-stopped" aria-hidden>
          ✦
        </span>
        <div className="review-card-note">
          <span>
            {failed ? (review.error ? t.review.failed(review.error) : t.review.failedNoReason) : t.review.skipped}
            {failed && later}
          </span>
          {onReviewAgain && (
            <button type="button" className="ghost small-button review-again" onClick={() => onReviewAgain(msg.id)}>
              {failed ? t.review.reviewAgain : t.review.reviewAnyway}
            </button>
          )}
        </div>
        {hasMeta(msg.meta) && <MetaText m={msg.meta} />}
      </div>
    );
  }

  const highlights = review.highlights ?? [];
  const steps = review.nextSteps ?? [];
  return (
    <section className="plan-card review-card" aria-label={t.review.title} id={reviewElementId(msg.id)}>
      <header className="plan-head">
        <Logo size={18} />
        <strong>{t.review.title}</strong>
        <span className="muted small">{t.review.by(lead)}</span>
      </header>
      {review.summary && <p className="plan-reason review-summary">{review.summary}</p>}
      <div className="review-section">
        <h4>{t.review.attention}</h4>
        {highlights.length ? (
          <ul className="review-highlights">
            {highlights.map((h, i) => (
              <ReviewPoint key={i} h={h} />
            ))}
          </ul>
        ) : (
          <p className="muted small review-none">{t.review.nothingToFlag}</p>
        )}
      </div>
      {steps.length > 0 && (
        <div className="review-section">
          <h4>{t.review.nextSteps}</h4>
          <ol className="review-steps">
            {steps.map((s, i) => (
              <li key={i} className={`review-step ${s.by}`}>
                <span className="review-by">{s.by === 'team' ? t.review.byTeam : t.review.byUser}</span>
                <span className="review-step-text">{s.text}</span>
                {s.by === 'team' && onUseStep && (
                  <button
                    type="button"
                    className="ghost small-button review-use"
                    title={t.review.useStepTitle}
                    onClick={() => onUseStep(s.message ?? s.text)}
                  >
                    {t.review.useStep}
                  </button>
                )}
              </li>
            ))}
          </ol>
        </div>
      )}
      {/* How many replies it read beside its time and cost: the header keeps to its title on a phone. */}
      {(review.replyIds || review.summary || hasMeta(msg.meta)) && (
        <div className="plan-actions">
          {review.summary && (
            <button
              type="button"
              className={`msg-action icon-action${speaking ? ' tts-active' : ''}`}
              title={speaking ? t.tts.stopListeningTitle : t.tts.listenTitle}
              aria-label={speaking ? t.tts.stopListening : t.tts.listen}
              aria-pressed={speaking}
              onClick={() =>
                ttsPlayer.playText({
                  sourceId: msg.id,
                  text: review.summary ?? '',
                  speakerKey: '__lead__',
                  speakerName: t.tts.strip.leadSpeaker,
                  provider: review.lead.provider,
                  lang,
                  conversationId: convId,
                  messageId: msg.id,
                })
              }
            >
              {speaking ? <StopSquareIcon size={15} /> : <SpeakerIcon size={16} />}
            </button>
          )}
          {review.replyIds && <span className="muted small">{t.review.read(review.replyIds.length)}</span>}
          {hasMeta(msg.meta) && <MetaText m={msg.meta} />}
        </div>
      )}
    </section>
  );
}

/** One thing the lead agent points out: its kind, the reply and words it is about, and why it matters. */
function ReviewPoint({ h }: { h: ReviewHighlight }) {
  const t = useT();
  return (
    <li className={`review-point ${h.kind}`}>
      <div className="review-point-head">
        <span className={`review-kind ${h.kind}`}>{t.review.kinds[h.kind]}</span>
        {h.messageId && h.agentName ? (
          <button
            type="button"
            className="review-reply-link"
            title={h.quote ? t.review.goToQuote(h.agentName) : t.review.goToReply(h.agentName)}
            onClick={() => revealQuote(h.messageId!, h.quote)}
          >
            @{h.agentName}
          </button>
        ) : h.agentName ? (
          <span className="muted small">@{h.agentName}</span>
        ) : (
          !h.messageId && <span className="muted small">{t.review.whole}</span>
        )}
      </div>
      {h.quote && <blockquote className={`review-quote ${h.kind}`}>{h.quote}</blockquote>}
      <p className="review-note">{h.note}</p>
    </li>
  );
}

/**
 * Lead review's box on the latest team design card: on or off for the conversation (the question being
 * answered and the ones after it), and what that means. Only the user switches it.
 */
function LeadReviewBox({ on, onChange }: { on: boolean; onChange: (on: boolean) => Promise<boolean> }) {
  const t = useT();
  const hint = useId();
  // What the user just chose, shown until the conversation says so too (or the server refused it).
  const [chosen, setChosen] = useState<boolean | null>(null);
  useEffect(() => {
    if (chosen !== null && chosen === on) setChosen(null);
  }, [chosen, on]);
  const checked = chosen ?? on;
  // The box is the app's own control: a shared page leaves it out.
  return (
    <div className="plan-review">
      <label className="check-row">
        <input
          type="checkbox"
          aria-describedby={hint}
          checked={checked}
          onChange={async (e) => {
            const next = e.target.checked;
            setChosen(next);
            if (!(await onChange(next))) setChosen(null);
          }}
        />
        <span>{t.team.leadReview}</span>
      </label>
      <span className="small muted" id={hint}>
        {checked ? t.team.leadReviewHint.on : t.team.leadReviewHint.off}
      </span>
    </div>
  );
}

/** One of the user's messages, editable in place. */
/** Files attached to a user message: image thumbnails, and chips for other files and for folders. */
function Attachments({ msg, convId, excludeIds }: { msg: ChatMessage; convId: string; excludeIds?: ReadonlySet<string> }) {
  const t = useT();
  const files = msg.parts.flatMap((p) => (p.type === 'attachment' && !excludeIds?.has(p.id) ? [p] : []));
  if (!files.length) return null;
  const images = files.filter((f) => isInlineImage(f.mimeType));
  const others = files.filter((f) => !isInlineImage(f.mimeType));
  return (
    <div className="msg-attachments">
      {images.length > 0 && (
        <div className="msg-images">
          {images.map((f) => (
            <a key={f.id} href={api.attachmentUrl(convId, f.id)} target="_blank" rel="noreferrer" title={t.message.openImage(f.name)}>
              <img src={api.attachmentUrl(convId, f.id)} alt={f.name} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      {others.map((f) =>
        isFolderAttachment(f) ? (
          // A folder downloads as a ZIP file of it.
          <a
            key={f.id}
            className="file-chip"
            href={api.attachmentUrl(convId, f.id)}
            download={`${f.name}.zip`}
            title={t.message.downloadFolder(f.name)}
          >
            <FolderIcon size={14} />
            <span className="ellipsis">{f.name}</span>
            <span className="muted">{t.composer.folderSize(f.files ?? 0, formatBytes(f.size))}</span>
          </a>
        ) : (
          <a key={f.id} className="file-chip" href={api.attachmentUrl(convId, f.id)} download={f.name} title={t.message.download(f.name)}>
            <PaperclipIcon size={14} />
            <span className="ellipsis">{f.name}</span>
            <span className="muted">{formatBytes(f.size)}</span>
          </a>
        ),
      )}
    </div>
  );
}

/** Height a long user message is folded to (CSS `.bubble.folded`), and how much longer it must be to fold. */
const FOLDED_HEIGHT = 240;
const FOLD_MARGIN = 80;

/** A user message's text; long ones are folded to a few lines with "Show more". */
function UserBubble({
  text,
  mentions,
  annotation,
  annotationScreenshot,
  convId,
}: {
  text: string;
  mentions: string[];
  annotation?: ParsedAnnotationMessage;
  annotationScreenshot?: { id: string; name: string };
  convId: string;
}) {
  const t = useT();
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el || annotation) {
      setLong(false);
      return;
    }
    const measure = () => setLong(el.scrollHeight > FOLDED_HEIGHT + FOLD_MARGIN);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, annotation]);

  const toggle = () => {
    setOpen((o) => !o);
    // Folding a long message back: keep it in view instead of leaving the reader far below it.
    if (open) requestAnimationFrame(() => scrollInContainer(body.current?.closest('.msg-user'), { block: 'nearest' }));
  };

  return (
    <div className={`bubble ${long && !open ? 'folded' : ''}`}>
      <div className="bubble-body" ref={body}>
        {annotation ? (
          <div className="msg-annotation">
            {annotation.question && (
              <div className="msg-annotation-question">
                <Markdown text={annotation.question} mentions={mentions} breaks />
              </div>
            )}
            <div className="msg-annotation-card">
              <div className="msg-annotation-meta">
                <span className="msg-annotation-badge">{t.generativeUi.selectRegion}</span>
                {annotation.target ? (
                  <code className="msg-annotation-target ellipsis" title={annotation.target}>
                    {annotation.target}
                  </code>
                ) : (
                  annotation.area && (
                    <span className="muted small ellipsis" title={annotation.area}>
                      {annotation.area}
                    </span>
                  )
                )}
              </div>
              {annotationScreenshot && (
                <a
                  className="msg-annotation-shot"
                  href={api.attachmentUrl(convId, annotationScreenshot.id)}
                  target="_blank"
                  rel="noreferrer"
                  title={t.message.openImage(annotationScreenshot.name)}
                >
                  <img
                    src={api.attachmentUrl(convId, annotationScreenshot.id)}
                    alt={t.generativeUi.annotationScreenshotAlt}
                    loading="lazy"
                  />
                </a>
              )}
              <details className="msg-annotation-details">
                <summary>{t.generativeUi.annotationDetails}</summary>
                <pre>{annotation.details}</pre>
              </details>
            </div>
          </div>
        ) : (
          /* Line breaks as typed: Enter (Shift+Enter with a keyboard) starts a new line. */
          <Markdown text={text} mentions={mentions} breaks />
        )}
      </div>
      {long && (
        <button type="button" className="show-more" onClick={toggle} aria-expanded={open}>
          {open ? t.message.showLess : t.message.showMore}
        </button>
      )}
    </div>
  );
}

function UserMessage({
  msg,
  convId,
  mentionNames,
  agents,
  canEdit,
  onResend,
}: {
  msg: ChatMessage;
  convId: string;
  mentionNames: string[];
  agents: AgentConfig[];
  canEdit: boolean;
  onResend: Props['onResend'];
}) {
  const t = useT();
  const followUp = msg.parts.find((p) => p.type === 'text')?.followUp;
  const followUpName = followUp?.name;
  const skill = msg.parts.find((p) => p.type === 'text')?.skill;
  // Several skills: each with the member that used it (once the team is known), or none on its CLI.
  const skills = msg.parts.find((p) => p.type === 'text')?.skills;
  const text = messageText(msg);
  const annotation = useMemo(() => parseAnnotationMessage(text), [text]);
  const attachmentParts = useMemo(() => msg.parts.flatMap((p) => (p.type === 'attachment' ? [p] : [])), [msg.parts]);
  const { screenshot: annotationScreenshot } = useMemo(
    () => splitAnnotationAttachments(attachmentParts, Boolean(annotation)),
    [attachmentParts, annotation],
  );
  const excludedAttachmentIds = useMemo(
    () => (annotationScreenshot ? new Set([annotationScreenshot.id]) : undefined),
    [annotationScreenshot],
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Auto-grow, like the composer.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 320)}px`;
  }, [draft]);

  if (draft === null) {
    return (
      <div className="msg-user">
        <Attachments msg={msg} convId={convId} excludeIds={excludedAttachmentIds} />
        {text && (
          <UserBubble
            text={text}
            mentions={mentionNames}
            annotation={annotation}
            annotationScreenshot={annotationScreenshot}
            convId={convId}
          />
        )}
        {msg.event !== undefined && <EventBlock event={msg.event} source={msg.eventSource} />}
        <div className="msg-actions">
          <CopyButton className="msg-action icon-action" iconOnly icon={<CopyIcon size={16} />} text={() => text} />
          {canEdit && (
            <button
              type="button"
              className="msg-action icon-action"
              title={t.message.edit}
              aria-label={t.message.edit}
              onClick={() => setDraft(text)}
            >
              <PencilIcon size={16} />
            </button>
          )}
          {followUpName && <span className="queued-tag">{t.composer.memberRoute(followUpName, Boolean(followUp?.lead))}</span>}
          {skill && (
            <span className="queued-tag skill-tag">
              {t.composer.skills.tag(skill.name, skill.agentId === LEAD_SKILL_AGENT_ID ? skill.agentName : `@${skill.agentName}`)}
            </span>
          )}
          {skills?.map((u) => (
            <span key={u.name} className="queued-tag skill-tag">
              {u.unused
                ? t.composer.skills.unused(u.name)
                : u.agentName
                  ? t.composer.skills.tag(u.name, u.agentId === LEAD_SKILL_AGENT_ID ? u.agentName : `@${u.agentName}`)
                  : `/${u.name}`}
            </span>
          ))}
          {/* Last, so the tag sits at the right edge under the bubble: copy and edit only turn transparent off hover and still take their space. */}
          {msg.scheduled ? (
            <span className="queued-tag scheduled-tag" title={t.schedule.tagTitle}>
              <ClockIcon size={11} />
              {t.schedule.tag}
            </span>
          ) : msg.autoFix ? (
            <span className="queued-tag" title={t.checks.autoFixTagTitle}>
              {t.checks.autoFixTag(msg.autoFix.attempt, msg.autoFix.of)}
            </span>
          ) : msg.taskWake ? (
            <span className="queued-tag" title={t.taskGroup.wakeTagTitle}>
              {'byUser' in msg.taskWake ? t.taskGroup.wakeByUserTag : t.taskGroup.wakeTag(msg.taskWake.attempt, msg.taskWake.of)}
            </span>
          ) : msg.eventSource === 'job' ? (
            <span className="queued-tag job-tag" title={t.job.tagTitle}>
              <ClockIcon size={11} />
              {t.job.tag}
            </span>
          ) : msg.steered?.length ? (
            <span className="queued-tag steered-tag" title={t.message.steeredTitle}>
              {t.message.steeredTag(steeredNames(msg, agents, t.settings.lead))}
            </span>
          ) : (
            msg.queued && (
              <span className="queued-tag" title={t.message.queuedTitle}>
                {t.message.queuedTag}
              </span>
            )
          )}
        </div>
      </div>
    );
  }

  const hasFiles = msg.parts.some((p) => p.type === 'attachment');
  const ready = (draft.trim().length > 0 || hasFiles) && canEdit && !sending;
  const submit = async () => {
    // A ref, not state: a quick double Enter comes before the re-render that disables sending.
    if (!ready || !onResend || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      const ok = await onResend(msg.id, draft);
      if (ok) setDraft(null);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return; // IME candidate selection
    if (e.key === 'Escape') {
      e.preventDefault();
      setDraft(null);
    } else if (enterSends(e, isTouchScreen())) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <div className="msg-user">
      <Attachments msg={msg} convId={convId} />
      <div className="edit-box">
        <textarea
          ref={ref}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          autoFocus
          aria-label={t.message.editLabel}
        />
        <div className="edit-foot">
          <span className="muted small">{canEdit ? t.message.resendNote : t.message.busyNote}</span>
          <button type="button" className="ghost small-button" onClick={() => setDraft(null)}>
            {t.common.cancel}
          </button>
          <button type="button" className="primary small-button" disabled={!ready} onClick={submit}>
            {sending ? t.common.sending : t.common.send}
          </button>
        </div>
      </div>
    </div>
  );
}

function SystemReadNowButton({ onRead, label, primary }: { onRead: () => Promise<void>; label: string; primary?: boolean }) {
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const click = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await onRead();
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className={`${primary ? 'primary' : 'ghost'} small-button msg-system-action`}
      disabled={busy}
      onClick={() => void click()}
    >
      {label}
    </button>
  );
}

export const MessageItem = memo(function MessageItem({
  msg,
  convId,
  cwd,
  permission,
  agents,
  mentionNames,
  showRound,
  applyState,
  sharesTeam,
  running,
  onDiff,
  onApply,
  onOpenFile,
  worktreesKey,
  onResend,
  onConfirmPlan,
  onApplyPlanRec,
  onDismissPlanRec,
  onDeclinePlan,
  latestPlan,
  answeredBy,
  answering,
  fallbackStatus,
  scheduleText,
  onSavePlan,
  onAdjustTeam,
  onApproval,
  onExplainApproval,
  showApproveForMeTip,
  onRetry,
  waitingAnswer,
  clarifyDesign,
  othersWaiting,
  answerLater,
  onSkipQuestion,
  onDelegateAsk,
  connected,
  onShare,
  onSideFollowUp,
  canSideFollowUp,
  sideFollowUps,
  activeSideFollowUp,
  onBranch,
  onPreview,
  onPrefill,
  onExpandArtifact,
  artifactVersions,
  marks,
  focus,
  onUseStep,
  leadReview,
  readNext,
  onLeadReview,
  latestChecks,
  onRecheckChecks,
  onSkipChecks,
  onFixChecks,
  onApplyAnyway,
  onEditProposal,
  hasSchedule,
  commandsKey,
  onReviewAgain,
  onReadTaskMessages,
  onApproveTask,
  onShareTask,
}: Props) {
  const t = useT();

  if (msg.author.kind === 'system') {
    if (msg.review)
      return (
        <ReviewCard
          msg={msg}
          convId={convId}
          onUseStep={onUseStep}
          leadReview={leadReview}
          readNext={readNext}
          onReviewAgain={onReviewAgain}
        />
      );
    if (msg.checks) {
      const none = async () => undefined;
      return (
        <ChecksCard
          msg={msg}
          latest={Boolean(latestChecks)}
          agents={agents}
          running={running}
          onRecheck={onRecheckChecks ?? none}
          onSkip={onSkipChecks ?? none}
          onFix={onFixChecks ?? none}
          onApplyAnyway={onApplyAnyway ?? none}
        />
      );
    }
    if (msg.plan) {
      return (
        <PlanCard
          msg={msg}
          cwd={cwd}
          permission={permission}
          agents={agents}
          latestPlan={latestPlan}
          fallbackStatus={fallbackStatus}
          scheduleText={scheduleText}
          onConfirmPlan={onConfirmPlan}
          onApplyPlanRec={onApplyPlanRec}
          onDismissPlanRec={onDismissPlanRec}
          onDeclinePlan={onDeclinePlan}
          onSavePlan={onSavePlan}
          onAdjustTeam={onAdjustTeam}
          running={running}
          leadReview={leadReview}
          onLeadReview={onLeadReview}
          answeredBy={answeredBy}
          answering={answering}
        />
      );
    }
    // A note of a fixed command that did not run because its code changed carries the approval it waits for.
    const changed = msg.parts.filter(
      (p): p is Extract<MessagePart, { type: 'command-changed' }> => p.type === 'command-changed' && Boolean(p.commandId),
    );
    // A fixed command's output it fences shows as a block, not as backticks in the note's line.
    const pieces = notePieces(msg.parts.map((p) => (p.type === 'text' ? p.text : '')).join(''));
    const block = pieces.some((p) => p.kind === 'code');
    return (
      <div
        className={
          changed.length || block
            ? 'msg-system with-card'
            : onReadTaskMessages || onApproveTask || onShareTask
              ? 'msg-system with-action'
              : 'msg-system'
        }
      >
        {block ? (
          pieces.map((p, i) =>
            p.kind === 'code' ? (
              <pre key={i} className="outbox-body msg-system-output">
                {p.text}
              </pre>
            ) : (
              <span key={i}>{p.text}</span>
            ),
          )
        ) : (
          <span>{msg.parts.map((p) => (p.type === 'text' ? p.text : '')).join('')}</span>
        )}
        {onReadTaskMessages && <SystemReadNowButton onRead={onReadTaskMessages} label={t.taskGroup.readNow} />}
        {onApproveTask && <SystemReadNowButton onRead={onApproveTask} label={t.taskGroup.approve} primary />}
        {onShareTask && <SystemReadNowButton onRead={onShareTask} label={t.taskGroup.share} primary />}
        {changed.map((p, i) => (
          <CommandChangedCard key={`${p.commandId}-${i}`} part={p} convId={convId} />
        ))}
      </div>
    );
  }

  if (msg.author.kind === 'user') {
    return (
      <UserMessage
        msg={msg}
        convId={convId}
        mentionNames={mentionNames}
        agents={agents}
        canEdit={!running && Boolean(onResend)}
        onResend={onResend}
      />
    );
  }
  return (
    <AgentMessage
      msg={msg}
      convId={convId}
      agents={agents}
      mentionNames={mentionNames}
      showRound={showRound}
      applyState={applyState}
      sharesTeam={sharesTeam}
      running={running}
      onDiff={onDiff}
      onApply={onApply}
      onOpenFile={onOpenFile}
      worktreesKey={worktreesKey}
      onApproval={onApproval}
      onExplainApproval={onExplainApproval}
      showApproveForMeTip={showApproveForMeTip}
      onRetry={onRetry}
      waitingAnswer={waitingAnswer}
      clarifyDesign={clarifyDesign}
      othersWaiting={othersWaiting}
      answerLater={answerLater}
      onSkipQuestion={onSkipQuestion}
      onDelegateAsk={onDelegateAsk}
      connected={connected}
      onShare={onShare}
      onSideFollowUp={onSideFollowUp}
      canSideFollowUp={canSideFollowUp}
      sideFollowUps={sideFollowUps}
      activeSideFollowUp={activeSideFollowUp}
      onBranch={onBranch}
      onPreview={onPreview}
      onPrefill={onPrefill}
      onExpandArtifact={onExpandArtifact}
      artifactVersions={artifactVersions}
      marks={marks}
      focus={focus}
      onEditProposal={onEditProposal}
      hasSchedule={hasSchedule}
      commandsKey={commandsKey}
    />
  );
});

/**
 * A reply that failed on its plan's usage limit, which its member answers again by itself once the limit resets
 * (`ChatMessage.limitRetryAt`): when, in this browser's time, and Cancel, which calls it off.
 */
function LimitRetry({ convId, messageId, name, at }: { convId: string; messageId: string; name: string; at: number }) {
  const { t, lang } = useI18n();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const cancel = async () => {
    setBusy(true);
    setFailed('');
    try {
      await api.cancelLimitRetry(convId, messageId);
    } catch (e) {
      setFailed((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="limit-retry">
      <span className="muted">{t.message.limitRetry(name, formatWhen(at, lang))}</span>
      <button
        type="button"
        className="ghost small-button"
        disabled={busy}
        aria-label={t.message.limitRetryCancelLabel(name)}
        onClick={() => void cancel()}
      >
        {t.message.limitRetryCancel}
      </button>
      {failed && (
        <span className="warn-text" role="alert">
          {failed}
        </span>
      )}
    </div>
  );
}

/** An agent's reply, with what the lead agent's review marked in it. */
function AgentMessage({
  msg,
  convId,
  agents,
  mentionNames,
  showRound,
  applyState,
  sharesTeam,
  running,
  onDiff,
  onApply,
  onApproval,
  onExplainApproval,
  showApproveForMeTip,
  onRetry,
  waitingAnswer,
  clarifyDesign,
  othersWaiting,
  answerLater,
  onSkipQuestion,
  onDelegateAsk,
  connected,
  onShare,
  onSideFollowUp,
  canSideFollowUp,
  sideFollowUps,
  activeSideFollowUp,
  onBranch,
  onPreview,
  onPrefill,
  onExpandArtifact,
  artifactVersions,
  marks,
  focus,
  onEditProposal,
  hasSchedule,
  commandsKey,
  onOpenFile,
  worktreesKey,
}: Pick<
  Props,
  | 'msg'
  | 'convId'
  | 'agents'
  | 'mentionNames'
  | 'showRound'
  | 'applyState'
  | 'sharesTeam'
  | 'running'
  | 'onDiff'
  | 'onApply'
  | 'onOpenFile'
  | 'worktreesKey'
  | 'onApproval'
  | 'onExplainApproval'
  | 'showApproveForMeTip'
  | 'onRetry'
  | 'waitingAnswer'
  | 'clarifyDesign'
  | 'othersWaiting'
  | 'answerLater'
  | 'onSkipQuestion'
  | 'onDelegateAsk'
  | 'connected'
  | 'onShare'
  | 'onSideFollowUp'
  | 'canSideFollowUp'
  | 'sideFollowUps'
  | 'activeSideFollowUp'
  | 'onBranch'
  | 'onPreview'
  | 'onPrefill'
  | 'onExpandArtifact'
  | 'artifactVersions'
  | 'marks'
  | 'focus'
  | 'onEditProposal'
  | 'hasSchedule'
  | 'commandsKey'
>) {
  const { t, lang } = useI18n();
  const ttsSnap = useTtsSnapshot();
  const speaking = ttsSnap.current?.sourceId === msg.id && ttsSnap.state !== 'idle';
  const body = useRef<HTMLDivElement>(null);
  const live = msg.status === 'streaming';
  // The words the lead agent quotes, marked where the reply has them (again when the reply re-renders).
  useLayoutEffect(() => {
    const el = body.current;
    const highlights = marks?.highlights;
    if (!el || live || !highlights?.length) return;
    let unmark = markQuotes(el, highlights);
    // What the reply draws by itself later replaces the text the marks were on (a long text's tree from its worker,
    // `markdownGate.ts`; a formula once KaTeX has loaded): marked again then, once a frame.
    let frame = 0;
    const redrawn = new MutationObserver(() => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        unmark();
        unmark = markQuotes(el, highlights);
      });
    });
    redrawn.observe(el, { childList: true, subtree: true, characterData: true });
    return () => {
      redrawn.disconnect();
      cancelAnimationFrame(frame);
      unmark();
    };
    // The reply's text re-renders when the team's names change (mentions): mark it again then too.
  }, [marks, live, msg.parts, mentionNames]);

  const agentId = msg.author.kind === 'agent' ? msg.author.agentId : '';
  const who = speaker(msg, agents);
  const name = who.name;
  const previewFile = useMemo(() => onPreview && ((path: string) => onPreview(msg.id, name, path)), [onPreview, msg.id, name]);
  const provider = who.provider ?? 'claude';
  const segs = segments(msg.parts, live);
  const passed = Boolean(msg.passed && msg.status === 'done');
  const { shown, typing } = shownSegments(segs, passed, live);
  const marked = marks?.highlights.length ?? 0;
  const m = msg.meta;
  const copyable = !msg.passed && messageText(msg).length > 0;
  const isLead = agentId === LEAD_SKILL_AGENT_ID;
  const matchedAgent = agents.find((a) => a.id === agentId);
  const targetName = matchedAgent?.name ?? name;
  const agentRole = matchedAgent?.role ?? '';
  const profileTarget = useMemo(
    () => ({
      provider,
      name,
      role: agentRole,
      isLead,
      modelSummary: matchedAgent ? modelSummary(matchedAgent, t) || undefined : undefined,
    }),
    [provider, name, agentRole, isLead, matchedAgent, t],
  );
  const { messageThread, selectionThreads } = useMemo(() => threadsForMessage(sideFollowUps, msg.id), [sideFollowUps, msg.id]);
  const msgFollowUpCount = sideFollowUpQuestionCount(messageThread);
  const showFollowUpButton = Boolean(
    onSideFollowUp && copyable && !msg.passed && msg.status === 'done' && (canSideFollowUp || msgFollowUpCount > 0),
  );
  const followUpLabel =
    msgFollowUpCount > 0 ? t.message.followUpHistory(targetName, msgFollowUpCount, isLead) : t.message.followUp(targetName, isLead);
  const activeMessageFollowUp = Boolean(
    activeSideFollowUp &&
    activeSideFollowUp.messageId === msg.id &&
    (messageThread ? activeSideFollowUp.threadId === messageThread.id : activeSideFollowUp.kind === 'message'),
  );
  const activeSelectionThreadId =
    activeSideFollowUp && activeSideFollowUp.messageId === msg.id && activeSideFollowUp.kind === 'selection'
      ? (resolveSideFollowUpThread(sideFollowUps, activeSideFollowUp)?.id ?? activeSideFollowUp.threadId)
      : undefined;

  const sideFollowUpHighlights = useMemo<SideFollowUpHighlight[]>(
    () =>
      selectionThreads.flatMap((th) => {
        if (!th.quote) return [];
        const count = sideFollowUpQuestionCount(th);
        return [
          {
            threadId: th.id,
            quote: th.quote,
            quoteOccurrence: th.quoteOccurrence ?? 0,
            label: t.sideFollowUp.openSelectionHistory(targetName, count, isLead),
            active: th.id === activeSelectionThreadId,
          },
        ];
      }),
    [selectionThreads, targetName, isLead, activeSelectionThreadId, t.sideFollowUp],
  );

  const openSelectionThread = useMemo(
    () =>
      onSideFollowUp
        ? (threadId: string) => {
            const th = selectionThreads.find((x) => x.id === threadId);
            if (!th || !th.quote) return;
            onSideFollowUp({
              messageId: msg.id,
              kind: 'selection',
              quote: th.quote,
              quoteOccurrence: th.quoteOccurrence ?? 0,
              threadId: th.id,
            });
          }
        : undefined,
    [onSideFollowUp, selectionThreads, msg.id],
  );

  // Single shared delegated selection-listener hub across all mounted AgentMessages:
  // replaces 6 global document/window listeners per message (600+ in long chats) with 6 total.
  const [selectionPrompt, setSelectionPrompt] = useState<ReplySelectionPrompt | null>(null);
  const canSelectText = Boolean(onSideFollowUp && canSideFollowUp && copyable && !msg.passed && msg.status === 'done' && !live);
  useEffect(() => {
    if (!canSelectText) {
      setSelectionPrompt(null);
      return;
    }
    return subscribeReplySelection({
      getEl: () => body.current,
      onSelection: setSelectionPrompt,
    });
  }, [canSelectText]);

  const handleFixUi = useCallback(
    (kind: 'relay-ui' | 'relay-html') => {
      onPrefill?.(kind === 'relay-html' ? t.generativeUi.fixCanvasPrompt(name) : t.generativeUi.fixCardPrompt(name));
    },
    [onPrefill, t.generativeUi, name],
  );
  const handleRetryUi = useCallback(() => {
    void onRetry?.(msg.id);
  }, [onRetry, msg.id]);
  const handleExpandInlineArtifact = useCallback(
    (kind: 'svg' | 'mermaid', code: string) => {
      onExpandArtifact?.(inlineBlockArtifactKey(msg.id, kind, code));
    },
    [onExpandArtifact, msg.id],
  );

  // Focus reading: the reply folds to its answer's opening (src/web/focus.ts). Everything stays in the page,
  // hidden by the stylesheet only under the chat's `focus-reading` (or a shared page's zero-JS toggle), so
  // segment layers are always marked and review marks and shared pages have every word.
  const root = useRef<HTMLDivElement>(null);
  const answerBox = useRef<HTMLDivElement>(null);
  const [opened, setOpened] = useState(false);
  const [lead, setLead] = useState<{ cut: number; masked: boolean } | undefined>();
  const layers = segmentLayers(shown, live);
  const answerAt = answerIndex(shown);
  // Whether it could fold, its length aside: measured only then.
  const foldable = replyFolds({
    focus: Boolean(focus),
    live,
    waiting: waitsOnUser({ waitingAnswer, answerLater }),
    flagged: flagged(marks?.highlights),
    failed: msg.status === 'error',
    opened: false,
    more: true,
  });
  const hidesDetail = Boolean(layers?.some(foldsAway));
  const folds = replyFolds({
    focus: Boolean(focus),
    live,
    waiting: waitsOnUser({ waitingAnswer, answerLater }),
    flagged: flagged(marks?.highlights),
    failed: msg.status === 'error',
    opened,
    more: hidesDetail || lead !== undefined,
  });
  // Turned on again, focus reading folds every reply again.
  useEffect(() => {
    if (focus) setOpened(false);
  }, [focus]);
  // Where its answer's opening ends: measured from the answer as it lays out, at every change of its size.
  // Its Markdown is found again each time: a reply that finishes mounts it anew, and the one it replaced,
  // detached, would measure nothing.
  useLayoutEffect(() => {
    const box = answerBox.current;
    if (!foldable || !box) {
      setLead(undefined);
      return;
    }
    let watched: Element | null = null;
    const measure = () => {
      const md = box.querySelector(':scope > .markdown');
      if (md !== watched) {
        if (watched) observer.unobserve(watched);
        if (md) observer.observe(md);
        watched = md;
      }
      if (!box.isConnected) return;
      let next: { cut: number; masked: boolean } | undefined;
      if (md) {
        const top = md.getBoundingClientRect().top;
        const blocks = Array.from(md.children, (c) => {
          const r = c.getBoundingClientRect();
          return { top: r.top - top, bottom: r.bottom - top };
        });
        next = leadCut(blocks, md.getBoundingClientRect().height);
      }
      setLead((was) => (was?.cut === next?.cut && was?.masked === next?.masked ? was : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    measure();
    return () => observer.disconnect();
  }, [foldable, answerAt, msg.parts, mentionNames]);
  // A jump to words the lead agent quotes opens the reply first, at once (`unfoldReply` in src/web/review.ts).
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const open = () => flushSync(() => setOpened(true));
    el.addEventListener(UNFOLD_EVENT, open);
    return () => el.removeEventListener(UNFOLD_EVENT, open);
  }, []);
  // A link or a button past the cut, reached with Tab: the reply opens, rather than its answer scrolling inside itself.
  const focusPastCut = (e: FocusEvent<HTMLDivElement>) => {
    const box = e.currentTarget;
    if (!folds || !lead || e.target === box) return;
    const bottom = (e.target as Element).getBoundingClientRect().bottom - box.getBoundingClientRect().top + box.scrollTop;
    if (bottom <= lead.cut) return;
    box.scrollTop = 0;
    setOpened(true);
  };
  const toggleFold = () => {
    // Folding it back: keep its start in view instead of leaving the reader far below it.
    if (opened) requestAnimationFrame(() => scrollInContainer(root.current, { block: 'nearest' }));
    setOpened((o) => !o);
  };
  const foldButton = focus && (folds || opened) && (hidesDetail || lead !== undefined) && (
    <button type="button" className="show-more focus-toggle" onClick={toggleFold} aria-expanded={!folds}>
      {folds ? t.focus.showFull : t.focus.showLead}
    </button>
  );
  const segClass = (i: number) => (layers?.[i] === 'detail' ? 'focus-detail' : undefined);

  return (
    <div
      ref={root}
      className={`msg-agent ${msg.passed ? 'passed' : ''}${folds ? ' focus-folded' : ''}${speaking ? ' tts-speaking-highlight' : ''}`}
      id={replyElementId(msg.id)}
      style={{ ['--accent' as string]: providerColor(provider) }}
    >
      <MemberAvatarButton target={profileTarget} size="md" />
      <div className="msg-body" ref={body}>
        <div className="msg-head">
          <MemberIdentity target={profileTarget} at={!isLead} showAvatar={false} className="msg-name-identity" />
          <span className="provider-tag">{providerLabel(provider)}</span>
          {m?.round && showRound && <span className="round-tag">{t.message.round(m.round)}</span>}
          {live && <span className="live-tag">{t.message.live}</span>}
          {msg.asked && !waitingAnswer && <span className="round-tag">{t.message.askedTag}</span>}
          {marked > 0 && marks && (
            <button
              type="button"
              className={`review-mark-tag ${mostSerious(marks.highlights)}`}
              title={t.review.marksTitle(marked)}
              onClick={() => revealMessage(reviewElementId(marks.reviewId))}
            >
              <span aria-hidden>⚑</span> {t.review.marks(marked)}
            </button>
          )}
        </div>

        {shown.map((s, i) => {
          const card = (() => {
            switch (s.kind) {
              case 'text': {
                // Hide unfinished structured blocks while streaming and progressively render relay-ui / relay-html skeletons.
                const cleaned = live
                  ? withoutTaskBlocks(
                      withoutScheduleBlocks(
                        withoutPolicyHandoff(
                          withoutHandoffBlocks(withoutMemoryBlocks(withoutProgressTail(withoutStepsTail(splitAsk(s.text).text)))),
                          { partial: live },
                        ),
                      ),
                    )
                  : s.text;
                const streamed = live ? withoutGenerativeUiStreaming(cleaned) : { text: cleaned, previews: [] };
                const answer = i === answerAt;
                return (
                  <div
                    key={s.key}
                    ref={answer ? answerBox : undefined}
                    onFocus={answer ? focusPastCut : undefined}
                    className={answer ? `focus-answer${lead ? ' focus-cut' : ''}${lead?.masked ? ' masked' : ''}` : segClass(i)}
                    style={answer && lead ? { ['--focus-cut' as string]: `${lead.cut}px` } : undefined}
                  >
                    {streamed.text && (
                      <Markdown
                        text={streamed.text}
                        mentions={mentionNames}
                        mediaBase={api.mediaBase(convId, msg.id)}
                        downloadBase={api.downloadBase(convId, msg.id)}
                        onPreview={previewFile}
                        onFixUi={onPrefill && !live ? handleFixUi : undefined}
                        onRetryUi={!running && !live && onRetry ? handleRetryUi : undefined}
                        sideFollowUpHighlights={sideFollowUpHighlights}
                        onOpenSideFollowUp={openSelectionThread}
                        onExpandArtifact={onExpandArtifact && !live ? handleExpandInlineArtifact : undefined}
                      />
                    )}
                    {streamed.previews.map((preview, pIdx) => (
                      <StreamingUiCard
                        key={pIdx}
                        preview={preview}
                        mentions={mentionNames}
                        mediaBase={api.mediaBase(convId, msg.id)}
                        downloadBase={api.downloadBase(convId, msg.id)}
                        onPreview={previewFile}
                      />
                    ))}
                  </div>
                );
              }
              case 'activity':
                return <ActivityGroup key={s.key} items={s.items} live={live} last={s.last} className={segClass(i)} />;
              case 'todo':
                return <TodoList key={s.key} entries={s.entries} className={segClass(i)} />;
              case 'approval':
                return (
                  <ApprovalCard
                    key={s.key}
                    part={s.part}
                    agentName={name}
                    live={live}
                    onAnswer={onApproval}
                    onExplain={onExplainApproval}
                    showApproveForMeTip={showApproveForMeTip}
                  />
                );
              case 'approvals':
                return <ApprovalGroup key={s.key} parts={s.parts} agentName={name} live={live} className={segClass(i)} />;
              case 'progress':
                return <ProgressCard key={s.key} status={s.status} text={s.text} />;
              case 'outbox':
                return <OutboxCard key={s.key} part={s.part} convId={convId} agentName={name} />;
              case 'handover':
                return (
                  <HandoverCard
                    key={s.key}
                    part={s.part}
                    convId={convId}
                    agentName={name}
                    live={live}
                    asks={msg.parts.filter((p): p is ApprovalPart => p.type === 'approval' && p.status === 'pending')}
                    onApproval={onApproval}
                  />
                );
              case 'memory':
                return <MemoryCard key={s.key} part={s.part} />;
              case 'memory-recalled':
                return <MemoryRecalledDisclosure key={s.key} part={s.part} className={segClass(i)} />;
              case 'task':
                return <TaskPartCard key={s.key} part={s.part} />;
              case 'secrets':
                return <SecretsCard key={s.key} part={s.part} convId={convId} messageId={msg.id} agentName={name} />;
              case 'command':
                return <CommandCard key={s.key} part={s.part} convId={convId} messageId={msg.id} agentName={name} />;
              case 'command-changed':
                return <CommandChangedCard key={s.key} part={s.part} convId={convId} />;
              case 'steps':
                return (
                  <StepsCard
                    key={s.key}
                    part={s.part}
                    convId={convId}
                    messageId={msg.id}
                    agentName={name}
                    waiting={Boolean(waitingAnswer)}
                    othersWaiting={othersWaiting}
                    later={answerLater}
                    mentions={mentionNames}
                    mediaBase={api.mediaBase(convId, msg.id)}
                    downloadBase={api.downloadBase(convId, msg.id)}
                    onPreview={previewFile}
                  />
                );
              case 'interactive':
                return <InteractiveCard key={s.key} part={s.part} convId={convId} messageId={msg.id} agentName={name} />;
              case 'job':
                return <JobCard key={s.key} part={s.part} convId={convId} agentName={name} />;
              case 'ui':
                return (
                  <RelayUiCard
                    key={s.key}
                    part={s.part}
                    convId={convId}
                    messageId={msg.id}
                    agentName={name}
                    waiting={Boolean(waitingAnswer)}
                    othersWaiting={othersWaiting}
                    later={answerLater}
                    connected={connected}
                    chatRunning={running}
                    mentions={mentionNames}
                    mediaBase={api.mediaBase(convId, msg.id)}
                    downloadBase={api.downloadBase(convId, msg.id)}
                    onPreview={previewFile}
                    onPrefill={onPrefill}
                    onExplainChoices={
                      onSideFollowUp && canSideFollowUp && copyable && !live
                        ? () =>
                            onSideFollowUp({
                              messageId: msg.id,
                              kind: 'message',
                              autoPrompt: buildPlainExplainPrompt(lang, 'decision'),
                              autoKey: nextExplainAutoKey(),
                            })
                        : undefined
                    }
                  />
                );
              case 'html-widget':
                return (
                  <HtmlWidgetCard
                    key={s.key}
                    part={s.part}
                    convId={convId}
                    messageId={msg.id}
                    agentName={name}
                    versionInfo={artifactVersions?.get(s.part.id)}
                    onPrefill={onPrefill}
                    onExpand={onExpandArtifact ? () => onExpandArtifact(htmlWidgetArtifactKey(msg.id, s.part.id)) : undefined}
                    onPreviewFile={previewFile}
                  />
                );
              case 'schedule':
                return (
                  <ScheduleCard
                    key={s.key}
                    part={s.part}
                    convId={convId}
                    messageId={msg.id}
                    agentName={name}
                    hasSchedule={Boolean(hasSchedule)}
                    commandsKey={commandsKey}
                    onEdit={onEditProposal}
                  />
                );
              case 'member-handoff':
                return (
                  <PolicyHandoffCard
                    key={s.key}
                    part={s.part}
                    convId={convId}
                    messageId={msg.id}
                    agentName={name}
                    isLead={isLead}
                    running={running}
                  />
                );
              case 'notice':
                return (
                  <p key={s.key} className="warn-line small msg-notice" role="note">
                    {s.text}
                  </p>
                );
            }
          })();
          // Show full reply goes right under the answer's opening it opens. Always in the same Fragment, so
          // that the button coming or going never mounts the answer anew (its measure and marks would be lost).
          return (
            <Fragment key={s.key}>
              {card}
              {i === answerAt && foldButton}
            </Fragment>
          );
        })}
        {answerAt < 0 && foldButton}
        {passed && <p className="muted small">{t.message.passed}</p>}

        {typing && (
          <div className="typing" aria-label={t.message.thinking}>
            <LogoSpinner size={16} />
          </div>
        )}
        {/* What the reply made: a card for each document its turn added or changed (not while it streams). */}
        {msg.status === 'done' && onOpenFile && (
          <ResultCards convId={convId} changes={msg.changes} owner={resultOwner(msg)} worktrees={worktreesKey ?? ''} onOpen={onOpenFile} />
        )}
        {msg.changes?.some((c) => c.files.length > 0) && (
          <ChangesCard
            changes={msg.changes}
            agentName={name}
            team={isTeamResult(msg.changes)}
            shares={Boolean(sharesTeam) && isTeamResult(msg.changes)}
            applyState={applyState}
            onDiff={(scope) => onDiff(msg, scope)}
            onApply={() => onApply(resultOwner(msg) ?? agentId)}
          />
        )}
        {/* A steps card or waiting interactive ui card says it already, and has its own answer. */}
        {waitingAnswer && !segs.some((x) => x.kind === 'steps' || (x.kind === 'ui' && x.part.asks)) && (
          <div className="ask-card" id={`ask-${msg.id}`}>
            <strong>{t.message.askWaiting}</strong>
            <span className="muted">{clarifyDesign ? t.message.askNoteDesign(name) : t.message.askNote(name)}</span>
            <div className="ask-card-actions">
              {onDelegateAsk &&
                delegateAskAllowed({
                  waiting: true,
                  running,
                  connected: connected ?? true,
                  unattended: false,
                  restrictedCard: false,
                }) && (
                  <button type="button" className="ghost small-button" title={t.message.askDelegateTitle} onClick={onDelegateAsk}>
                    {t.message.askDelegate}
                  </button>
                )}
              {onSideFollowUp && canSideFollowUp && copyable && (
                <button
                  type="button"
                  className="ghost small-button"
                  title={t.message.askExplainTitle}
                  onClick={() =>
                    onSideFollowUp({
                      messageId: msg.id,
                      kind: 'message',
                      autoPrompt: buildPlainExplainPrompt(lang, 'decision'),
                      autoKey: nextExplainAutoKey(),
                    })
                  }
                >
                  {t.message.askExplain}
                </button>
              )}
              {onSkipQuestion && (
                <button type="button" className="ghost small-button" onClick={onSkipQuestion}>
                  {clarifyDesign ? t.message.askSkipDesign : t.message.askSkip}
                </button>
              )}
            </div>
          </div>
        )}
        {msg.status === 'error' && <div className="msg-error">⚠ {msg.error}</div>}
        {msg.status === 'error' && msg.limitRetryAt !== undefined && (
          <LimitRetry convId={convId} messageId={msg.id} name={name} at={msg.limitRetryAt} />
        )}
        {msg.status === 'aborted' && <p className="muted small">{msg.interrupted ? t.message.interrupted : t.message.aborted}</p>}

        {!live && (
          <div className="msg-actions">
            {copyable && (
              <CopyButton className="msg-action icon-action" iconOnly icon={<CopyIcon size={16} />} text={() => messageText(msg)} />
            )}
            {copyable && (
              <button
                type="button"
                className={`msg-action icon-action${speaking ? ' tts-active' : ''}`}
                title={speaking ? t.tts.stopListeningTitle : t.tts.listenTitle}
                aria-label={speaking ? t.tts.stopListening : t.tts.listen}
                aria-pressed={speaking}
                onClick={() =>
                  ttsPlayer.playMessage(msg, {
                    conversationId: convId,
                    lang,
                    roster: agents.map((a) => a.id),
                    speakerName: name,
                    leadLabel: t.tts.strip.leadSpeaker,
                  })
                }
              >
                {speaking ? <StopSquareIcon size={15} /> : <SpeakerIcon size={16} />}
              </button>
            )}
            {!running && onRetry && (
              <button
                type="button"
                className="msg-action icon-action"
                title={t.message.retryTitle}
                aria-label={t.message.retry}
                onClick={() => void onRetry(msg.id)}
              >
                <RetryIcon size={16} />
              </button>
            )}
            {showFollowUpButton &&
              (msgFollowUpCount > 0 ? (
                <button
                  type="button"
                  className={`msg-action follow-up-has-history${activeMessageFollowUp ? ' active' : ''}`}
                  title={followUpLabel}
                  aria-label={followUpLabel}
                  aria-pressed={activeMessageFollowUp || undefined}
                  data-side-follow-up-thread={messageThread?.id}
                  onClick={() =>
                    onSideFollowUp?.(
                      messageThread
                        ? { messageId: msg.id, kind: 'message', threadId: messageThread.id }
                        : { messageId: msg.id, kind: 'message' },
                    )
                  }
                >
                  <FollowUpIcon size={15} />
                  <span className="follow-up-history-count">{msgFollowUpCount}</span>
                </button>
              ) : (
                <button
                  type="button"
                  className={`msg-action icon-action${activeMessageFollowUp ? ' active' : ''}`}
                  title={followUpLabel}
                  aria-label={followUpLabel}
                  aria-pressed={activeMessageFollowUp || undefined}
                  onClick={() => onSideFollowUp?.({ messageId: msg.id, kind: 'message' })}
                >
                  <FollowUpIcon size={16} />
                </button>
              ))}
            {copyable && onShare && (
              <button
                type="button"
                className="msg-action icon-action"
                title={t.message.shareTitle}
                aria-label={t.message.share}
                onClick={() => onShare(msg.id)}
              >
                <ShareIcon size={16} />
              </button>
            )}
            {onBranch && (
              <button
                type="button"
                className="msg-action icon-action"
                title={t.message.branchTitle}
                aria-label={t.message.branch}
                aria-haspopup="dialog"
                onClick={(e) => {
                  // Safari leaves pointer-clicked buttons unfocused; Escape should return here.
                  e.currentTarget.focus();
                  onBranch(msg.id);
                }}
              >
                <BranchIcon size={16} />
              </button>
            )}
            {/* The buttons sit on the left, like a chat app's; the time, cost and tokens at the right edge. */}
            {hasMeta(m) && <MetaText m={m} />}
          </div>
        )}
      </div>
      {selectionPrompt &&
        createPortal(
          <div
            className="selection-follow-up-bar"
            role="toolbar"
            aria-label={t.sideFollowUp.askSelection(targetName, isLead)}
            style={{ top: selectionPrompt.top, left: selectionPrompt.left }}
            onMouseDown={(e) => e.preventDefault()}
          >
            <button
              type="button"
              className="selection-follow-up-trigger"
              onClick={() => {
                const target = {
                  messageId: msg.id,
                  kind: 'selection' as const,
                  quote: selectionPrompt.quote,
                  quoteOccurrence: selectionPrompt.quoteOccurrence,
                };
                window.getSelection()?.removeAllRanges();
                setSelectionPrompt(null);
                onSideFollowUp?.(target);
              }}
            >
              <FollowUpIcon size={15} />
              <span>{t.sideFollowUp.askSelection(targetName, isLead)}</span>
            </button>
            <span className="selection-follow-up-sep" aria-hidden="true" />
            <button
              type="button"
              className="selection-explain-trigger"
              title={t.sideFollowUp.explainSelectionTitle}
              onClick={() => {
                const target = {
                  messageId: msg.id,
                  kind: 'selection' as const,
                  quote: selectionPrompt.quote,
                  quoteOccurrence: selectionPrompt.quoteOccurrence,
                  autoPrompt: buildPlainExplainPrompt(lang, 'selection'),
                  autoKey: nextExplainAutoKey(),
                };
                window.getSelection()?.removeAllRanges();
                setSelectionPrompt(null);
                onSideFollowUp?.(target);
              }}
            >
              <span>{t.sideFollowUp.explainSelection}</span>
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

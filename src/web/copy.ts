import { uiPlainText } from '../shared/ui';
import {
  PROVIDER_LABEL,
  type AgentConfig,
  type ChatMessage,
  type Conversation,
  type ChecksResult,
  type Lang,
  type LeadReview,
  type UsageSpan,
  type Provider,
  type TeamPlan,
  attachmentLabel,
  isFolderAttachment,
} from '../shared/types';
import { mentionsInMarkdown, unknownMentions } from '../shared/mentions';
import { isIos } from './alerts';
import type { TeamChange } from './chat';
import { stepsMarkdown } from './steps';
import type { Messages } from './i18n';

/** An opening or closing code fence: up to 3 spaces, then 3+ backticks or tildes. */
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;

/**
 * Close a fenced code block left open at the end (a reply stopped mid-block), so that what follows it
 * in a transcript is not swallowed into the code block.
 */
export function closeFences(text: string): string {
  let open: { indent: string; fence: string } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = FENCE.exec(line);
    if (!m) continue;
    const [, indent, fence, rest] = m;
    if (open === null) {
      // A backtick fence's info string cannot contain backticks (that is inline code instead).
      if (!(fence![0] === '`' && rest!.includes('`'))) open = { indent: indent!, fence: fence! };
    } else if (fence![0] === open.fence[0] && fence!.length >= open.fence.length && !rest!.trim()) {
      open = null;
    }
  }
  // Closed with the opener's indentation, so a block inside a list item is closed inside that item.
  return open === null ? text : `${text}${text.endsWith('\n') ? '' : '\n'}${open.indent}${open.fence}`;
}

/** Drop blank lines around a text block, keeping the first line's indentation (an indented code block). */
function tidy(text: string): string {
  return text.replace(/^(?:[ \t]*\r?\n)+/, '').trimEnd();
}

/** A message's text as Markdown, steps given to the user as a task list. Tool activity is left out. */
export function messageText(m: ChatMessage): string {
  const texts = m.parts
    .flatMap((p) =>
      p.type === 'text'
        ? [tidy(p.text)]
        : p.type === 'steps' && p.items.length
          ? [stepsMarkdown(p)]
          : p.type === 'ui'
            ? [uiPlainText(p.spec, p.answer)]
            : p.type === 'html-widget' && (p.title || p.summary)
              ? [[p.title, p.summary].filter(Boolean).join(': ')]
              : [],
    )
    .filter(Boolean);
  // Each part is shown as a block of its own: a code block one leaves open must not run into the next.
  return texts.map((text, i) => (i < texts.length - 1 ? closeFences(text) : text)).join('\n\n');
}

/**
 * Who wrote an agent message, as it was then: the name and coding agent recorded on the message
 * (agents can be renamed or switched later), else the agent's current ones.
 */
export function speaker(m: ChatMessage, agents: AgentConfig[]): { name: string; provider?: Provider } {
  const author = m.author;
  const agent = author.kind === 'agent' ? agents.find((a) => a.id === author.agentId) : undefined;
  return { name: m.agentName ?? agent?.name ?? 'agent', provider: m.provider ?? agent?.provider };
}

/** A Markdown quote of every line, so a multi-line text stays inside it. */
function quote(text: string): string {
  return text
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n');
}

/** The files attached to a message, one "📎 name" line each (a folder's "📁 name/"). */
export function attachmentLines(m: ChatMessage): string {
  return m.parts
    .flatMap((p) => (p.type === 'attachment' ? [`${isFolderAttachment(p) ? '📁' : '📎'} ${attachmentLabel(p)}`] : []))
    .join('\n');
}

/**
 * What a team design's card says while it is designed, waits for confirmation or was stopped: worded
 * for the schedule's message when it is for one (it then answers nothing when confirmed).
 */
export function planWording(plan: TeamPlan, t: Messages, lead: string): { planning: string; confirmHint: string; aborted: string } {
  const s = Boolean(plan.forSchedule);
  return {
    planning: s ? t.plan.planningSchedule(lead) : t.plan.planning(lead),
    confirmHint: s ? t.plan.confirmHintSchedule : t.plan.confirmHint,
    aborted: s ? t.plan.abortedSchedule : t.plan.aborted,
  };
}

/**
 * What to say when a (scheduled) message @mentions names the team does not have; undefined when it
 * does not. Those reach nobody: the members it does @mention answer, or with none, the whole team.
 * `where`: the schedule form (the message being written), the team editor, or a team design's card
 * (the scheduled message; the card also says how to rename a member).
 */
export function mentionWarning(text: string, names: string[], t: Messages, where: 'form' | 'team' | 'card'): string | undefined {
  const unknown = unknownMentions(text, names);
  if (!unknown.length) return undefined;
  const known = mentionsInMarkdown(text, names);
  const list = (ns: string[]) => ns.map((n) => `@${n}`).join(t.common.listSeparator);
  const m = t.schedule.mentions;
  const head = where === 'form' ? m.notOnTeam(list(unknown), unknown.length) : m.notOnTeamScheduled(list(unknown), unknown.length);
  const then = known.length ? m.onlyThey(list(known), known.length) : m.wholeTeam;
  return head + then + (where === 'card' ? m.adjust : '');
}

/**
 * Whether a team design's card checks the scheduled message's @mentions against its members: while it
 * waits for confirmation, or when it was used at once and is the latest (it is the team now).
 */
export function planChecksMentions(plan: TeamPlan, latest: boolean): boolean {
  return plan.status === 'ready' && (Boolean(plan.awaitingConfirmation) || (Boolean(plan.autoConfirmed) && latest));
}

/** One line naming the team the lead agent chose ("Using the template …"). */
export function planHeadline(plan: TeamPlan, t: Messages): string {
  const name = plan.name ?? '';
  switch (plan.source) {
    case 'custom':
      return t.plan.custom(name);
    case 'adapted':
      return t.plan.adapted(name, plan.basedOn?.name ?? '');
    case 'kept':
      return t.plan.kept;
    case 'fallback':
      if (plan.declinedAt) return t.plan.kept;
      if (plan.adjustedAt) return t.plan.adjusted;
      if (plan.presetId === 'builtin-general') return t.plan.defaultTeam(name);
      return plan.presetId ? t.plan.fallback(name) : t.plan.kept;
    default:
      return t.plan.template(name);
  }
}

const LIMIT_NAME = /(?:(?:weekly|daily|monthly|5-hour) )?(?:(?:usage|rate|plan|request) )?(?:limit|quota)/.source;
const LIMIT_ERROR = new RegExp(
  [
    `\\b(?:hit|reached|exceeded|exhausted) (?:your |the |its |a )?${LIMIT_NAME}\\b`,
    `\\b${LIMIT_NAME} (?:has been |is )?(?:reached|exceeded|exhausted)\\b`,
    /\b(?:usage_limit_reached|insufficient_quota)\b/.source,
  ].join('|'),
  'i',
);
const LIMIT_SPANS: Record<string, UsageSpan> = { weekly: 'week', daily: 'day', monthly: 'month', '5-hour': 'fiveHour' };

/** Use only an explicit reset or retry time. Older cards wrap the original error in punctuation;
 * a timezone in parentheses belongs to the reported time. Keep incomplete dates as reported. */
function reportedReset(afterLimit: string): string | undefined {
  const marker = /\b(?:resets?(?: time)?|try again)\s*(?::\s*|\s+(?:(?:at|on|after)\s+)?)/i.exec(afterLimit);
  if (!marker) return undefined;
  const start = marker.index + marker[0].length;
  const tail = afterLimit.slice(start, start + 128);
  if (
    !/^(?:\d|in \d|today\b|tomorrow\b|(?:mon|tue|wed|thu|fri|sat|sun)\w*\b|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.? \d)/i.test(
      tail,
    )
  )
    return undefined;
  const when = /^[^();!?。；，）\r\n]+(?:\([\w+:/ -]{1,40}\))?/.exec(tail)?.[0];
  return when
    ?.split(/\.\s|,?\s+(?:or|and|please|visit|upgrade|you)\b/i, 1)[0]
    ?.trim()
    .replace(/[.,]+$/, '');
}

/** A CLI can report a limit during its turn, after the planner checked the account. Older cards
 * also have only its words. A failed usage probe on its own says nothing about exhaustion. */
function reportedLimit(detail: string) {
  const limit = LIMIT_ERROR.exec(detail);
  if (!limit || /\b(?:not|never)\s+$/i.test(detail.slice(Math.max(0, limit.index - 12), limit.index))) return undefined;
  const span = /\b(weekly|daily|monthly|5-hour)\b/i.exec(limit[0])?.[0];
  return { span: span ? LIMIT_SPANS[span.toLowerCase()] : undefined, reset: reportedReset(detail.slice(limit.index + limit[0].length)) };
}

export function fallbackExplanation(plan: TeamPlan, t: Messages, lang: Lang) {
  const diagnostic = plan.fallback ? plan.fallback.diagnostic : plan.reason;
  const reported = diagnostic ? reportedLimit(diagnostic) : undefined;
  const window = plan.fallback?.limit;
  const lead = PROVIDER_LABEL[plan.lead.provider];
  let explanation: string | undefined;
  if (window || reported) {
    const span = window?.span ?? reported?.span;
    const reset = window?.resetsAt
      ? new Date(window.resetsAt).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' })
      : reported?.reset;
    explanation = t.plan.limitReached(lead, span ? t.usage.span[span] : t.plan.usageLimit);
    if (reset) explanation += t.plan.limitReset(reset);
  } else if (plan.leadUnavailable) {
    explanation = t.plan.leadUnavailable(lead);
  } else if (plan.fallback?.diagnostic || /did not produce a usable team design|沒有給出可用的團隊設計/.test(diagnostic ?? '')) {
    explanation = t.plan.noDesign(lead);
  }
  return { explanation, diagnostic };
}

/** The lead agent's review as Markdown: its summary, what it points out and the next steps. */
export function reviewMarkdown(review: LeadReview, t: Messages): string {
  const lines = [`*${t.review.title}*${review.summary ? `: ${review.summary}` : ''}`];
  const highlights = review.highlights ?? [];
  if (highlights.length) {
    lines.push('', `**${t.review.attention}**`, '');
    for (const h of highlights) {
      const who = h.agentName ? ` · @${h.agentName}` : '';
      const words = h.quote ? ` “${h.quote.replace(/\s+/g, ' ')}”` : '';
      lines.push(`- **${t.review.kinds[h.kind]}**${who}:${words} ${h.note}`);
    }
  }
  const steps = review.nextSteps ?? [];
  if (steps.length) {
    lines.push('', `**${t.review.nextSteps}**`, '');
    steps.forEach((step, i) => lines.push(`${i + 1}. (${step.by === 'team' ? t.review.byTeam : t.review.byUser}) ${step.text}`));
  }
  return lines.join('\n');
}

/** A team checks result as Markdown: its status, and each rule with what it found. */
export function checksMarkdown(c: ChecksResult, t: Messages): string {
  const lines = [`*${t.checks.title}: ${t.checks.status[c.status]}*${c.skippedAt ? ` (${t.checks.skippedTag})` : ''}`];
  for (const o of c.outcomes) {
    const command = o.command ? ` \`${o.command}\`` : '';
    const exit = o.rule === 'command' && o.status === 'failed' && o.exitCode !== undefined ? ` (${t.checks.exit(o.exitCode)})` : '';
    lines.push(`- **${t.checks.rules[o.rule]}**${command}: ${t.checks.status[o.status]}${exit}${o.reason ? ` · ${o.reason}` : ''}`);
    for (const f of o.findings ?? []) {
      const what = f.commit
        ? `\`${f.commit}\` ${f.subject ?? ''}`
        : f.problem
          ? `\`${f.path}\` ${f.problem}`
          : `\`${f.path}\` ${f.change ? t.checks.change[f.change] : ''}`;
      const by = f.by ? ` · ${f.worktree ? t.checks.inWorktree(f.by) : t.checks.by(f.by)}` : '';
      lines.push(`  - ${what.trim()}${f.folder ? ` · ${f.folder}` : ''}${by}`);
    }
    if (o.more) lines.push(`  - ${t.checks.more(o.more)}`);
  }
  return lines.join('\n');
}

/** The whole conversation as Markdown: one block per message, labelled with who said it. */
export function conversationMarkdown(conv: Conversation, t: Messages): string {
  const blocks: string[] = [];
  for (const m of conv.messages) {
    const text = closeFences(messageText(m));
    if (m.author.kind === 'system') {
      // A review that is not ready (being written, stopped, failed) says nothing of the replies.
      if (m.review) {
        if (m.review.status === 'ready') blocks.push(reviewMarkdown(m.review, t));
      } else if (m.checks) {
        if (m.checks.status !== 'running') blocks.push(checksMarkdown(m.checks, t));
      } else if (m.plan?.status === 'ready') {
        // A declined design did not answer: say so.
        blocks.push(`*${t.plan.title}: ${planHeadline(m.plan, t)}${m.plan.declinedAt ? ` (${t.plan.declined})` : ''}*`);
      } else if (text) blocks.push(`*${text}*`);
      continue;
    }
    if (m.author.kind === 'user') {
      const body = [text, attachmentLines(m)].filter(Boolean).join('\n\n');
      if (body) blocks.push(`**${t.transcript.user}**\n\n${body}`);
      continue;
    }
    if (m.passed) continue; // "[PASS]" adds nothing to a transcript
    const { name, provider } = speaker(m, conv.agents);
    const body = [
      text,
      m.status === 'error' && m.error ? quote(`⚠ ${m.error.trim()}`) : '',
      m.status === 'aborted' ? `*${m.interrupted ? t.transcript.interrupted : t.transcript.aborted}*` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (body) blocks.push(`**@${name}**${provider ? ` · ${PROVIDER_LABEL[provider]}` : ''}\n\n${body}`);
  }
  return `# ${conv.title}\n\n${blocks.join('\n\n---\n\n')}\n`;
}

/**
 * Copy the source as plain text, also on pages without the async clipboard API (such as plain HTTP).
 */
export async function copyText(text: string): Promise<boolean> {
  // On iOS a string starting with a URL can also be offered to other apps as one URL, with
  // the following text percent-encoded. WebKit's native textarea copy writes plain text bytes.
  if (isIos(navigator) && /^https?:\/\/\S+\s+\S/i.test(text) && legacyCopy(text, 'selection')) return true;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* not a secure context, or permission denied: try the legacy way */
  }
  return legacyCopy(text, 'source');
}

/**
 * `execCommand('copy')` copies the selection, so select a hidden textarea holding the text: some browsers
 * (Safari) only copy when something is selected. In 'source' mode the copy event supplies the original
 * line endings. In 'selection' mode the browser copies the textarea's text (LF) itself.
 */
function legacyCopy(text: string, from: 'source' | 'selection'): boolean {
  const focused = document.activeElement;
  const ta = document.createElement('textarea');
  const onCopy = (e: ClipboardEvent) => {
    if (!e.clipboardData) return; // keep what is selected: the same text, with LF line endings
    e.clipboardData.setData('text/plain', text);
    e.preventDefault();
  };
  try {
    ta.value = text;
    ta.setAttribute('readonly', ''); // no on-screen keyboard
    ta.style.position = 'fixed';
    ta.style.top = '0';
    ta.style.opacity = '0';
    ta.style.fontSize = '12pt'; // iOS zooms in on smaller text it focuses
    document.body.appendChild(ta);
    if (from === 'source') document.addEventListener('copy', onCopy);
    ta.select();
    ta.setSelectionRange(0, ta.value.length); // iOS selects nothing with select() alone
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.removeEventListener('copy', onCopy);
    ta.remove();
    if (focused && 'focus' in focused) (focused as HTMLElement).focus();
  }
}

/** One change the lead agent made to a team (team drawer), in words. */
export function teamChangeText(c: TeamChange, t: Messages): string {
  const w = t.revise.change;
  switch (c.kind) {
    case 'added':
      return w.added(c.name, PROVIDER_LABEL[c.provider]);
    case 'removed':
      return w.removed(c.name);
    case 'renamed':
      return w.renamed(c.from, c.name);
    case 'cli':
      return w.cli(c.name, PROVIDER_LABEL[c.provider]);
    case 'role':
      return w.role(c.name);
    case 'model':
      return w.model(c.name);
    case 'order':
      return w.order;
    case 'mode':
      return w.mode(t.modes[c.mode].label);
    case 'rounds':
      return w.rounds(c.rounds);
    case 'hops':
      return w.hops(c.maxHops);
  }
}

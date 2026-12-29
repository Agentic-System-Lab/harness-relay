import { describe, expect, it } from 'vitest';
import { splitAsk } from '../src/shared/ask';
import { titleFrom } from '../src/shared/conversationTitle';
import { fileNameProblem } from '../src/shared/fileNames';
import { withoutHandBack } from '../src/shared/handBack';
import { interactiveLine, maskValues, splitHandoffs, withoutHandoffBlocks } from '../src/shared/handoffs';
import {
  detectVerbalPolicyRefusal,
  isPolicyRefusalErrorText,
  isPolicyRerouteReason,
  splitPolicyHandoff,
  withoutPolicyHandoff,
} from '../src/shared/policyHandoff';
import { linkWords, splitUrls, urlLength } from '../src/shared/links';
import { extractMeetingSummaryTitle, parseImportedTranscript } from '../src/shared/meeting';
import { evidence, inferFollowUp } from '../src/shared/followUp';
import { findMentions, markdownLimitMs } from '../src/shared/mentions';
import { splitMemory } from '../src/shared/memory';
import { snippet } from '../src/shared/notify';
import { splitSchedule } from '../src/shared/scheduleProposal';
import {
  containsLikelySecret,
  extractStreamingTextDelta,
  markdownToSpoken,
  normalizeForKokoro,
  normalizeZhTwTermsForSpeech,
  scrubSecretsForSpeech,
  splitIntoSpeechChunks,
} from '../src/shared/speechScript';
import { plainStep, splitSteps, unmention, withoutStepsTail } from '../src/shared/steps';
import { messageTarget, splitTask, threadKey } from '../src/shared/task';
import { splitProgress } from '../src/shared/tracking';
import { splitHtmlWidgets, splitUi } from '../src/shared/ui';
import type { AgentConfig, ChatMessage } from '../src/shared/types';
import { parseApprovalReply } from '../src/server/approvalReview';
import { sandboxDenial, keptOutput } from '../src/server/checkCommands';
import { cleanLog } from '../src/server/cliInstall';
import { lastJson, cuaLogLine } from '../src/server/computer/cua';
import { decodeQuotedPrintable, decodeWords, readMail } from '../src/server/connectors/mime';
import { dataAttr, dataBody, dataLine } from '../src/server/gateway';
import { parseGroupReply, parseTitleReply } from '../src/server/grouping';
import { hooksPathOf, terminalText } from '../src/server/interactive';
import { linksAndCodes } from '../src/server/login';
import { cleanNoteText, parseTidyReply } from '../src/server/memory';
import { leadReply, parsePlanReply } from '../src/server/planner';
import { stripAnsi, tail } from '../src/server/process';
import { outputForAgent } from '../src/server/prompt';
import { redactKeyFormats, redactSecrets, redactValues, secretsInEnvFile } from '../src/server/redact';
import { copilotCommandOutput } from '../src/server/agents/copilot';
import { goosePlan } from '../src/server/agents/goose';
import { frontmatter } from '../src/server/agents/openhands';
import { parseFrontMatter } from '../src/server/tools';
import { parseReviewReply } from '../src/server/reviewer';
import { classifyRunError } from '../src/server/turnRecovery';
import { cleanTranscript } from '../src/server/voice';
import { hostileText, hostileTexts } from './hostileText';
import { HOSTILE, HUGE, KINDS, fastest, longOf, ordinary, readsLinearly, textsOf, within, type Reader } from './linearTime';
import { slow, stuck } from './timeouts';

/**
 * Every function the server runs on text an agent wrote (a reply, a step, a block, a card, a lead's answer) or a tool's
 * output (a command's, a check's, a CLI's, a mail, a transcript), by name. Each reads any text in time in proportion
 * to its length: none tries a regular expression again from every position of a run, or backtracks over it.
 */
const message = (text: string): ChatMessage =>
  ({ id: 'm', author: { kind: 'agent', agentId: 'a' }, parts: [{ type: 'text', text }], createdAt: 0 }) as unknown as ChatMessage;

/** The user's question back to what an agent said, for `inferFollowUp()`: its words are looked for in the reply. */
const FOLLOW_UP = 'Why did the `aaa` test fail, the a.b error you mentioned earlier?';

const READERS: [name: string, read: Reader][] = [
  // A reply, as the orchestrator takes it apart.
  ['splitAsk', splitAsk],
  ['splitSteps', splitSteps],
  ['withoutStepsTail', withoutStepsTail],
  ['plainStep', (t) => plainStep(t, Infinity)],
  ['splitHandoffs', splitHandoffs],
  ['withoutHandoffBlocks', withoutHandoffBlocks],
  ['splitPolicyHandoff', splitPolicyHandoff],
  ['withoutPolicyHandoff', (t) => withoutPolicyHandoff(t, { partial: true })],
  ['detectVerbalPolicyRefusal', (t) => detectVerbalPolicyRefusal(t)],
  ['isPolicyRefusalErrorText', isPolicyRefusalErrorText],
  ['isPolicyRerouteReason', isPolicyRerouteReason],
  ['interactiveLine', interactiveLine],
  ['splitUi', splitUi],
  ['splitHtmlWidgets', splitHtmlWidgets],
  ['splitHtmlWidgets (a widget)', (t) => splitHtmlWidgets(`\`\`\`relay-html\n${t}\n\`\`\``)],
  ['splitProgress', splitProgress],
  ['splitMemory', splitMemory],
  ['splitTask', splitTask],
  ['threadKey', threadKey],
  ['messageTarget', (t) => messageTarget(t)],
  ['splitSchedule', splitSchedule],
  ['withoutHandBack', (t) => withoutHandBack(message(t))],
  ['findMentions', (t) => findMentions(t, ['Alice', 'Bob', 'a'])],
  ['titleFrom', titleFrom],
  ['extractMeetingSummaryTitle', extractMeetingSummaryTitle],
  ['parseImportedTranscript', parseImportedTranscript],
  ['snippet', (t) => snippet(t, Infinity)],
  ['linkWords', linkWords],
  ['splitUrls', splitUrls],
  ['urlLength', urlLength],
  ['fileNameProblem', fileNameProblem],
  ['inferFollowUp', (t) => inferFollowUp(FOLLOW_UP, [{ id: 'm', agent: { id: 'a' } as AgentConfig, text: t }])],
  ['evidence', (t) => evidence(t, true)],
  ['markdownToSpoken', (t) => markdownToSpoken(t, 'en')],
  ['normalizeForKokoro', (t) => normalizeForKokoro(t, 'zh-TW')],
  ['normalizeZhTwTermsForSpeech', (t) => normalizeZhTwTermsForSpeech(t)],
  ['scrubSecretsForSpeech', (t) => scrubSecretsForSpeech(t, 'en')],
  ['containsLikelySecret', (t) => containsLikelySecret(t)],
  ['extractStreamingTextDelta', (t) => extractStreamingTextDelta(t, 0, { lang: 'en' })],
  ['splitIntoSpeechChunks', (t) => splitIntoSpeechChunks(t)],
  // The lead's answers.
  ['leadReply', (t) => leadReply(t)],
  ['parsePlanReply', parsePlanReply],
  ['parseTitleReply', (t) => parseTitleReply(t)],
  ['parseTitleReply (a title)', (t) => parseTitleReply(JSON.stringify({ title: t }))],
  ['parseGroupReply', (t) => parseGroupReply(t, [])],
  ['parseApprovalReply', (t) => parseApprovalReply(t)],
  ['parseReviewReply', (t) => parseReviewReply(t, [])],
  ['parseTidyReply', parseTidyReply],
  ['cleanNoteText', cleanNoteText],
  // Output: a command's, a check's, a CLI's, a tool's, a mail, a transcript.
  ['redactKeyFormats', redactKeyFormats],
  ['redactSecrets', redactSecrets],
  ['redactValues', (t) => redactValues(t, ['hunter2-secret', 'a'])],
  ['maskValues', (t) => maskValues(t, ['hunter2-secret', 'aaaa'])],
  ['outputForAgent', outputForAgent],
  ['stripAnsi', stripAnsi],
  ['tail', (t) => tail(t)],
  ['terminalText', terminalText],
  ['cleanLog', cleanLog],
  ['classifyRunError', (t) => classifyRunError(t)],
  ['sandboxDenial (Linux)', (t) => sandboxDenial(t, 'linux')],
  ['sandboxDenial (macOS)', (t) => sandboxDenial(t, 'darwin')],
  ['keptOutput', (t) => keptOutput(t)],
  ['dataBody', (t) => dataBody(t, ['event', 'command_output'])],
  ['dataLine', dataLine],
  ['dataAttr', dataAttr],
  ['linksAndCodes', linksAndCodes],
  ['lastJson', lastJson],
  ['cuaLogLine', cuaLogLine],
  ['readMail', readMail],
  ['decodeQuotedPrintable', decodeQuotedPrintable],
  ['decodeWords', decodeWords],
  ['cleanTranscript', cleanTranscript],
  // What agents' CLIs report, and files an agent can write that the server reads.
  ['copilotCommandOutput', copilotCommandOutput],
  ['goosePlan', (t) => goosePlan({ rawInput: { content: t } })],
  ['frontmatter (OpenHands)', (t) => frontmatter(`---\n${t}\n---`)],
  ['parseFrontMatter', (t) => parseFrontMatter(`---\n${t}\n---\n`)],
  ['secretsInEnvFile', secretsInEnvFile],
  ['hooksPathOf', (t) => hooksPathOf(`[core]\n${t}`)],
];

describe('text an agent wrote is read in linear time', () => {
  it('has the hostile texts the readers are tried on', () => {
    expect(textsOf(KINDS.reply).length).toBeGreaterThan(500);
    expect(
      longOf(KINDS.reply)
        .map(([what]) => what)
        .sort(),
    ).toEqual([...KINDS.reply.many].sort());
  });

  // The command readers are tried in `test/linear-commands.test.ts`, at the same time as these.
  it.each(READERS)('%s', (name, read) => readsLinearly(name, read, KINDS.reply), stuck(60_000));

  /*
   * `unmention()` reads a reply as Markdown first (`mentionsInMarkdown()`), and the Markdown parser takes more than
   * linear time on some text by nature (runs of emphasis marks, nested lists: `src/shared/mentions.ts`). That read is
   * bounded instead: a text over `MARKDOWN_TIME.maxChars` is read as plain text, and a read stops at `markdownLimitMs()`.
   * So its limit is that bound with what the rest takes, which is linear; and it is tried on a few texts the parser is
   * slow on, not on all of them, as each of those takes its whole limit (all of them would take minutes).
   */
  it(
    "unmention, within the Markdown read's own limit",
    () => {
      const read = (t: string) => unmention(`@a ${t}`, ['Alice', 'a']);
      const size = KINDS.reply.size;
      const perText = fastest(read, ordinary(size));
      const texts = hostileTexts(size);
      const tried: [string, string][] = [
        ['run "]"', texts.get('run "]"')!],
        ['pair "*_"', texts.get('pair "*_"')!],
        ['a text too long to read as Markdown', `${'*_'.repeat(130_000)}x`],
        [HOSTILE, hostileText(HUGE)],
        ['a megabyte of ordinary replies', ordinary(HUGE)],
      ];
      for (const [what, text] of tried) {
        const limit = markdownLimitMs(text.length) + slow(40) + 20 * (text.length / size) * perText;
        expect(within(limit, read, text) || within(limit, read, text), `unmention: ${what}`).toBe(true);
      }
    },
    stuck(60_000),
  );
});

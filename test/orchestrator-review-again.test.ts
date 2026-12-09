/*
 * Lead review that did not come back: a failure a retry helps tried again on the same model, within the live limit;
 * a review the decision model's pre-filter skipped, left as a card; and the user having either reviewed again from
 * its card (`reviewAgain()`), the review alone.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Conversation } from '../src/shared/types';
import { agentMessages, calls, conversation, fake, finish, orchestrator, settings } from './orchestrator-harness';

// The decision model's pre-filter, as each test sets it: `skip` skips the review, undefined has it done.
const gate = vi.hoisted(() => ({ answer: undefined as 'skip' | 'review' | undefined, asked: 0 }));
vi.mock('../src/server/decisionModel', async (original) => ({
  ...(await original<typeof import('../src/server/decisionModel')>()),
  decideLeadReviewNeeded: async () => {
    gate.asked++;
    return gate.answer;
  },
}));

const reviews = (conv: Conversation) => conv.messages.filter((m) => m.review);
const reviewerCalls = () => calls.filter((c) => c.name === 'reviewer');
const recentOf = (prompt: string) => /<recent>\n([\s\S]*?)\n<\/recent>/.exec(prompt)![1]!;
const status = async (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { status?: number }) => e.status,
  );

afterEach(() => {
  gate.answer = undefined;
  gate.asked = 0;
});

describe('a lead review that failed', () => {
  it('is tried again on the same model when its model was overloaded, and shows once it answers', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    settings.setLimits({ turnRetries: 2 });
    fake.reviewFail = 'model overloaded';
    fake.reviewFailTimes = 1;
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(2);
    expect(reviewerCalls()[1]!.model).toBe(reviewerCalls()[0]!.model);
    // One card, ready: the retry is the same review.
    expect(reviews(conv)).toHaveLength(1);
    expect(reviews(conv)[0]!.review!.status).toBe('ready');
  });

  it('is left failed, with why, once the live limit of retries is used up', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    settings.setLimits({ turnRetries: 2 });
    fake.reviewFail = 'model overloaded';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const first = reviewerCalls().length;
    expect(first).toBe(3);
    expect(reviews(conv)[0]!.review).toMatchObject({ status: 'failed', error: 'model overloaded' });

    // No retries in Settings: once.
    settings.setLimits({ turnRetries: 0 });
    await orchestrator.send(conv.id, 'two');
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(first + 1);
  });

  it('is not tried again for a reply it could not read, nor for a failure no retry helps', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewReply = 'Looks fine to me.'; // not JSON
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(1);
    expect(reviews(conv)[0]!.review!.status).toBe('failed');

    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'two');
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(2);
  });

  it('is stopped by Stop while it waits to try again: its card stopped, no other try', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    settings.setLimits({ turnRetries: 2 });
    orchestrator.retryWaitMs = () => 60_000;
    fake.reviewFail = 'model overloaded';
    await orchestrator.send(conv.id, 'one');
    await vi.waitFor(() => expect(reviewerCalls()).toHaveLength(1));
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(1);
    expect(reviews(conv)[0]!.status).toBe('aborted');
  });

  it('is reviewed again from its card: the review alone, reading the same replies, its card replaced', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const failed = reviews(conv)[0]!;
    const turns = agentMessages(conv).length;

    fake.reviewFail = undefined;
    await orchestrator.reviewAgain(conv.id, failed.id);
    await finish(conv.id);
    // Nobody else spoke, no message of the user's was posted, and no pre-filter was asked.
    expect(agentMessages(conv)).toHaveLength(turns);
    expect(conv.messages.filter((m) => m.author.kind === 'user')).toHaveLength(1);
    expect(gate.asked).toBe(1);
    expect(reviews(conv)).toHaveLength(1);
    const again = reviews(conv)[0]!;
    expect(again.id).not.toBe(failed.id);
    expect(again.review!.status).toBe('ready');
    expect(again.usageQuestionId).toBe(failed.usageQuestionId);
    expect(recentOf(reviewerCalls().at(-1)!.prompt)).toContain('<message from="user">\none\n</message>');
    expect(conv.messages.at(-1)).toBe(again);
  });

  it('can be reviewed again with lead review turned off since', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    await orchestrator.setLeadReview(conv.id, false);
    fake.reviewFail = undefined;
    await orchestrator.reviewAgain(conv.id, reviews(conv)[0]!.id);
    await finish(conv.id);
    expect(reviews(conv)[0]!.review!.status).toBe('ready');
  });
});

describe('a lead review the decision model skipped', () => {
  it('leaves a card saying so, and the next review reads only what came after it', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    gate.answer = 'skip';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(0);
    const skipped = reviews(conv)[0]!;
    expect(skipped.status).toBe('done');
    expect(skipped.review).toMatchObject({ status: 'skipped' });
    expect(skipped.review!.replyIds).toEqual(agentMessages(conv).map((m) => m.id));
    expect(conv.messages.at(-1)).toBe(skipped);

    gate.answer = undefined;
    await orchestrator.send(conv.id, 'two');
    await finish(conv.id);
    const recent = recentOf(reviewerCalls()[0]!.prompt);
    expect(recent).toContain('<message from="user">\ntwo\n</message>');
    expect(recent).not.toContain('<message from="user">\none\n</message>');
  });

  it('is reviewed all the same from its card, whatever the pre-filter says', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    gate.answer = 'skip';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    await orchestrator.reviewAgain(conv.id, reviews(conv)[0]!.id);
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(1);
    expect(reviews(conv)).toHaveLength(1);
    expect(reviews(conv)[0]!.review!.status).toBe('ready');
  });
});

describe('reviewing again', () => {
  it('is refused for a ready review, for a card the chat went on from, while the team works and for no review', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    expect(await status(orchestrator.reviewAgain(conv.id, reviews(conv)[0]!.id))).toBe(409);
    expect(await status(orchestrator.reviewAgain(conv.id, agentMessages(conv)[0]!.id))).toBe(404);

    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'two');
    await finish(conv.id);
    const failed = reviews(conv).at(-1)!;
    fake.reviewFail = undefined;
    // The chat went on after it: a review of its own reads those replies.
    gate.answer = 'skip';
    await orchestrator.send(conv.id, 'three');
    await finish(conv.id);
    expect(await status(orchestrator.reviewAgain(conv.id, failed.id))).toBe(409);

    // While the team works: busy.
    fake.reviewGate = new Promise(() => {});
    gate.answer = undefined;
    await orchestrator.send(conv.id, 'four');
    const last = reviews(conv).at(-2)!;
    expect(await status(orchestrator.reviewAgain(conv.id, last.id))).toBe(409);
    orchestrator.stop(conv.id);
    await finish(conv.id);
  });
});

/*
 * Lead review that did not come back: a failure a retry helps tried again on the same model, within the live limit;
 * a review the decision model's pre-filter skipped, left as a card; and the user having either reviewed again from
 * its card (`reviewAgain()`), the review alone.
 *
 * The fake CLI, and what each test starts with, are in ./orchestrator-harness.ts.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TEAM_WORKTREE, type Conversation } from '../src/shared/types';
import {
  Store,
  agentMessages,
  calls,
  conversation,
  db,
  fake,
  finish,
  orchestrator,
  root,
  settings,
  textOf,
  withLang,
} from './orchestrator-harness';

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
const memberId = (conv: Conversation, name: string) => conv.agents.find((a) => a.name === name)!.id;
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

  it('counts what every try spent on its card, the ones that failed included', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    settings.setLimits({ turnRetries: 2 });
    fake.reviewFail = 'model overloaded';
    fake.reviewFailTimes = 2;
    fake.reviewFailCost = 0.01;
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    expect(reviewerCalls()).toHaveLength(3);
    // Two failed tries at 0.01 and the one that answered at 0.03.
    expect(reviews(conv)[0]!.meta!.costUsd).toBeCloseTo(0.05);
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

  it('is reviewed again from its card: the review alone, reading the same replies, on the same card', async () => {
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
    expect(again.id).toBe(failed.id);
    expect(again.review!.status).toBe('ready');
    expect(again.usageQuestionId).toBe(failed.usageQuestionId);
    expect(recentOf(reviewerCalls().at(-1)!.prompt)).toContain('<message from="user">\none\n</message>');
    expect(conv.messages.at(-1)).toBe(again);
    // Saved as it ended: a restart finds the new review, not the failed one.
    const saved = new Store(db).get(conv.id)!.messages.find((m) => m.id === failed.id)!;
    expect(saved.status).toBe('done');
    expect(saved.review!.status).toBe('ready');
    expect(saved.meta!.costUsd).toBe(again.meta!.costUsd);
  });

  it('changes nothing else of the chat: the members keep their sessions, and a result waiting to be applied applies', async () => {
    const conv = conversation({ mode: 'parallel', permission: 'edit', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    fake.reviewFail = undefined;
    await orchestrator.reviewAgain(conv.id, reviews(conv)[0]!.id);
    await finish(conv.id);
    expect(reviews(conv)[0]!.review!.status).toBe('ready');
    expect(
      Object.values(conv.worktrees)
        .flat()
        .some((w) => w.needsReset),
    ).toBe(false);
    await orchestrator.applyAgentWork(conv.id, memberId(conv, 'Bob'));
    // The members' next turns go on in their sessions.
    const before = calls.length;
    await orchestrator.send(conv.id, 'two');
    await finish(conv.id);
    for (const name of ['Alice', 'Bob']) {
      expect(calls.slice(before).find((c) => c.name === name)!.sessionId, name).toBeDefined();
    }
  });

  it('takes no folder: with another conversation writing in it, the review goes on and no note says the team moved', async () => {
    const first = conversation({ mode: 'roundtable', permission: 'edit', leadReview: true });
    const other = conversation({ mode: 'roundtable', permission: 'edit' });
    other.agents = [other.agents[0]!];
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(first.id, 'first');
    await finish(first.id);
    fake.reviewFail = undefined;
    const card = reviews(first)[0]!;
    // The other conversation takes the folder.
    let releaseOther!: () => void;
    fake.gate = new Promise((r) => (releaseOther = r));
    const before = calls.length;
    await orchestrator.send(other.id, 'other');
    await vi.waitFor(() => expect(calls).toHaveLength(before + 1));
    await withLang('en', () => orchestrator.reviewAgain(first.id, card.id));
    await finish(first.id);
    expect(first.messages.at(-1)).toBe(card);
    expect(card.review!.status).toBe('ready');
    expect(first.messages.some((m) => m.author.kind === 'system' && textOf(m).includes('is changing'))).toBe(false);
    expect(first.worktrees[TEAM_WORKTREE]).toBeUndefined();
    fake.gate = Promise.resolve();
    releaseOther();
    await finish(other.id);
  });

  it('stopped while it reviews again, leaves its card as it was, its reason and its button with it, and no other note', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    const notes = conv.messages.length;
    fake.reviewFail = undefined;
    fake.reviewGate = new Promise(() => {});
    await orchestrator.reviewAgain(conv.id, card.id);
    await vi.waitFor(() => expect(reviewerCalls()).toHaveLength(2));
    expect(card.review!.status).toBe('reviewing');
    orchestrator.stop(conv.id);
    await finish(conv.id);
    expect(conv.messages).toHaveLength(notes);
    expect(conv.messages.at(-1)).toBe(card);
    expect(card.status).toBe('done');
    expect(card.review).toMatchObject({ status: 'failed', error: 'the lead could not start' });
    // And it may be reviewed again.
    fake.reviewGate = Promise.resolve();
    await orchestrator.reviewAgain(conv.id, card.id);
    await finish(conv.id);
    expect(card.review!.status).toBe('ready');
  });

  it('stopped by lead review switched off, leaves its card as it was; and the saved chat has it so while it reviews', async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    fake.reviewFail = undefined;
    fake.reviewGate = new Promise(() => {});
    await orchestrator.reviewAgain(conv.id, card.id);
    await vi.waitFor(() => expect(reviewerCalls()).toHaveLength(2));
    // A server killed now finds the card as it was: its reviewing is never saved.
    const saved = new Store(db).get(conv.id)!.messages.find((m) => m.id === card.id)!;
    expect(saved.status).toBe('done');
    expect(saved.review).toMatchObject({ status: 'failed', error: 'the lead could not start' });
    orchestrator.setLeadReview(conv.id, false);
    await finish(conv.id);
    expect(card.status).toBe('done');
    expect(card.review).toMatchObject({ status: 'failed', error: 'the lead could not start' });
    // Saved once it stopped, with what it spent.
    const stopped = new Store(db).get(conv.id)!.messages.find((m) => m.id === card.id)!;
    expect(stopped.review!.status).toBe('failed');
    expect(stopped.meta!.durationMs).toBe(card.meta!.durationMs);
  });

  it('on a skipped card, stopped by a message sent, leaves it skipped with what it spent, and the message goes', async () => {
    gate.answer = 'skip';
    const conv = conversation({ mode: 'parallel', leadReview: true });
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    expect(card.review!.status).toBe('skipped');
    expect(card.meta).toBeUndefined();
    fake.reviewGate = new Promise(() => {});
    await orchestrator.reviewAgain(conv.id, card.id);
    await vi.waitFor(() => expect(reviewerCalls()).toHaveLength(1));
    await orchestrator.send(conv.id, 'two');
    await finish(conv.id);
    expect(card.status).toBe('done');
    expect(card.review!.status).toBe('skipped');
    expect(card.meta!.durationMs).toBeGreaterThanOrEqual(0);
    // The message's run answered, and its own review was skipped as well.
    expect(conv.messages.some((m) => m.author.kind === 'user' && textOf(m) === 'two')).toBe(true);
    expect(reviews(conv).at(-1)!.review!.status).toBe('skipped');
    expect(reviews(conv).at(-1)).not.toBe(card);
  });

  it("adds what it spends to what the card's earlier review spent", async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    fake.reviewFailCost = 0.01;
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    expect(card.meta!.costUsd).toBeCloseTo(0.01);
    const took = card.meta!.durationMs!;
    fake.reviewFail = undefined;
    await orchestrator.reviewAgain(conv.id, card.id);
    await finish(conv.id);
    expect(card.review!.status).toBe('ready');
    expect(card.meta!.costUsd).toBeCloseTo(0.04);
    expect(card.meta!.durationMs!).toBeGreaterThanOrEqual(took);
  });

  it('makes no repository in a working directory that is not one yet, and says nothing of it', async () => {
    const conv = conversation({ mode: 'roundtable', permission: 'edit', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    // The working directory changed since, to a folder that is no repository.
    const plain = join(root, `plain-${conv.id}`);
    mkdirSync(plain, { recursive: true });
    conv.settings.cwd = plain;
    fake.reviewFail = undefined;
    await orchestrator.reviewAgain(conv.id, card.id);
    await finish(conv.id);
    expect(conv.messages.at(-1)).toBe(card);
    expect(card.review!.status).toBe('ready');
    expect(existsSync(join(plain, '.git'))).toBe(false);
  });

  it('is offered in a chat with no team, as its lead member reviews alone', async () => {
    const conv = conversation({ mode: 'roundtable', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    conv.agents = [];
    conv.settings.autoTeam = false;
    fake.reviewFail = undefined;
    await orchestrator.reviewAgain(conv.id, card.id);
    await finish(conv.id);
    expect(card.review!.status).toBe('ready');
  });

  it("lets a message sent while it starts go first: the card stays, and the message's run reviews these replies too", async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    fake.reviewFail = undefined;
    const again = orchestrator.reviewAgain(conv.id, card.id);
    expect(await orchestrator.send(conv.id, 'two')).toEqual({ queued: true });
    await again;
    await finish(conv.id);
    // It joined no reply: a question of its own, starting a round.
    const two = conv.messages.find((m) => m.author.kind === 'user' && textOf(m) === 'two')!;
    expect(two.queued).toBeUndefined();
    // The review-only run left the card as it was; the message's run was reviewed, from the first question.
    expect(card.review!.status).toBe('failed');
    expect(reviewerCalls()).toHaveLength(2);
    const recent = recentOf(reviewerCalls()[1]!.prompt);
    expect(recent).toContain('<message from="user">\none\n</message>');
    expect(recent).toContain('<message from="user">\ntwo\n</message>');
    expect(reviews(conv).at(-1)!.review!.status).toBe('ready');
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
  });

  it("is refused while the chat is busy, waits for the user's answer or has a message queued, for the card that ends it", async () => {
    const conv = conversation({ mode: 'parallel', leadReview: true });
    fake.reviewFail = 'the lead could not start';
    await orchestrator.send(conv.id, 'one');
    await finish(conv.id);
    const card = reviews(conv)[0]!;
    expect(conv.messages.at(-1)).toBe(card);
    fake.reviewFail = undefined;
    // Reserved (a settings save, an apply): busy.
    await orchestrator.exclusive(conv.id, 'busy', async () => {
      expect(await status(orchestrator.reviewAgain(conv.id, card.id))).toBe(409);
    });
    conv.pause = { agentId: conv.agents[0]!.id, messageId: card.id } as unknown as Conversation['pause'];
    expect(await status(orchestrator.reviewAgain(conv.id, card.id))).toBe(409);
    delete conv.pause;
    conv.queue = [{ text: 'later' }] as unknown as Conversation['queue'];
    expect(await status(orchestrator.reviewAgain(conv.id, card.id))).toBe(409);
    delete conv.queue;
    // None of them ran anything: the card is as it was, and may be reviewed again now.
    expect(reviewerCalls()).toHaveLength(1);
    await orchestrator.reviewAgain(conv.id, card.id);
    await finish(conv.id);
    expect(card.review!.status).toBe('ready');
  });
});

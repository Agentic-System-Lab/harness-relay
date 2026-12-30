import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { devices, type Page } from '@playwright/test';
import type { Conversation, InboxSummary, SuggestionsView } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { finishedReply, openLeadPart, saveLead, send, settled, TURN_MS } from '../support/app';
import { chatWith, cli, logged } from '../support/clis';
import type { RelayServer } from '../support/relay';

/*
 * Suggestions to explore, the lead member's (Settings → Members → Lead member), on by default but off on the
 * end-to-end servers (RELAY_SUGGESTIONS=off, e2e/support/relay.ts) unless a test starts one as a new install has
 * it: the lead agent looks through what the user asked in their chats (and, when allowed, their own sessions with
 * Claude Code and Codex outside Harness Relay) and suggests topics to explore further, which wait in the
 * notification inbox. Explore opens a chat of its own on one; Not interested, with a reason, is kept and told
 * to later passes. The fake lead agent suggests one topic per chat or outside session it is given, from its
 * first message, and none it was told the user answered (`suggestReply` in e2e/fake-cli/lib/plan.cjs).
 */

const QUESTION = 'How do I speed up the CI build?';
const TOPIC = `More on “${QUESTION}”`;

/** Settings → Members → Lead member → Suggestions to explore, a folded row, opened. */
const leadSuggestions = (page: Page) => openLeadPart(page, 'Suggestions to explore');
const bell = (page: Page) => page.locator('.sidebar .brand').getByRole('button', { name: /^Notifications/ });
const inbox = (page: Page) => page.getByRole('dialog', { name: 'Notifications' });

/** A chat with Claude Code in which the user asked `question`, answered. */
async function askedChat(page: Page, relay: RelayServer, question: string): Promise<string> {
  const claude = cli('claude');
  const id = await chatWith(page, relay, claude);
  await send(page, question);
  await finishedReply(page, claude.name);
  await settled(relay, id);
  return id;
}

/** A chat with Claude Code made through the API, in which the user asked `question`, answered. */
async function askedThroughApi(relay: RelayServer, question: string): Promise<string> {
  const chat = await relay.api<Conversation>('/api/conversations', {
    method: 'POST',
    body: {
      title: 'Build',
      agents: [{ id: 'a', name: cli('claude').name, provider: 'claude', role: '' }],
      settings: { mode: 'roundtable', permission: 'read-only', cwd: relay.workDir },
      firstMessage: question,
    },
  });
  await settled(relay, chat.id, TURN_MS);
  return chat.id;
}

/** Look now through the API, and wait until the lead agent is done. */
async function lookNow(relay: RelayServer): Promise<SuggestionsView> {
  await relay.api('/api/suggestions/look', { method: 'POST', body: {} });
  let view: SuggestionsView | undefined;
  await expect.poll(async () => (view = await relay.api<SuggestionsView>('/api/suggestions')).looking, { timeout: TURN_MS }).toBe(false);
  return view!;
}

test.describe('suggestions to explore in a new install', () => {
  // As it is without RELAY_SUGGESTIONS=off: on until the user turns it off.
  test.use({ serverEnv: { RELAY_SUGGESTIONS: 'on' } });

  test("are on in the lead member's card; a suggestion waits in the inbox, Not interested with a reason is told to later passes, and off stays off", async ({
    page,
    relay,
  }) => {
    const id = await askedChat(page, relay, QUESTION);

    // Not in Labs any more.
    await page.goto(`${relay.base}/#/settings/labs`);
    await expect(page.locator('#settings-labs').getByRole('heading', { name: "How members use Harness Relay's tools" })).toBeVisible();
    await expect(page.locator('#settings-labs').getByRole('group', { name: 'Suggestions to explore' })).toHaveCount(0);
    await page.goto(`${relay.base}/#/settings/lead`);
    const part = await leadSuggestions(page);
    const enabled = part.getByRole('checkbox', { name: 'Suggest topics to explore from my chats' });
    // On with nothing turned on; it asks before exploring, and outside sessions are on by default.
    await expect(enabled).toBeChecked();
    await expect(part.getByRole('checkbox', { name: "Explore without asking, and tell me when it's done" })).not.toBeChecked();
    await expect(part.getByRole('checkbox', { name: /Also read my own sessions with these programs outside Harness Relay/ })).toBeChecked();

    await part.getByRole('button', { name: 'Look now' }).click();
    await expect(part.getByRole('status')).toContainText('1 chat, 1 suggestion', { timeout: TURN_MS });
    const card = part.getByRole('article', { name: TOPIC });
    await expect(card.getByRole('button', { name: 'Explore' })).toBeVisible();
    await expect(card).toContainText(`You asked “${QUESTION}”`);
    // Where it came from: the chat, by its title now (the lead member may have named it since).
    const title = (await relay.api<Conversation>(`/api/conversations/${id}`)).title;
    await expect(card).toContainText(`From: "${title}"`);

    // The bell counts waiting suggestions alongside unread notifications; opening the Suggestions tab marks it seen
    // (clearing `suggestions.unread` and switching the bell tone to calm `idle` if no unread notifications remain),
    // and declining it removes it from the bell count.
    const bellHas = async (unseenSuggestions: number, waitingSuggestions: number) => {
      const s = await relay.api<InboxSummary>('/api/notifications/summary');
      const total = (s.attentionCount ?? 0) + s.unread + waitingSuggestions;
      return (
        (s.suggestions?.unread ?? 0) === unseenSuggestions &&
        (s.suggestionsCount ?? 0) === waitingSuggestions &&
        (total > 0
          ? (await bell(page).locator('.inbox-badge').textContent()) === String(total)
          : (await bell(page).locator('.inbox-badge').count()) === 0)
      );
    };
    await expect.poll(() => bellHas(1, 1), { timeout: 15_000 }).toBe(true);
    await bell(page).click();
    const dialog = inbox(page);
    const suggestionsTab = dialog.getByRole('tab', { name: /Suggestions/ });
    await suggestionsTab.click();
    await expect(suggestionsTab).toHaveAttribute('aria-selected', 'true');
    const waiting = dialog.getByRole('article', { name: TOPIC });
    await expect(waiting.getByRole('button', { name: 'Explore' })).toBeVisible();
    await expect.poll(() => bellHas(0, 1), { timeout: 15_000 }).toBe(true);

    await waiting.getByRole('button', { name: 'Not interested' }).click();
    await waiting.getByLabel('Why not? (optional)').fill('I know CI caching well');
    await waiting.getByRole('button', { name: 'Mark not interested' }).click();
    await expect(dialog.getByRole('article')).toHaveCount(0);
    await expect.poll(() => bellHas(0, 0), { timeout: 15_000 }).toBe(true);
    await dialog.getByRole('button', { name: 'Close' }).click();

    // The lead member's card lists it with the user's reason; the next pass is told of it, and suggests nothing like it.
    await part.getByRole('tab', { name: 'Not interested 1' }).click();
    await expect(part.getByRole('article', { name: TOPIC })).toContainText('Why: I know CI caching well');
    await part.getByRole('button', { name: 'Look now' }).click();
    await expect(part.getByRole('status')).toContainText('0 suggestions', { timeout: TURN_MS });
    const told = await logged(relay, (e) => e.prompt?.includes('Reply with only this JSON object:\n{"suggestions"'));
    expect(told.at(-1)!.prompt).toContain(`<answer topic="${TOPIC}" choice="not interested" reason="I know CI caching well"/>`);
    expect((await relay.api<SuggestionsView>('/api/suggestions')).suggestions).toHaveLength(1);

    // Turned off and saved: kept after a reload, its answers still listed, and no look until it is on again.
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await saveLead(page);
    await page.reload();
    await leadSuggestions(page);
    await expect(enabled).not.toBeChecked();
    await expect(part.getByRole('button', { name: 'Look now' })).toBeDisabled();
    await expect(part.getByRole('tab', { name: 'Not interested 1' })).toBeVisible();
    expect((await relay.api<SuggestionsView>('/api/suggestions')).settings.enabled).toBe(false);

    // On a 320px phone the card holds its parts: the states' tabs (Not interested the longest) scroll sideways
    // rather than push it wider.
    await page.setViewportSize({ width: 320, height: 800 });
    await page.reload();
    await leadSuggestions(page);
    await expect(part.getByRole('tab', { name: 'Not interested 1' })).toBeVisible();
    expect(await page.locator('#settings-lead').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await part.getByRole('tablist').evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');
  });
});

test.describe('suggestions to explore', () => {
  test('Explore opens a chat of its own, read-only, in which the lead member builds a team for it', async ({ page, relay }) => {
    await askedThroughApi(relay, QUESTION);
    await relay.api('/api/suggestions/settings', { method: 'PUT', body: { enabled: true } });
    await lookNow(relay);
    await page.goto(`${relay.base}/#/`);
    await bell(page).click();
    await inbox(page)
      .getByRole('tab', { name: /Suggestions/ })
      .click();
    await inbox(page).getByRole('article', { name: TOPIC }).getByRole('button', { name: 'Explore' }).click();
    await expect(inbox(page)).toHaveCount(0);
    await expect(page).toHaveURL(/#\/c\//);
    const id = /#\/c\/([^/]+)/.exec(page.url())![1]!;
    await expect(page.locator('.msg-user').first()).toContainText(`Look further into: ${QUESTION}`);
    await expect(page.locator('.msg-system').filter({ hasText: 'so it suggested exploring it' })).toBeVisible();
    const chat = await settled(relay, id, TURN_MS);
    expect(chat.title).toBe(TOPIC);
    expect(chat.settings).toMatchObject({ permission: 'read-only', autoTeam: true, autoConfirm: true });
    expect(chat.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')).toBe(true);

    // The lead member's card: explored, with its chat.
    await page.goto(`${relay.base}/#/settings/lead`);
    const part = await leadSuggestions(page);
    await part.getByRole('tab', { name: 'Explored 1' }).click();
    await expect(part.getByRole('article', { name: TOPIC }).getByRole('link', { name: 'Open chat' })).toHaveAttribute('href', `#/c/${id}`);
  });

  test("with outside sessions allowed and Explore without asking on, a session of the user's own is explored at once", async ({
    page,
    relay,
  }) => {
    // The user's own Claude Code session, and one a program ran (as Harness Relay's runs are): only the first is read.
    const projects = join(relay.home, '.claude', 'projects', '-work-site');
    mkdirSync(projects, { recursive: true });
    const entry = (text: string, entrypoint: string) =>
      JSON.stringify({
        type: 'user',
        entrypoint,
        cwd: '/work/site',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: text },
      });
    writeFileSync(join(projects, 'mine.jsonl'), entry('Add a dark mode to my site', 'cli') + '\n');
    writeFileSync(join(projects, 'relay.jsonl'), entry('A run Harness Relay made', 'sdk-cli') + '\n');

    // Off on this server (RELAY_SUGGESTIONS=off) with none kept: opened, its row shows only its explanation and its
    // switch, which turns it on.
    await page.goto(`${relay.base}/#/settings/lead`);
    const part = await leadSuggestions(page);
    await expect(part.getByRole('button', { name: 'Look now' })).toHaveCount(0);
    await expect(part.getByRole('checkbox')).toHaveCount(1);
    await part.getByRole('checkbox', { name: 'Suggest topics to explore from my chats' }).click();
    await part.getByRole('checkbox', { name: "Explore without asking, and tell me when it's done" }).click();
    // Outside sessions are on by default; verify it is checked and lists the external folder.
    const outside = part.getByRole('checkbox', { name: /Also read my own sessions with these programs outside Harness Relay/ });
    await expect(outside).toBeChecked();
    await expect(part).toContainText(`Anthropic Claude Code: ${join(relay.home, '.claude', 'projects')}`);
    // Nothing applies until the card's Save: no look yet, as the row says.
    await expect(part.getByRole('button', { name: 'Look now' })).toBeDisabled();
    await expect(part.getByRole('status')).toHaveText('Save your changes first (Save, at the bottom of this card).');
    await saveLead(page);

    await part.getByRole('button', { name: 'Look now' }).click();
    await expect(part.getByRole('status')).toContainText('1 outside session, 1 suggestion', { timeout: TURN_MS });
    const view = await relay.api<SuggestionsView>('/api/suggestions');
    expect(view.suggestions).toHaveLength(1);
    const s = view.suggestions[0]!;
    expect(s).toMatchObject({
      topic: 'Outside: “Add a dark mode to my site”',
      state: 'explored',
      auto: true,
      sources: [{ kind: 'outside', cli: 'claude', project: '/work/site' }],
    });
    const chat = await settled(relay, s.conversationId!, TURN_MS);
    // A session outside Harness Relay names no folder of the user's chats: with no folder of its own to change,
    // it runs read-only, refusing whatever would need the user (in a chat's own folder, on Approve for me).
    expect(chat.settings).toMatchObject({ permission: 'read-only', approvals: 'deny' });

    // The sidebar has its chat; the inbox shows it explored, with its chat.
    await expect(page.locator('.sidebar').getByText('Outside: “Add a dark mode to my site”')).toBeVisible();
    await bell(page).click();
    await inbox(page)
      .getByRole('tab', { name: /Suggestions/ })
      .click();
    const card = inbox(page).getByRole('article', { name: s.topic });
    await expect(card).toContainText('Explored for you');
    await expect(card).toContainText('From: Anthropic Claude Code (site)');
    await card.getByRole('link', { name: 'Open chat' }).click();
    await expect(page).toHaveURL(new RegExp(`#/c/${s.conversationId}$`));
    expect((await relay.api<Conversation>(`/api/conversations/${s.conversationId}`)).title).toBe(s.topic);
  });
});

test.describe('suggestions to explore on a phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport: { ...viewport, width: 360 }, userAgent, deviceScaleFactor, isMobile, hasTouch });

  test("the inbox's card fits the screen, its buttons a finger's height", async ({ page, relay, browserName }) => {
    test.skip(browserName === 'firefox', 'no mobile emulation in Firefox');
    await askedThroughApi(relay, QUESTION);
    await relay.api('/api/suggestions/settings', { method: 'PUT', body: { enabled: true } });
    await lookNow(relay);
    await page.goto(`${relay.base}/#/inbox`);
    // The link opens the inbox over the start page.
    await inbox(page)
      .getByRole('tab', { name: /Suggestions/ })
      .click();
    const card = inbox(page).getByRole('article', { name: TOPIC });
    await expect(card).toBeVisible();
    await expect(page).toHaveURL(/#\/$/);
    for (const name of ['Explore', 'Not interested']) {
      const box = (await card.getByRole('button', { name }).boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(sideways).toBeLessThanOrEqual(0);
    const fits = await card.evaluate((el) => el.scrollWidth <= el.clientWidth);
    expect(fits).toBe(true);
  });
});

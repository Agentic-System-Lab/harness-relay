import type { ConversationGroup } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { expect, test } from '../fixtures';
import { chooseToCreate, finishedReply, newProjectPage, openTeamChat, replies, send, settled, TURN_MS } from '../support/app';

/** Selects the first occurrence of `needle` inside `container` using the browser Selection API. */
async function selectTextIn(locator: ReturnType<import('@playwright/test').Page['locator']>, needle: string) {
  await locator.evaluate((el, text) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const idx = (n as Text).data.indexOf(text);
      if (idx < 0) continue;
      const range = document.createRange();
      range.setStart(n, idx);
      range.setEnd(n, idx + text.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return;
    }
    throw new Error(`Could not find text "${text}" to select`);
  }, needle);
}

test.describe('accessible technical communication (Phase 1 & Phase 2)', () => {
  test('Settings → Lead member → Technical explanation depth saves, persists across reload, and is searchable', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/lead`);
    const search = page.getByRole('searchbox');
    await search.fill('plain language');
    const hit = page.locator('.settings-search-results').getByRole('link', { name: new RegExp(en.techDepth.title) });
    await expect(hit).toBeVisible();
    await hit.click();

    const row = page.locator('#settings-lead-tech-depth');
    await expect(row).toBeVisible();
    await expect(row.getByRole('radio', { name: new RegExp(en.techDepth.options.plain.label) })).toBeChecked();
    const technicalRadio = row.getByRole('radio', { name: new RegExp(en.techDepth.options.technical.label) });
    const leadCard = page.locator('#settings-lead');
    await expect(leadCard.getByRole('button', { name: en.common.save, exact: true })).toHaveCount(0);
    await technicalRadio.check();
    await expect(leadCard.getByText(en.common.saved)).toBeVisible();

    await page.reload();
    await page.locator('#settings-lead-tech-depth > summary').click();
    await expect(
      page.locator('#settings-lead-tech-depth').getByRole('radio', { name: new RegExp(en.techDepth.options.technical.label) }),
    ).toBeChecked();
  });

  test('one-click plain-language explain on highlighted text, waiting question delegation, and relay-ui recommended delegation work across viewports', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 3);
    const id = await openTeamChat(
      page,
      relay,
      [{ name: 'Claude', provider: 'claude' }],
      { mode: 'roundtable', techDepth: 'plain' },
      'Tech help',
    );

    // 1. Waiting plain-text question: "Explain plainly" opens side panel & auto-sends; "Let the team decide" resumes the team.
    await send(page, 'Should we use PostgreSQL or SQLite with WAL? e2e:ask');
    await finishedReply(page, 'Claude');
    await settled(relay, id);

    const askCard = page.locator('.ask-card').first();
    await expect(askCard).toBeVisible();
    await expect(askCard.getByRole('button', { name: en.message.askDelegate })).toBeVisible();
    await expect(askCard.getByRole('button', { name: en.message.askExplain })).toBeVisible();

    // Check responsive zero-overflow on 320px, 390px, 768px, 1280px.
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow, `overflow at ${width}px`).toBe(false);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // One-click "Explain plainly" on text selection opens private side follow-up and auto-sends without mutating main chat.
    // Also verify the 2-button floating pill never clips its right-hand "Explain plainly" button on a 320px phone viewport.
    const firstReply = replies(page, 'Claude').first();
    await page.setViewportSize({ width: 320, height: 740 });
    await selectTextIn(firstReply.locator('.markdown').first(), 'SQLite');
    const bar = page.locator('.selection-follow-up-bar');
    const explainBtn = page.locator('.selection-explain-trigger');
    await expect(explainBtn).toBeVisible();
    const [barBox, explainBox] = await Promise.all([bar.boundingBox(), explainBtn.boundingBox()]);
    expect(barBox).not.toBeNull();
    expect(explainBox).not.toBeNull();
    expect(barBox!.x).toBeGreaterThanOrEqual(0);
    expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(320.5);
    expect(explainBox!.x + explainBox!.width).toBeLessThanOrEqual(barBox!.x + barBox!.width + 1);

    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(bar).toBeHidden();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await selectTextIn(firstReply.locator('.markdown').first(), 'SQLite');
    await expect(explainBtn).toBeVisible();
    await explainBtn.click();

    const sidePanel = page.getByRole('region', { name: 'Follow up with @Claude' });
    await expect(sidePanel).toBeVisible();
    await expect(sidePanel.locator('.side-follow-up-quote')).toContainText('SQLite');
    await expect(sidePanel.locator('.side-follow-up-msg.user')).toHaveCount(1);
    await expect(sidePanel.locator('.side-follow-up-msg.agent')).toHaveCount(1, { timeout: TURN_MS });
    await expect(sidePanel.locator('.side-follow-up-msg.agent .typing')).toHaveCount(0);
    await sidePanel.getByRole('button', { name: 'Close' }).click();
    await expect(sidePanel).toBeHidden();

    // Main chat still has only 1 user message.
    await expect(page.locator('.msg-user')).toHaveCount(1);

    // Click "Let the team decide" on the waiting ask card -> sends delegated message and resumes.
    await askCard.getByRole('button', { name: en.message.askDelegate }).click();
    await expect(page.locator('.msg-user')).toHaveCount(2);
    await expect(page.locator('.msg-user').last()).toContainText('recommended defaults');
    await expect(replies(page, 'Claude')).toHaveCount(2, { timeout: TURN_MS });
    await settled(relay, id);

    // 2. Waiting relay-ui decision card: one-click "Let the team decide (use recommended)" submits recommended option.
    await send(page, 'Help me pick storage e2e:uidecide');
    await expect(replies(page, 'Claude')).toHaveCount(3, { timeout: TURN_MS });
    await settled(relay, id);

    const uiCard = page.locator('.ui-card-waiting').first();
    await expect(uiCard).toBeVisible();
    const delegateUiBtn = uiCard.getByRole('button', { name: en.generativeUi.delegateButton });
    await expect(delegateUiBtn).toBeVisible();
    await expect(uiCard.getByRole('button', { name: en.generativeUi.explainButton })).toBeVisible();
    await delegateUiBtn.click();

    await expect(page.locator('.ui-card-answered')).toHaveCount(1, { timeout: TURN_MS });
    await expect(page.locator('.msg-user').last()).toContainText('Keep on this computer');
    await settled(relay, id);
  });

  test('Project discovery offers "Leave technical details to the team" and PlanCard shows collapsible techDefaults plus one-click question explanation', async ({
    page,
    relay,
  }) => {
    test.setTimeout(TURN_MS * 3);
    await chooseToCreate(page, 'New project');
    const form = newProjectPage(page);
    await form.getByRole('textbox', { name: en.taskGroup.nameLabel }).fill('Plain game');
    await form.getByRole('textbox', { name: en.taskGroup.goalLabel }).fill('Build a simple puzzle game e2e:planquestions');
    const more = form.locator('details.chat-options.more-settings');
    await more.locator('> summary').click();
    await more.getByLabel(en.techDepth.title).selectOption('plain');
    await form.getByRole('button', { name: en.taskGroup.create }).click();

    await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
    await finishedReply(page, 'Lead member');

    // Discovery bar offers one-click "Leave technical details to the team" while awaiting user's answer.
    const bar = page.getByRole('region', { name: en.taskGroup.discovery.barLabel });
    const delegateBtn = bar.getByRole('button', { name: en.taskGroup.discovery.delegateTech });
    await expect(delegateBtn).toBeVisible();
    await delegateBtn.click();
    await expect(replies(page, 'Lead member')).toHaveCount(2, { timeout: TURN_MS });

    // Now trigger a draft plan directly to test PlanCard's collapsible techDefaults and per-question "Explain plainly".
    const group = (await relay.api<ConversationGroup[]>('/api/groups')).find((g) => g.name === 'Plain game')!;
    expect(group.task?.techDepth).toBe('plain');
    await relay.api(`/api/groups/${group.id}/task/plan`, { method: 'POST', body: { mode: 'review' } });
    await page.goto(`${relay.base}/#/task/${group.id}`);

    const planCard = page.locator('.task-plan');
    await expect(planCard).toBeVisible({ timeout: TURN_MS });
    const techDefaults = planCard.locator('details.task-plan-tech-defaults');
    await expect(techDefaults).toBeVisible();
    // Collapsed by default in plain depth!
    await expect(techDefaults).not.toHaveAttribute('open', '');
    await techDefaults.locator('> summary').click();
    await expect(techDefaults).toContainText('local browser storage');

    // Each open question has a one-click "Explain plainly" button that opens Ask-the-Project with a read-only explanation.
    const firstExplainBtn = planCard.locator('.task-plan-explain-btn').first();
    await expect(firstExplainBtn).toBeVisible();

    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 740 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow, `plan overflow at ${width}px`).toBe(false);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    await firstExplainBtn.click();
    const askPanel = page.locator('.side-follow-up-panel');
    await expect(askPanel).toBeVisible({ timeout: TURN_MS });
    await expect(askPanel).toContainText('custom board sizes');
  });
});

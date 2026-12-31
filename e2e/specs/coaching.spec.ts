import { expect, test } from '../fixtures';
import { PROVIDERS } from '../../src/shared/types';

test('AI collaboration coaching: 4-stage card, mindset tour, New chat playbooks, settings toggle, Ask lead starter, and responsive viewports', async ({
  page,
  relay,
}) => {
  // 1. Home page shows the 4-stage AI collaboration milestone card
  await page.goto(`${relay.base}/#/`);
  const card = page.locator('.coaching-card');
  await expect(card).toBeVisible();
  await expect(card.locator('.coaching-card-progress')).toContainText('0 / 4');
  await expect(card.locator('.coaching-stage')).toHaveCount(4);

  // Check zero horizontal overflow on Home across 320 / 390 / 768 / 1280px
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on Home`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // 2. "Mindset guide" links directly to the corresponding site docs page, and Guided tour
  //    supports Previous / Next navigation plus "Try a workflow" returning to Home's CoachingCard.
  const mindsetDocLink = card.getByRole('link', { name: 'Mindset guide' });
  await expect(mindsetDocLink).toHaveAttribute('href', /\/docs\/ai-collaboration\/#mindset-shift$/);
  await expect(mindsetDocLink).toHaveAttribute('target', '_blank');

  // Open Guided tour from Settings header to verify the mindset topic & Previous/Next
  await page.goto(`${relay.base}/#/settings`);
  await page.locator('#settings-tour').click();
  await page
    .locator('.tour-list')
    .getByRole('button', { name: /Work like an AI lead/ })
    .click();
  await expect(page.locator('#tour-topic-title')).toHaveText('Work like an AI lead');
  await page.locator('.tour-milestones summary').click();
  await expect(page.locator('.tour-milestones-list li')).toHaveCount(4);

  // Previous / Next buttons navigate smoothly between topics
  await page.locator('.tour-foot').getByRole('button', { name: 'Previous' }).click();
  await expect(page.locator('#tour-topic-title')).toHaveText('Apps & scenario kits');
  await page.locator('.tour-foot').getByRole('button', { name: 'Next' }).click();
  await expect(page.locator('#tour-topic-title')).toHaveText('Work like an AI lead');

  // Clicking "Try a workflow" closes the tour, navigates to Home, and shows the 4-stage CoachingCard
  // without duplicating a second playbook card above it
  await page.locator('.tour-foot').getByRole('link', { name: 'Try a workflow' }).click();
  await expect(page.locator('.tour')).toBeHidden();
  await expect(page).toHaveURL(/#\/?$/);
  await expect(card).toBeVisible();
  await expect(page.locator('.home-workflows')).toHaveCount(0);

  // 3. Clicking Stage 4 ("Start a project") pre-fills New project with a starter name and goal
  await card.locator('.coaching-stage').nth(3).getByRole('button', { name: 'Start a project' }).click();
  await expect(page).toHaveURL(/#\/new-project$/);
  await expect(page.locator('.new-project-fields input').first()).toHaveValue(/Team launch plan/i);
  await expect(page.locator('textarea').first()).toHaveValue(/Split the work into clear tasks/i);

  // Return to Home and click the first stage action -> launches New chat pre-filled with the Brief + team review playbook
  await page.goto(`${relay.base}/#/`);
  await card.locator('.coaching-stage').first().getByRole('button', { name: 'Try a brief' }).click();
  await expect(page.locator('#first-question')).toBeVisible();
  await expect(page.locator('#first-question')).toHaveValue(/one-page summary/i);

  // Clearing the input reveals the 4 workflow playbooks strip (starting with Help me frame this)
  await page.locator('#first-question').fill('');
  await expect(page.locator('.coaching-playbooks')).toBeVisible();
  await expect(page.locator('.coaching-playbook-btn')).toHaveCount(4);
  await page.locator('.coaching-playbook-btn').first().click();
  await expect(page.locator('#first-question')).toHaveValue(/ask me 2–3 quick questions/i);

  // Responsive overflow check on New chat across 320 / 390 / 768 / 1280px
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `horizontal overflow at ${width}px on New chat`).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // 4. Ask Lead panel includes the personal collaboration coaching starter
  await page
    .getByRole('button', { name: /Ask the lead member/i })
    .first()
    .click();
  await expect(page.locator('.lead-ask-starter', { hasText: 'more done with less effort' })).toBeVisible();

  // 5. Turning off Collaboration coaching in Settings → Members → Lead member hides the Home card & playbooks
  await page.goto(`${relay.base}/#/settings/lead`);
  const coachingRow = page.locator('#settings-lead-coaching');
  await expect(coachingRow).toBeVisible();
  await coachingRow.locator('summary').click();
  const checkbox = coachingRow.locator('input[type="checkbox"]');
  await expect(checkbox).toBeChecked();
  await checkbox.uncheck();
  await page.locator('#settings-lead button.primary').click();
  await expect(page.locator('#settings-lead .saved-note')).toBeVisible();

  await page.goto(`${relay.base}/#/`);
  await expect(page.locator('.coaching-card')).toBeHidden();

  await page.goto(`${relay.base}/#/new`);
  await expect(page.locator('.coaching-playbooks')).toBeHidden();
});

test.describe('first-run spotlight guide (no member connected yet)', () => {
  test.use({ tour: true, spotlight: true, missingClis: [...PROVIDERS], openBackend: false });

  test('spotlights Add your first member on Home, blocks outside clicks, and advances to Settings connect panel', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/`);
    const spotlight = page.locator('.spotlight-root[data-spotlight-step="home-add-member"]');
    await expect(spotlight).toBeVisible();
    await expect(spotlight.locator('.spotlight-ring')).toBeVisible();
    await expect(spotlight.locator('.spotlight-popover')).toContainText('Step 1 of 3');

    // Clicking the surrounding dark scrim cannot open sidebar or navigate away
    await spotlight
      .locator('.spotlight-scrim')
      .first()
      .click({ position: { x: 10, y: 10 }, force: true });
    await expect(page).toHaveURL(/#\/?$/);

    // Zero horizontal overflow across 320 / 390 / 768 / 1280px
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `spotlight overflow at ${width}px on Home`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Clicking the illuminated Add your first member button advances into Settings connect spotlight
    await page.locator('.home-start').click();
    await expect(page.locator('.spotlight-root[data-spotlight-step="settings-connect-member"]')).toBeVisible();
    await expect(page.locator('#settings-overview')).toBeVisible();
    // Next step button is disabled while 0 members are ready
    await expect(page.locator('.spotlight-next-step')).toBeDisabled();

    // Navigating to a specific member card (#settings-claude) moves the spotlight cutout onto that card
    // and shows "Connect another member" link back to overview
    await page.goto(`${relay.base}/#/settings/claude`);
    await expect(page.locator('.spotlight-root[data-spotlight-step="settings-connect-member"]')).toBeVisible();
    await expect(page.locator('#settings-claude')).toBeVisible();
    await expect(page.locator('.spotlight-popover a', { hasText: 'Connect another member' })).toBeVisible();

    // Pressing Escape dismisses the spotlight cleanly and persists across reload
    await page.keyboard.press('Escape');
    await expect(page.locator('.spotlight-root')).toBeHidden();
    await page.reload();
    await expect(page.locator('.spotlight-root')).toBeHidden();
  });
});

test.describe('first-run spotlight guide (member ready -> first new chat)', () => {
  test.use({ tour: true, spotlight: true });

  test('stays on Settings connect step so multiple members can be connected, then advances on Next step click', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/overview`);
    const connectSpot = page.locator('.spotlight-root[data-spotlight-step="settings-connect-member"]');
    await expect(connectSpot).toBeVisible();
    await expect(connectSpot.locator('.spotlight-ready-count')).toContainText(/ready/i);
    const nextBtn = connectSpot.locator('.spotlight-next-step');
    await expect(nextBtn).toBeEnabled();

    // Clicking Next step advances to Step 2 (illuminating Start a new chat)
    await nextBtn.click();
    await expect(page.locator('.spotlight-root[data-spotlight-step="settings-start-chat"]')).toBeVisible();
    await expect(page.locator('.spotlight-popover')).toContainText('Step 2 of 3');
  });

  test('spotlights Try a question on Home -> New chat form, pauses for dialogs, and unlocks once the first chat is sent', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/`);
    const homeSpot = page.locator('.spotlight-root[data-spotlight-step="home-start-chat"]');
    await expect(homeSpot).toBeVisible();
    await expect(homeSpot.locator('.spotlight-popover')).toContainText('Step 2 of 3');

    // Click the illuminated Try a question CTA to enter Step 3 on New chat
    await page.locator('.home-start').click();
    const newSpot = page.locator('.spotlight-root[data-spotlight-step="new-chat-ask"]');
    await expect(newSpot).toBeVisible();
    await expect(newSpot.locator('.spotlight-popover')).toContainText('Step 3 of 3');

    // Responsive check on Step 3 spotlight
    for (const width of [320, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 800 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `spotlight overflow at ${width}px on New chat`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // Type and submit inside the illuminated New chat card -> unlocks spotlight
    await page.locator('#first-question').fill('Say hello from my first spotlight-guided chat');
    await page.getByRole('button', { name: 'Send question' }).click();
    await expect(page).toHaveURL(/#\/c\//);
    await expect(page.locator('.spotlight-root')).toBeHidden();
  });

  test('clicking Skip guide hides spotlight, persists across reload, and reveals the Home coaching card', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/`);
    const homeSpot = page.locator('.spotlight-root[data-spotlight-step="home-start-chat"]');
    await expect(homeSpot).toBeVisible();

    await homeSpot.locator('.spotlight-skip').click();
    await expect(page.locator('.spotlight-root')).toBeHidden();
    await expect(page.locator('.coaching-card')).toBeVisible();

    await page.reload();
    await expect(page.locator('.spotlight-root')).toBeHidden();
    await expect(page.locator('.coaching-card')).toBeVisible();
  });
});

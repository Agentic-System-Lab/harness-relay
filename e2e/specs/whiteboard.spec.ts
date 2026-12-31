import { expect, test } from '../fixtures';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { chooseChatAction, openNewChat, TURN_MS } from '../support/app';

/*
 * Hierarchical Workflow Whiteboard (Blueprint Canvas) E2E:
 * 1. Open Whiteboard in a chat, create the multi-stage starter blueprint (hollow + solid + 3 actors),
 *    navigate nested layers via the page tree switcher & breadcrumbs, archive/restore a page,
 *    flip a hollow node solid in the inspector, lock as hollow blueprint, compare Diff view,
 *    add anchored comments and dispatch them to the chat, and verify zero horizontal overflow across
 *    320px / 390px / 768px / 1280px viewports.
 * 2. Convert whiteboard to a Project, verify inline Project Whiteboard on #/task/<id>,
 *    and generate a proposed ProjectPlan directly from the blueprint stages (in zh-TW).
 */

test('whiteboard lifecycle: multi-layer tree, hollow-to-solid flip, blueprint lock, diff, comments dispatch, and responsive layout', async ({
  page,
}) => {
  test.setTimeout(TURN_MS * 3);

  await openNewChat(page);
  await page.locator('#first-question').fill('Design our agent pipeline');
  await page.getByRole('button', { name: en.newChat.sendQuestion }).click();
  await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
  await expect(page.locator('.msg-agent').first()).toBeVisible({ timeout: TURN_MS });

  // Open Whiteboard side panel from the chat header ⋯ menu
  await chooseChatAction(page, en.whiteboard.button);
  const panel = page.getByTestId('whiteboard-panel');
  await expect(panel).toBeVisible();

  // Create sample 7-stage blueprint with nested child layers
  await panel.getByRole('button', { name: en.whiteboard.createStarter }).click();
  await expect(panel.locator('[data-wb-node="n_10"]')).toBeVisible();
  await expect(panel.locator('[data-wb-node="n_10"]')).toHaveAttribute('data-wb-fill', 'hollow');
  await expect(panel.locator('[data-wb-node="n_1"]')).toHaveAttribute('data-wb-fill', 'solid');

  // Open hierarchical page tree switcher and drill down into child layer "④ Select"
  await panel.getByTestId('wb-page-switcher').click();
  const tree = panel.getByTestId('wb-page-tree');
  await expect(tree).toBeVisible();
  await tree.locator('.wb-tree-row', { hasText: '④ Select' }).click();
  await expect(panel.locator('[data-wb-node="sn_1"]')).toBeVisible();
  // Breadcrumb navigates back to Overview
  await panel.locator('.wb-breadcrumbs button').first().click();
  await expect(panel.locator('[data-wb-node="n_10"]')).toBeVisible();

  // Flip hollow node n_10 -> solid in Node Inspector
  await panel.locator('[data-wb-node="n_10"]').click();
  const inspector = panel.getByTestId('wb-node-inspector');
  await expect(inspector).toBeVisible();
  await inspector.getByRole('button', { name: en.whiteboard.statuses.done }).click();
  await expect(panel.locator('[data-wb-node="n_10"]')).toHaveAttribute('data-wb-fill', 'solid');
  await page.keyboard.press('Escape');

  // Lock as hollow blueprint (V2), then flip n_10 solid again and open Diff view!
  page.once('dialog', (d) => d.accept());
  await panel.getByRole('button', { name: en.whiteboard.lockBlueprint }).click();
  await expect(panel.locator('.wb-version-pill')).toContainText('V2');
  await expect(panel.locator('[data-wb-node="n_10"]')).toHaveAttribute('data-wb-fill', 'hollow');

  await panel.locator('[data-wb-node="n_10"]').click();
  await panel.getByTestId('wb-node-inspector').getByRole('button', { name: en.whiteboard.statuses.done }).click();
  await page.keyboard.press('Escape');

  await panel.getByRole('button', { name: en.whiteboard.diffLabel }).click();
  await panel.getByRole('button', { name: /V2/ }).click();
  await expect(panel.getByTestId('wb-diff-bar')).toBeVisible();
  await expect(panel.getByTestId('wb-diff-bar')).toContainText('Solidified 1');
  await panel.getByRole('button', { name: en.whiteboard.diffOff }).click();

  // Add anchored comment and dispatch to chat
  await panel.getByTestId('wb-comments-fab').click();
  const drawer = panel.getByTestId('wb-comments-drawer');
  await expect(drawer).toBeVisible();
  await drawer.locator('textarea').fill('Add retry threshold to Gate stage');
  await drawer.getByRole('button', { name: en.whiteboard.commentAdd }).click();
  await expect(drawer).toContainText('Add retry threshold to Gate stage');

  await drawer.getByTestId('wb-send-comments').click();
  await expect(page.locator('.msg-user').last()).toContainText('Add retry threshold to Gate stage', { timeout: TURN_MS });

  // Close comments drawer and check responsive layout across 320px / 390px / 768px / 1280px (zero page horizontal overflow)
  await page.keyboard.press('Escape');
  for (const vp of [
    { width: 320, height: 640 },
    { width: 390, height: 844 },
    { width: 768, height: 1024 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(vp);
    await expect(panel).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, `page horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(1);
  }
});

test.describe('zh-TW whiteboard to project plan flow', () => {
  test.use({ lang: 'zh-TW' });

  test('converts chat whiteboard to project and generates proposed tasks from blueprint', async ({ page }) => {
    test.setTimeout(TURN_MS * 3);
    await page.getByRole('button', { name: zhTW.sidebar.newChat }).first().click();
    await page.locator('#first-question').fill('設計影片全流程');
    await page.getByRole('button', { name: zhTW.newChat.sendQuestion }).click();
    await expect(page).toHaveURL(/#\/c\/[^/]+$/, { timeout: TURN_MS });
    await expect(page.locator('.msg-agent').first()).toBeVisible({ timeout: TURN_MS });

    await chooseChatAction(page, zhTW.whiteboard.button);
    const panel = page.getByTestId('whiteboard-panel');
    await panel.getByRole('button', { name: zhTW.whiteboard.createStarter }).click();
    await expect(panel.locator('[data-wb-node="n_10"]')).toBeVisible();

    // Convert conversation whiteboard -> Project
    await panel.getByRole('button', { name: zhTW.whiteboard.toProject }).click();
    await expect(page).toHaveURL(/#\/task\/[^/]+$/, { timeout: TURN_MS });

    // Inline Project Whiteboard is visible with the cloned blueprint
    const projectWb = page.getByTestId('whiteboard-panel');
    await expect(projectWb).toBeVisible();
    await expect(projectWb.locator('[data-wb-node="n_10"]')).toBeVisible();

    // Generate proposed ProjectPlan directly from blueprint stages
    await projectWb.getByRole('button', { name: zhTW.whiteboard.planFromBlueprint }).click();
    await expect(page.locator('.task-plan')).toBeVisible({ timeout: TURN_MS });
    await expect(page.locator('.task-plan')).toContainText('① 雷達');
    await expect(page.locator('.task-plan')).toContainText('② 門檻');
  });
});

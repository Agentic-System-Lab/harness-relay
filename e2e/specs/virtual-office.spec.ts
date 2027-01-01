import type { ConversationGroup } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { openChatActions, openTeamChat, replies, send, settled } from '../support/app';
import { withClis } from '../support/clis';

/*
 * 2.5D Hand-Drawn Isometric Agent Virtual Office:
 * - Unified HQ space (`#/office`) containing Project Suites, Group Wings, standalone rooms, and Break Lounge
 * - Exact subset views: Project Suite (`#/office/project/:id` + embedded TaskBoard tab), Group Wing (`#/office/group/:id`),
 *   and Conversation Studio (`#/office/chat/:id` + inline live theater inside ChatView)
 * - Character consistency: clicking a mascot sprite opens MemberProfileModal
 * - Responsive zero-overflow layout across Desktop (1280px), Tablet (820px), and Mobile (360px / 320px), light & dark
 */

withClis('codex', 'grok');

test.describe('Agent Virtual Office (2.5D Isometric Studio)', () => {
  test('renders unified HQ, drills into project/group/conversation subsets, embeds in ChatView & TaskBoard, and passes responsive checks', async ({
    page,
    relay,
  }) => {
    const projectChatId = await openTeamChat(
      page,
      relay,
      [
        { name: 'Architect', provider: 'codex', role: 'System Architect designing APIs' },
        { name: 'Builder', provider: 'claude', role: 'Implementation Engineer building features' },
      ],
      { mode: 'relay', rounds: 1 },
    );
    await send(page, 'Draft the virtual office floorplan.');
    await settled(relay, projectChatId);
    await expect(replies(page, 'Architect').first()).toBeVisible();

    // 1. Toggle inline Conversation Virtual Office right inside ChatView!
    const chatActions = await openChatActions(page);
    const officeAction = chatActions.locator('.office-head-button');
    await expect(officeAction).toBeVisible();
    await officeAction.click();
    const inlinePanel = page.locator('.vo-inline-panel');
    await expect(inlinePanel).toBeVisible();
    await expect(inlinePanel.locator('.vo-agent-node')).toHaveCount(2);

    // Clicking a mascot inside the virtual office opens the matching MemberProfileModal.
    await inlinePanel.locator('.vo-agent-node').first().click();
    const profileDialog = page.locator('.member-profile-dialog');
    await expect(profileDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(profileDialog).toBeHidden();

    // 2. Seed a Project, a plain Group, a grouped conversation, and a standalone conversation via relay.api.
    const projGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Launch Studio' } });
    await relay.api(`/api/groups/${encodeURIComponent(projGroup.id)}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Ship 2.5D virtual office' },
    });
    await relay.api(`/api/conversations/${encodeURIComponent(projectChatId)}/group`, {
      method: 'PUT',
      body: { groupId: projGroup.id, confirmTask: true },
    });

    const plainGroup = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Design Crit' } });
    const groupedChatId = await openTeamChat(
      page,
      relay,
      [{ name: 'Designer', provider: 'grok', role: 'Visual Designer crafting illustrations' }],
      { mode: 'roundtable', rounds: 1 },
    );
    await relay.api(`/api/conversations/${encodeURIComponent(groupedChatId)}/group`, {
      method: 'PUT',
      body: { groupId: plainGroup.id },
    });

    // Standalone chat (no groupId)
    await openTeamChat(page, relay, [{ name: 'Writer', provider: 'claude', role: 'Editorial writer drafting release notes' }], {
      mode: 'roundtable',
      rounds: 1,
    });

    // 3. Open Unified HQ via the Virtual Office icon button beside the sidebar collapse button.
    await page.locator('.sidebar-office-btn').click();
    await expect(page).toHaveURL(/#\/office$/);
    await expect(page.locator('.vo-page h1')).toBeVisible();
    await expect(page.locator('.vo-macro-space')).toHaveCount(3);
    await expect(page.locator('.vo-room-group')).toHaveCount(3);

    // Select a room via its topmost room nameplate to verify Inspector drawer + drill into single conversation subset.
    await page.locator('.vo-room-plate').first().click();
    const inspector = page.locator('.vo-inspector');
    await expect(inspector).toBeVisible();
    await inspector.getByRole('button', { name: /Focus this room|只看這間對話室/ }).click();
    await expect(page).toHaveURL(/#\/office\/chat\//);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);

    // Drill up via breadcrumb to All HQ, then verify Project Suite & Group Wing subsets.
    await page.locator('.vo-breadcrumbs .vo-crumb').first().click();
    await expect(page).toHaveURL(/#\/office$/);

    await page.goto(`${relay.base}/#/office/project/${encodeURIComponent(projGroup.id)}`);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);

    await page.goto(`${relay.base}/#/office/group/${encodeURIComponent(plainGroup.id)}`);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);

    // 4. Verify Project Board embedded Office tab (`TaskBoard`).
    await page.goto(`${relay.base}/#/task/${encodeURIComponent(projGroup.id)}`);
    const officeTab = page.locator('.task-views [role="radio"]', { hasText: /Office|辦公室/ });
    await expect(officeTab).toBeVisible();
    await officeTab.click();
    await expect(page.locator('.vo-project-embed .vo-stage-shell')).toBeVisible();
    await expect(page.locator('.vo-project-embed .vo-room-group')).toHaveCount(1);

    // 5. Verify zero horizontal overflow and mobile same-row header alignment across Desktop (1280),
    // Tablet (820), and Mobile (390 / 360 / 320), Light & Dark.
    await page.goto(`${relay.base}/#/office`);
    await expect(page.locator('.vo-svg')).toBeVisible();
    for (const theme of ['light', 'dark'] as const) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      for (const vp of [
        { width: 1280, height: 800 },
        { width: 820, height: 1024 },
        { width: 390, height: 844 },
        { width: 360, height: 780 },
        { width: 320, height: 640 },
      ]) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `horizontal overflow (${theme}) at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);

        if (vp.width <= 820) {
          const crumbBox = await page.locator('.vo-breadcrumbs .vo-crumb').first().boundingBox();
          const selectBox = await page.locator('.vo-scope-select').boundingBox();
          const filterBox = await page.locator('.vo-filter-group').boundingBox();
          expect(crumbBox, `crumb box at ${vp.width}`).not.toBeNull();
          expect(selectBox, `select box at ${vp.width}`).not.toBeNull();
          expect(filterBox, `filter box at ${vp.width}`).not.toBeNull();
          // Controls sit to the right of "All HQ / 全區總部" on the same row, vertically centered.
          expect(selectBox!.x, `select right of crumb at ${vp.width}`).toBeGreaterThanOrEqual(crumbBox!.x + crumbBox!.width - 1);
          expect(filterBox!.x, `filter right of select at ${vp.width}`).toBeGreaterThanOrEqual(selectBox!.x + selectBox!.width - 1);
          const crumbMid = crumbBox!.y + crumbBox!.height / 2;
          const selectMid = selectBox!.y + selectBox!.height / 2;
          const filterMid = filterBox!.y + filterBox!.height / 2;
          expect(Math.abs(selectMid - crumbMid), `select-crumb vertical center at ${vp.width}`).toBeLessThanOrEqual(1.5);
          expect(Math.abs(filterMid - crumbMid), `filter-crumb vertical center at ${vp.width}`).toBeLessThanOrEqual(1.5);
          expect(filterBox!.x + filterBox!.width, `filter within viewport at ${vp.width}`).toBeLessThanOrEqual(vp.width + 1);
        }
      }
    }

    // Also verify zero horizontal overflow on a project sub-scope at narrow mobile widths.
    await page.goto(`${relay.base}/#/office/project/${encodeURIComponent(projGroup.id)}`);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `project office overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
    }
  });
});

test.describe('Agent Virtual Office — mobile touch header alignment', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('places scope select and filters on the same row to the right of All HQ in both en and zh-TW with >= 44px touch targets', async ({
    page,
    relay,
  }) => {
    for (const [lang, theme] of [
      ['zh-TW', 'dark'],
      ['en', 'light'],
    ] as const) {
      await page.goto(`${relay.base}/#/office`);
      await page.evaluate(
        ([l, t]) => {
          localStorage.setItem('relay:lang', l);
          document.documentElement.setAttribute('data-theme', t);
        },
        [lang, theme],
      );
      await page.reload();
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await expect(page.locator('.vo-breadcrumbs .vo-crumb').first()).toBeVisible();

      for (const vp of [
        { width: 412, height: 915 },
        { width: 390, height: 844 },
        { width: 360, height: 780 },
        { width: 320, height: 640 },
      ]) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `touch overflow (${lang}/${theme}) at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);

        const crumbBox = await page.locator('.vo-breadcrumbs .vo-crumb').first().boundingBox();
        const selectBox = await page.locator('.vo-scope-select').boundingBox();
        const filterBox = await page.locator('.vo-filter-group').boundingBox();
        const filterBtnBox = await page.locator('.vo-filter-btn').first().boundingBox();
        expect(crumbBox).not.toBeNull();
        expect(selectBox).not.toBeNull();
        expect(filterBox).not.toBeNull();
        expect(filterBtnBox).not.toBeNull();

        expect(crumbBox!.height, `crumb touch height (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(44);
        expect(selectBox!.height, `select touch height (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(44);
        expect(filterBtnBox!.height, `filter btn touch height (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(44);

        expect(selectBox!.x, `select right of crumb (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(crumbBox!.x + crumbBox!.width - 1);
        expect(filterBox!.x, `filter right of select (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(selectBox!.x + selectBox!.width - 1);
        expect(filterBox!.x + filterBox!.width, `filter inside viewport (${lang}) at ${vp.width}`).toBeLessThanOrEqual(vp.width + 1);

        const crumbMid = crumbBox!.y + crumbBox!.height / 2;
        const selectMid = selectBox!.y + selectBox!.height / 2;
        const filterMid = filterBox!.y + filterBox!.height / 2;
        expect(Math.abs(selectMid - crumbMid), `select-crumb center (${lang}) at ${vp.width}`).toBeLessThanOrEqual(1.5);
        expect(Math.abs(filterMid - crumbMid), `filter-crumb center (${lang}) at ${vp.width}`).toBeLessThanOrEqual(1.5);
      }
    }
  });
});

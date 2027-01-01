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

    // Drill up via breadcrumb to All HQ, then verify clicking each of the 3 canvas macro-space banners directly.
    await page.locator('.vo-breadcrumbs button.vo-crumb').first().click();
    await expect(page).toHaveURL(/#\/office$/);
    for (const macro of ['projects', 'groups', 'standalone'] as const) {
      await page.locator(`.vo-macro-banner-btn.is-${macro}`).click();
      await expect(page).toHaveURL(new RegExp(`#/office/wing/${macro}$`));
      await expect(page.locator(`.vo-macro-space.is-${macro}`)).toHaveCount(1);
      await page.locator('.vo-breadcrumbs button.vo-crumb').first().click();
      await expect(page).toHaveURL(/#\/office$/);
    }

    // Project scope: clickable Projects Wing breadcrumb drills up to `#/office/wing/projects`.
    await page.goto(`${relay.base}/#/office/project/${encodeURIComponent(projGroup.id)}`);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);
    const projectsMacroCrumb = page.locator('.vo-breadcrumbs button.vo-crumb', { hasText: /Projects Wing|專案空間大區/ });
    await expect(projectsMacroCrumb).toBeVisible();
    await projectsMacroCrumb.click();
    await expect(page).toHaveURL(/#\/office\/wing\/projects$/);
    await expect(page.locator('.vo-macro-space.is-projects')).toHaveCount(1);

    // Group scope: clickable Groups Wing breadcrumb drills up to `#/office/wing/groups`.
    await page.goto(`${relay.base}/#/office/group/${encodeURIComponent(plainGroup.id)}`);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);
    const groupsMacroCrumb = page.locator('.vo-breadcrumbs button.vo-crumb', { hasText: /Groups Wing|群組空間大區/ });
    await expect(groupsMacroCrumb).toBeVisible();
    await groupsMacroCrumb.click();
    await expect(page).toHaveURL(/#\/office\/wing\/groups$/);
    await expect(page.locator('.vo-macro-space.is-groups')).toHaveCount(1);

    // Standalone conversation scope: clickable Standalone Wing breadcrumb drills up to `#/office/wing/standalone`.
    await page.goto(`${relay.base}/#/office/wing/standalone`);
    await expect(page.locator('.vo-macro-space.is-standalone')).toHaveCount(1);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);
    await page.locator('.vo-room-plate').first().click();
    await page
      .locator('.vo-inspector')
      .getByRole('button', { name: /Focus this room|只看這間對話室/ })
      .click();
    await expect(page).toHaveURL(/#\/office\/chat\//);
    const standaloneMacroCrumb = page.locator('.vo-breadcrumbs button.vo-crumb', { hasText: /Standalone Wing|獨立對話大區/ });
    await expect(standaloneMacroCrumb).toBeVisible();
    await standaloneMacroCrumb.click();
    await expect(page).toHaveURL(/#\/office\/wing\/standalone$/);
    await expect(page.locator('.vo-macro-space.is-standalone')).toHaveCount(1);

    // 4. Verify Project Board embedded Office tab (`TaskBoard`).
    await page.goto(`${relay.base}/#/task/${encodeURIComponent(projGroup.id)}`);
    const officeTab = page.locator('.task-views [role="radio"]', { hasText: /Office|辦公室/ });
    await expect(officeTab).toBeVisible();
    await officeTab.click();
    await expect(page.locator('.vo-project-embed .vo-stage-shell')).toBeVisible();
    await expect(page.locator('.vo-project-embed .vo-room-group')).toHaveCount(1);

    // 5. Verify zero horizontal overflow, root icon-in-heading (no redundant All HQ breadcrumb),
    // explicit dropdown chevron, and equal select/filter height across Desktop (1280),
    // Tablet (820), and Mobile (390 / 360 / 320), Light & Dark.
    await page.goto(`${relay.base}/#/office`);
    await expect(page.locator('.vo-svg')).toBeVisible();
    await expect(page.locator('.vo-breadcrumbs')).toHaveCount(0);
    await expect(page.locator('.vo-title-heading svg')).toBeVisible();
    await expect(page.locator('.vo-scope-select-chevron')).toBeVisible();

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

        const selectBox = await page.locator('.vo-scope-select').boundingBox();
        const filterBox = await page.locator('.vo-filter-group').boundingBox();
        expect(selectBox, `select box at ${vp.width}`).not.toBeNull();
        expect(filterBox, `filter box at ${vp.width}`).not.toBeNull();
        expect(Math.abs(selectBox!.height - filterBox!.height), `equal select/filter height at ${vp.width}`).toBeLessThanOrEqual(1);
        expect(filterBox!.x, `filter right of select at ${vp.width}`).toBeGreaterThanOrEqual(selectBox!.x + selectBox!.width - 1);
        expect(filterBox!.x + filterBox!.width, `filter within viewport at ${vp.width}`).toBeLessThanOrEqual(vp.width + 1);
        const selectMid = selectBox!.y + selectBox!.height / 2;
        const filterMid = filterBox!.y + filterBox!.height / 2;
        expect(Math.abs(filterMid - selectMid), `select-filter vertical center at ${vp.width}`).toBeLessThanOrEqual(1);

        if (vp.width <= 820) {
          const menuBox = await page.locator('.menu-button').boundingBox();
          const titleBox = await page.locator('.vo-title-heading').boundingBox();
          expect(menuBox, `menu button at ${vp.width}`).not.toBeNull();
          expect(titleBox, `title heading at ${vp.width}`).not.toBeNull();
          // Title clears the floating menu button horizontally without overlap.
          expect(titleBox!.x, `title clears menu button at ${vp.width}`).toBeGreaterThanOrEqual(menuBox!.x + menuBox!.width + 2);
        }
      }
    }

    // Also verify zero horizontal overflow, single-row scrollable breadcrumbs, no duplicate Board button,
    // and clickable underlined title link on a project sub-scope at narrow mobile widths.
    await page.goto(`${relay.base}/#/office/project/${encodeURIComponent(projGroup.id)}`);
    await expect(page.locator('.vo-room-group')).toHaveCount(1);
    await expect(page.locator('.vo-breadcrumbs .vo-crumb').first()).toBeVisible();
    await expect(page.locator('.vo-head-controls a')).toHaveCount(0);
    const projectTitleLink = page.locator('.vo-title-heading a.vo-title-link');
    await expect(projectTitleLink).toBeVisible();
    await expect(projectTitleLink).toHaveAttribute('href', `#/task/${encodeURIComponent(projGroup.id)}`);
    await expect(projectTitleLink.locator('svg')).toBeVisible();
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `project office overflow at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);
      const crumbMids = await page
        .locator('.vo-breadcrumbs .vo-crumb')
        .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2));
      expect(crumbMids.length).toBeGreaterThanOrEqual(3);
      for (const mid of crumbMids) {
        expect(Math.abs(mid - crumbMids[0]!), `single-row breadcrumbs at ${vp.width}`).toBeLessThanOrEqual(1.5);
      }
    }

    // Verify bottom inspector never clips under the stage on short narrow viewports (e.g. 768x560)
    // and can be dragged vertically via its resize handle.
    await page.goto(`${relay.base}/#/office/chat/${encodeURIComponent(projectChatId)}`);
    await page.setViewportSize({ width: 768, height: 560 });
    await expect(page.locator('.vo-head-controls a')).toHaveCount(0);
    const chatTitleLink = page.locator('.vo-title-heading a.vo-title-link');
    await expect(chatTitleLink).toBeVisible();
    await expect(chatTitleLink).toHaveAttribute('href', `#/c/${encodeURIComponent(projectChatId)}`);
    await expect(chatTitleLink.locator('svg')).toBeVisible();
    await expect(page.locator('.vo-inspector-head')).toBeVisible();
    await expect(page.locator('.vo-inspector-resize')).toBeVisible();
    const mainBox = await page.locator('.vo-main').boundingBox();
    const headBox = await page.locator('.vo-inspector-head').boundingBox();
    const inspBefore = await page.locator('.vo-inspector').boundingBox();
    const gripBox = await page.locator('.vo-inspector-resize').boundingBox();
    expect(mainBox).not.toBeNull();
    expect(headBox).not.toBeNull();
    expect(inspBefore).not.toBeNull();
    expect(gripBox).not.toBeNull();
    expect(headBox!.y, 'inspector header stays clear of stage above').toBeGreaterThanOrEqual(mainBox!.y + mainBox!.height - 1);
    expect(headBox!.height, 'inspector header not crushed').toBeGreaterThanOrEqual(30);

    // Drag handle upward by 100px -> bottom inspector grows taller.
    const gx = gripBox!.x + gripBox!.width / 2;
    const gy = gripBox!.y + gripBox!.height / 2;
    await page.mouse.move(gx, gy);
    await page.mouse.down();
    await page.mouse.move(gx, gy - 100, { steps: 6 });
    await page.mouse.up();
    const inspAfter = await page.locator('.vo-inspector').boundingBox();
    expect(inspAfter!.height, 'dragging handle up expands inspector').toBeGreaterThan(inspBefore!.height + 50);

    // Keyboard resize (ArrowDown shrinks, ArrowUp expands) and double-click reset.
    const resizeHandle = page.locator('.vo-inspector-resize');
    await resizeHandle.focus();
    await page.keyboard.press('ArrowDown');
    const inspAfterKeyDown = await page.locator('.vo-inspector').boundingBox();
    expect(inspAfterKeyDown!.height, 'ArrowDown shrinks inspector').toBeLessThan(inspAfter!.height);
    await resizeHandle.dblclick();
    const inspAfterReset = await page.locator('.vo-inspector').boundingBox();
    expect(Math.abs(inspAfterReset!.height - inspBefore!.height), 'double-click resets inspector height').toBeLessThanOrEqual(4);

    const shortOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(shortOverflow, 'no overflow after inspector resize').toBeLessThanOrEqual(1);

    // Verify clicking the underlined chat title link actually navigates to #/c/:id,
    // and clicking the underlined project title link actually navigates to #/task/:id.
    await chatTitleLink.click();
    await expect(page).toHaveURL(new RegExp(`#/c/${encodeURIComponent(projectChatId)}$`));
    await page.goto(`${relay.base}/#/office/project/${encodeURIComponent(projGroup.id)}`);
    await page.locator('.vo-title-heading a.vo-title-link').click();
    await expect(page).toHaveURL(new RegExp(`#/task/${encodeURIComponent(projGroup.id)}$`));

    // Verify nonexistent scope renders fallback heading without a broken underlined link.
    await page.goto(`${relay.base}/#/office/project/nonexistent-project-id`);
    await expect(page.locator('.vo-empty')).toBeVisible();
    await expect(page.locator('.vo-title-heading a.vo-title-link')).toHaveCount(0);

    // Navigate back to chat scope for horizontal breadcrumb scroll check.
    await page.goto(`${relay.base}/#/office/chat/${encodeURIComponent(projectChatId)}`);

    // Verify breadcrumbs actually scroll horizontally when long at narrow widths (e.g. 320px, 390px)
    // and clear the floating menu button without overflowing the page.
    await relay.api(`/api/conversations/${encodeURIComponent(projectChatId)}`, {
      method: 'PATCH',
      body: { title: '東京三天兩夜深度行程規劃與美食交通完整攻略指南' },
    });
    await page.reload();
    await expect(page.locator('.vo-breadcrumbs .vo-crumb.current')).toBeVisible();
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]) {
      await page.setViewportSize(vp);
      const scrollMetrics = await page.evaluate(() => {
        const nav = document.querySelector('.vo-breadcrumbs') as HTMLElement;
        nav.scrollLeft = 0;
        const before = nav.scrollLeft;
        nav.scrollLeft = 120;
        const after = nav.scrollLeft;
        const navRect = nav.getBoundingClientRect();
        const menuRect = document.querySelector('.menu-button')?.getBoundingClientRect();
        return {
          cw: nav.clientWidth,
          sw: nav.scrollWidth,
          before,
          after,
          navLeft: navRect.left,
          navRight: navRect.right,
          menuRight: menuRect ? menuRect.right : 0,
        };
      });
      expect(scrollMetrics.navLeft, `breadcrumbs clear menu button at ${vp.width}`).toBeGreaterThanOrEqual(scrollMetrics.menuRight + 2);
      expect(scrollMetrics.navRight, `breadcrumbs stay within viewport at ${vp.width}`).toBeLessThanOrEqual(vp.width + 1);
      expect(scrollMetrics.sw, `breadcrumbs overflow horizontally at ${vp.width}`).toBeGreaterThan(scrollMetrics.cw);
      expect(scrollMetrics.after, `breadcrumbs actually scroll horizontally at ${vp.width}`).toBeGreaterThan(scrollMetrics.before);
    }
  });
});

test.describe('Agent Virtual Office — mobile touch header alignment', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('renders icon beside title, equal-height dropdown and filter controls, and >= 44px touch targets in en and zh-TW', async ({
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
      await expect(page.locator('.vo-breadcrumbs')).toHaveCount(0);
      await expect(page.locator('.vo-title-heading svg')).toBeVisible();
      await expect(page.locator('.vo-scope-select option[value="all"]')).toHaveText(lang === 'zh-TW' ? '全部空間' : 'All spaces');
      await expect(page.locator('.vo-filter-btn.is-warn')).toHaveText(lang === 'zh-TW' ? '需要你處理' : 'Needs you');
      await expect(page.locator('.vo-scope-select-chevron')).toBeVisible();

      for (const vp of [
        { width: 412, height: 915 },
        { width: 390, height: 844 },
        { width: 360, height: 780 },
        { width: 320, height: 640 },
      ]) {
        await page.setViewportSize(vp);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow, `touch overflow (${lang}/${theme}) at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1);

        const menuBox = await page.locator('.menu-button').boundingBox();
        const titleBox = await page.locator('.vo-title-heading').boundingBox();
        const selectBox = await page.locator('.vo-scope-select').boundingBox();
        const filterBox = await page.locator('.vo-filter-group').boundingBox();
        const filterBtnBox = await page.locator('.vo-filter-btn').first().boundingBox();
        expect(menuBox).not.toBeNull();
        expect(titleBox).not.toBeNull();
        expect(selectBox).not.toBeNull();
        expect(filterBox).not.toBeNull();
        expect(filterBtnBox).not.toBeNull();

        expect(titleBox!.x, `title clears menu button (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(menuBox!.x + menuBox!.width + 2);
        expect(selectBox!.height, `select touch height (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(44);
        expect(filterBtnBox!.height, `filter btn touch height (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(44);
        expect(Math.abs(selectBox!.height - filterBox!.height), `equal select/filter height (${lang}) at ${vp.width}`).toBeLessThanOrEqual(
          1,
        );

        expect(filterBox!.x, `filter right of select (${lang}) at ${vp.width}`).toBeGreaterThanOrEqual(selectBox!.x + selectBox!.width - 1);
        expect(filterBox!.x + filterBox!.width, `filter inside viewport (${lang}) at ${vp.width}`).toBeLessThanOrEqual(vp.width + 1);

        const selectMid = selectBox!.y + selectBox!.height / 2;
        const filterMid = filterBox!.y + filterBox!.height / 2;
        expect(Math.abs(filterMid - selectMid), `select-filter center (${lang}) at ${vp.width}`).toBeLessThanOrEqual(1);
      }
    }
  });
});

function buildLargeOfficeSnapshot(roomCount = 328) {
  const groups: ConversationGroup[] = [
    ...Array.from({ length: 10 }, (_, i) => ({
      id: `proj-${i}`,
      name: `Project ${i + 1}`,
      task: { goal: `Ship milestone ${i + 1}`, since: 1000 + i },
    })),
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `grp-${i}`,
      name: `Group ${i + 1}`,
    })),
  ];
  const providers = ['claude', 'codex', 'grok', 'antigravity', 'copilot'] as const;
  const modes = ['roundtable', 'relay', 'parallel'] as const;
  const rooms = Array.from({ length: roomCount }, (_, i) => {
    const groupId = i < 40 ? `proj-${i % 10}` : i < 100 ? `grp-${(i - 40) % 12}` : undefined;
    const needsUser = i % 17 === 0 && i < 323; // 19 rooms
    return {
      id: `big-room-${i}`,
      title: `Conversation Room #${i + 1}`,
      ...(groupId ? { groupId } : {}),
      updatedAt: 1_700_000_000_000 + i * 1000,
      mode: modes[i % 3]!,
      permission: 'edit' as const,
      state: (needsUser ? 'needs-user' : i % 5 === 0 ? 'done' : 'idle') as 'needs-user' | 'done' | 'idle',
      ...(needsUser ? { attention: 'asking' as const } : {}),
      running: false,
      agents: Array.from({ length: (i % 3) + 2 }, (__, j) => ({
        id: `big-a-${i}-${j}`,
        name: ['Claude', 'Codex', 'Grok', 'Architect', 'Builder'][(i + j) % 5]!,
        provider: providers[(i + j) % providers.length]!,
        role: 'Engineer',
        state: (needsUser && j === 0 ? 'needs-user' : i % 5 === 0 ? 'done' : 'idle') as 'needs-user' | 'done' | 'idle',
      })),
    };
  });
  return { generatedAt: Date.now(), groups, rooms };
}

test.describe('Agent Virtual Office — multi-floor 328-room performance (desktop)', () => {
  test('opens lightweight 7-floor building overview, enters <= 50-room floors with central lounge, and stays fast during pan/zoom', async ({
    page,
    relay,
  }) => {
    const snap = buildLargeOfficeSnapshot(328);
    await page.route('**/api/office', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(snap) }),
    );

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${relay.base}/#/office`);

    // 1. Lands on lightweight Building Overview (7 floors, never mounts all 328 rooms at once)
    await expect(page.locator('.vo-building-overview')).toBeVisible();
    await expect(page.locator('.vo-floor-card')).toHaveCount(7);
    await expect(page.locator('.vo-tower-slab')).toHaveCount(7);
    await expect(page.locator('.vo-room-group')).toHaveCount(0);

    const overviewOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overviewOverflow).toBeLessThanOrEqual(1);

    // 2. Enter 1F via building tower slab -> renders <= 50 rooms + central Break Lounge + floor switcher bar
    await page.locator('.vo-tower-slab').first().click();
    await expect(page.locator('.vo-svg')).toBeVisible();
    await expect(page.locator('.vo-floor-bar')).toBeVisible();
    await expect(page.locator('.vo-floor-tab')).toHaveCount(7);
    await expect(page.locator('.vo-room-group')).toHaveCount(50);
    await expect(page.locator('.vo-svg text', { hasText: /Break Lounge|茶水休憩區/ })).toBeVisible();

    const floor1Metrics = await page.evaluate(() => {
      const svg = document.querySelector('.vo-svg');
      return {
        svgNodes: svg ? svg.querySelectorAll('*').length : 0,
        activeAnims: document.getAnimations ? document.getAnimations().length : 0,
      };
    });
    expect(floor1Metrics.svgNodes, 'bounded SVG DOM size on 50-room floor').toBeLessThan(6000);
    expect(floor1Metrics.activeAnims, 'no runaway idle animations on 50-room floor').toBeLessThan(80);

    // 2b. Perform real mouse drag pan + cursor-anchored wheel zoom and verify LOD upgrade + frustum culling
    const vpBox = await page.locator('.vo-stage-viewport').boundingBox();
    expect(vpBox).not.toBeNull();
    const cx = vpBox!.x + vpBox!.width / 2;
    const cy = vpBox!.y + vpBox!.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 120, cy + 60, { steps: 6 });
    await page.mouse.up();
    for (let i = 0; i < 12; i++) {
      await page.mouse.wheel(0, -140);
      await page.waitForTimeout(15);
    }
    await page.waitForTimeout(220);
    const zoomedState = await page.evaluate(() => ({
      zoomText: document.querySelector('.vo-zoom-readout')?.textContent ?? '',
      lod: document.querySelector('.vo-stage-shell')?.getAttribute('data-lod'),
      renderedRooms: document.querySelectorAll('.vo-room-group').length,
    }));
    expect(parseInt(zoomedState.zoomText, 10), 'wheel zoom increases zoom readout').toBeGreaterThan(180);
    expect(zoomedState.lod, 'zooming in upgrades to full detail').toBe('full');
    expect(zoomedState.renderedRooms, 'frustum culling trims off-screen rooms when zoomed in').toBeLessThan(50);

    // 3. Switch to 7F (28 rooms) and back to All floors overview
    await page.locator('.vo-floor-tab').nth(6).click();
    await expect(page.locator('.vo-room-group')).toHaveCount(28);
    await expect(page.locator('.vo-svg text', { hasText: /Break Lounge|茶水休憩區/ })).toBeVisible();
    await page.locator('.vo-floor-overview-btn').click();
    await expect(page.locator('.vo-building-overview')).toBeVisible();

    // 4. Filter to Needs you (19 rooms <= 50) -> skips multi-floor overview and renders 19 rooms directly
    await page.locator('.vo-filter-btn.is-warn').click();
    await expect(page.locator('.vo-building-overview')).toHaveCount(0);
    await expect(page.locator('.vo-room-group')).toHaveCount(19);
  });
});

async function dispatchTouchSwipe(
  page: import('@playwright/test').Page,
  selector: string,
  dx: number,
  withPointer = false,
  pointerId = 41,
) {
  await page.locator(selector).evaluate(
    (el, { deltaX, firePointer, pid }) => {
      const r = el.getBoundingClientRect();
      const x0 = r.left + r.width * (deltaX >= 0 ? 0.25 : 0.75);
      const y0 = r.top + r.height * 0.5;
      const legacy = document as Document & {
        createTouch(view: Window, target: EventTarget, id: number, pageX: number, pageY: number, screenX: number, screenY: number): Touch;
        createTouchList(...touches: Touch[]): TouchList;
      };
      let constructible = true;
      try {
        new Touch({ identifier: 0, target: el, clientX: x0, clientY: y0 });
      } catch {
        constructible = false;
      }
      const makeList = (pts: [number, number][]) => {
        const arr = pts.map(([x, y]) =>
          constructible
            ? new Touch({ identifier: 0, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y })
            : legacy.createTouch(window, el, 0, x, y, x, y),
        );
        return (constructible ? arr : legacy.createTouchList(...arr)) as Touch[];
      };
      const fireTouch = (type: 'touchstart' | 'touchmove' | 'touchend', x: number, active: boolean) => {
        const touches = makeList(active ? [[x, y0]] : []);
        const changed = makeList([[x, y0]]);
        el.dispatchEvent(
          new TouchEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            touches,
            targetTouches: touches,
            changedTouches: changed,
          }),
        );
      };
      const firePtr = (type: string, x: number) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId: pid,
            pointerType: 'touch',
            clientX: x,
            clientY: y0,
          }),
        );
      fireTouch('touchstart', x0, true);
      if (firePointer) firePtr('pointerdown', x0);
      for (let i = 1; i <= 6; i++) {
        const nx = x0 + (deltaX * i) / 6;
        fireTouch('touchmove', nx, true);
        if (firePointer) firePtr('pointermove', nx);
      }
      fireTouch('touchend', x0 + deltaX, false);
      if (firePointer) firePtr('pointerup', x0 + deltaX);
    },
    { deltaX: dx, firePointer: withPointer, pid: pointerId },
  );
}

test.describe('Agent Virtual Office — multi-floor 328-room mobile touch performance', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('renders mobile-first floor overview, overview LOD on 50-room floor, >= 44px touch targets, and zero overflow', async ({
    page,
    relay,
  }) => {
    const snap = buildLargeOfficeSnapshot(328);
    await page.route('**/api/office', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(snap) }),
    );

    await page.goto(`${relay.base}/#/office`);
    await expect(page.locator('.vo-building-overview')).toBeVisible();
    await expect(page.locator('.vo-floor-card')).toHaveCount(7);
    await expect(page.locator('.vo-floor-quick-pill')).toHaveCount(7);

    // Verify zero horizontal overflow and >= 44px touch targets across tablet (820px) and phone (390px, 320px)
    for (const vp of [
      { width: 820, height: 1024 },
      { width: 390, height: 844 },
      { width: 320, height: 640 },
    ]) {
      await page.setViewportSize(vp);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `mobile overview overflow at ${vp.width}`).toBeLessThanOrEqual(1);
      const pillBox = await page.locator('.vo-floor-quick-pill').first().boundingBox();
      expect(pillBox).not.toBeNull();
      expect(pillBox!.height, `quick floor pill >= 44px at ${vp.width}`).toBeGreaterThanOrEqual(44);
    }

    // Enter 1F on mobile -> overview LOD with zero WebP images & minimal SVG nodes + >= 44px elevator controls
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.vo-floor-quick-pill').first().click();
    await expect(page.locator('.vo-svg')).toBeVisible();
    await expect(page.locator('.vo-stage-shell')).toHaveAttribute('data-lod', 'overview');
    await expect(page.locator('.vo-room-group')).toHaveCount(50);

    const mobileStageMetrics = await page.evaluate(() => {
      const svg = document.querySelector('.vo-svg');
      return {
        svgNodes: svg ? svg.querySelectorAll('*').length : 0,
        images: svg ? svg.querySelectorAll('image').length : 0,
        activeAnims: document.getAnimations ? document.getAnimations().length : 0,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
      };
    });
    expect(mobileStageMetrics.svgNodes, 'mobile overview LOD stays ultra-light').toBeLessThan(1500);
    expect(mobileStageMetrics.images, 'mobile overview LOD avoids decoding 150 tiny WebP sprites').toBe(0);
    expect(mobileStageMetrics.activeAnims, 'mobile overview LOD avoids runaway CSS animations').toBeLessThanOrEqual(10);
    expect(mobileStageMetrics.overflow, 'mobile 1F zero overflow').toBeLessThanOrEqual(1);

    const overviewBtnBox = await page.locator('.vo-floor-overview-btn').boundingBox();
    const floorTabBox = await page.locator('.vo-floor-tab').first().boundingBox();
    expect(overviewBtnBox!.height, 'mobile All floors button >= 44px').toBeGreaterThanOrEqual(44);
    expect(floorTabBox!.height, 'mobile floor tab >= 44px').toBeGreaterThanOrEqual(44);

    // Real 2-finger mobile pinch-to-zoom + 1-finger pan via PointerEvents -> upgrades LOD, culls off-screen rooms, and leaves zero stuck pointers
    await page.evaluate(() => {
      const vp = document.querySelector('.vo-stage-viewport') as HTMLElement;
      const r = vp.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const fire = (type: string, pointerId: number, clientX: number, clientY: number) => {
        vp.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            pointerId,
            pointerType: 'touch',
            clientX,
            clientY,
          }),
        );
      };
      // Two fingers land 50px apart and spread to 200px apart (~4x zoom), then lift cleanly
      fire('pointerdown', 11, cx - 25, cy);
      fire('pointerdown', 12, cx + 25, cy);
      fire('pointermove', 11, cx - 100, cy);
      fire('pointermove', 12, cx + 100, cy);
      fire('pointerup', 11, cx - 100, cy);
      fire('pointerup', 12, cx + 100, cy);
    });
    await page.waitForTimeout(80);
    const mobilePinched = await page.evaluate(() => ({
      zoomPct: parseInt(document.querySelector('.vo-zoom-readout')?.textContent ?? '0', 10),
      lod: document.querySelector('.vo-stage-shell')?.getAttribute('data-lod'),
      renderedRooms: document.querySelectorAll('.vo-room-group').length,
      interacting: document.querySelector('.vo-stage-shell')?.classList.contains('is-interacting') ?? false,
    }));
    expect(mobilePinched.zoomPct, '2-finger pinch zooms in').toBeGreaterThan(250);
    expect(['medium', 'full']).toContain(mobilePinched.lod);
    expect(mobilePinched.renderedRooms, 'frustum culling trims off-screen rooms on mobile pinch').toBeLessThan(50);
    expect(mobilePinched.interacting, 'no stuck interacting state after pinch ends').toBe(false);

    // Touch swipe-right on Virtual Office must NOT open the sidebar drawer; only the top-left menu button opens it.
    const isDrawerOpen = () =>
      page.locator('.app').evaluate(async (el) => {
        for (let i = 0; i < 2; i++) await new Promise((done) => requestAnimationFrame(() => done(undefined)));
        return el.classList.contains('sidebar-open');
      });

    expect(await isDrawerOpen(), 'drawer starts closed').toBe(false);
    await dispatchTouchSwipe(page, '.vo-stage-viewport', 150);
    expect(await isDrawerOpen(), 'touch swipe-right on Virtual Office never opens sidebar').toBe(false);

    await page.locator('.menu-button').click();
    expect(await isDrawerOpen(), 'top-left menu button opens sidebar').toBe(true);
    await expect(page.locator('.sidebar')).toBeInViewport({ ratio: 1 });
    // Swiping left on the open sidebar closes it cleanly even while on Virtual Office.
    await dispatchTouchSwipe(page, '.sidebar', -150);
    expect(await isDrawerOpen(), 'touch swipe-left closes open sidebar on Virtual Office').toBe(false);
  });
});

test.describe('Agent Virtual Office — touch free-pan and tap preservation', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('pans freely in any direction from canvas and SVG targets despite bubbled lostpointercapture, preserves taps, and blocks drawer swipe in inline/embedded views', async ({
    page,
    relay,
    browserName,
  }) => {
    // Create one real conversation with 2 agents so we can verify full `#/office`, embedded TaskBoard, and inline ChatView.
    const conv = await relay.api<{ id: string }>('/api/conversations', {
      method: 'POST',
      body: {
        title: 'Touch Studio',
        agents: [
          { name: 'Architect', provider: 'codex', role: 'System Architect' },
          { name: 'Builder', provider: 'claude', role: 'Implementation Engineer' },
        ],
        settings: { mode: 'relay', rounds: 1, maxHops: 2, permission: 'read-only', cwd: relay.workDir },
      },
    });
    const proj = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Mobile Lab' } });
    await relay.api(`/api/groups/${encodeURIComponent(proj.id)}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Verify touch navigation' },
    });
    await relay.api(`/api/conversations/${encodeURIComponent(conv.id)}/group`, {
      method: 'PUT',
      body: { groupId: proj.id, confirmTask: true },
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${relay.base}/#/office`);
    await expect(page.locator('.vo-svg')).toBeVisible();
    await expect(page.locator('.vo-room-plate').first()).toBeVisible();
    await expect(page.locator('.vo-agent-node').first()).toBeVisible();
    await expect(page.locator('.vo-nameplate-node').first()).toBeVisible();
    await expect(page.locator('.vo-zone-label-group').first()).toBeVisible();

    // 1. Verify direct touch-action & drawer-swipe-guard attributes on stage viewport and SVG.
    const touchCss = await page.evaluate(() => {
      const vp = document.querySelector('.vo-stage-viewport') as HTMLElement;
      const svg = document.querySelector('.vo-svg') as SVGSVGElement;
      return {
        vpTouchAction: getComputedStyle(vp).touchAction,
        svgTouchAction: getComputedStyle(svg).touchAction,
        touchCanvasAttr: vp.getAttribute('data-touch-canvas'),
      };
    });
    expect(touchCss.vpTouchAction).toBe('none');
    expect(touchCss.svgTouchAction).toBe('none');
    expect(touchCss.touchCanvasAttr).toBe('true');

    const readStageTransform = () =>
      page.evaluate(() => {
        const g = document.querySelector('.vo-svg > g[transform]') as SVGGElement | null;
        const raw = g?.getAttribute('transform') ?? '';
        const m = /translate\(([-\d.]+),\s*([-\d.]+)\)\s*scale\(([-\d.]+)\)/.exec(raw);
        if (!m) throw new Error(`Unexpected stage transform: ${raw}`);
        return { tx: Number(m[1]), ty: Number(m[2]), scale: Number(m[3]) };
      });

    // 2. Cross-browser (Chromium + WebKit) regression test:
    // Start a 1-finger touch drag on every kind of child SVG element (floor, room plate, mascot sprite,
    // character nameplate, zone label, macro banner), emit a bubbling `lostpointercapture` from the child
    // when capture transfers to `.vo-stage-viewport`, and verify the viewport pans freely in all 4 diagonal
    // directions without firing accidental clicks or paired dblclicks.
    const dragCases: readonly { selector: string; dx: number; dy: number; pointerId: number }[] = [
      { selector: '.vo-room-floor-hit', dx: 110, dy: 75, pointerId: 31 },
      { selector: '.vo-room-plate', dx: -130, dy: -85, pointerId: 32 },
      { selector: '.vo-agent-node', dx: -95, dy: 90, pointerId: 33 },
      { selector: '.vo-nameplate-node', dx: 95, dy: 80, pointerId: 34 },
      { selector: '.vo-zone-label-group', dx: -100, dy: -75, pointerId: 35 },
      { selector: '.vo-macro-banner-btn.is-projects', dx: 105, dy: -70, pointerId: 36 },
    ];
    for (const c of dragCases) {
      const before = await readStageTransform();
      await page.evaluate(({ selector, dx, dy, pointerId }) => {
        const target = document.querySelector(selector) as Element | null;
        if (!target) throw new Error(`Missing target ${selector}`);
        const r = target.getBoundingClientRect();
        const x0 = r.left + r.width / 2;
        const y0 = r.top + r.height / 2;
        const fire = (el: Element, type: string, x: number, y: number) => {
          el.dispatchEvent(
            new PointerEvent(type, {
              bubbles: true,
              cancelable: true,
              pointerId,
              pointerType: 'touch',
              clientX: x,
              clientY: y,
            }),
          );
        };
        fire(target, 'pointerdown', x0, y0);
        fire(target, 'pointermove', x0 + dx * 0.2, y0 + dy * 0.2);
        // Simulate browser transferring implicit touch capture from child SVG node to `.vo-stage-viewport`.
        target.dispatchEvent(
          new PointerEvent('lostpointercapture', {
            bubbles: true,
            cancelable: false,
            pointerId,
            pointerType: 'touch',
          }),
        );
        fire(target, 'pointermove', x0 + dx * 0.65, y0 + dy * 0.65);
        fire(target, 'pointermove', x0 + dx, y0 + dy);
        fire(target, 'pointerup', x0 + dx, y0 + dy);
        // Trailing synthetic click AND paired dblclick after a click-then-drag must BOTH be swallowed.
        target.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x0 + dx, clientY: y0 + dy }));
        target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x0 + dx, clientY: y0 + dy }));
      }, c);
      await page.waitForTimeout(40);
      const after = await readStageTransform();
      expect(Math.sign(after.tx - before.tx), `panX sign from ${c.selector}`).toBe(Math.sign(c.dx));
      expect(Math.abs(after.tx - before.tx), `panX magnitude from ${c.selector}`).toBeGreaterThan(40);
      expect(Math.sign(after.ty - before.ty), `panY sign from ${c.selector}`).toBe(Math.sign(c.dy));
      expect(Math.abs(after.ty - before.ty), `panY magnitude from ${c.selector}`).toBeGreaterThan(25);
      await expect(page).toHaveURL(/#\/office$/);
      await expect(page.locator('.vo-inspector')).toHaveCount(0);
      await expect(page.locator('.member-profile-dialog')).toHaveCount(0);
      const interacting = await page.locator('.vo-stage-shell').evaluate((el) => el.classList.contains('is-interacting'));
      expect(interacting, `clean gesture end after ${c.selector}`).toBe(false);
    }

    // 2b. Interruption resilience: genuine own-target lostpointercapture, pointercancel, window blur,
    // and duplicate pointerId reuse must never leave ghost pointers or stuck interaction state.
    await page.evaluate(() => {
      const vp = document.querySelector('.vo-stage-viewport') as HTMLElement;
      const r = vp.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const fire = (type: string, pointerId: number, x: number, y: number) =>
        vp.dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, pointerId, pointerType: 'touch', clientX: x, clientY: y }),
        );
      // (a) Genuine own-target lostpointercapture on viewport mid-drag
      fire('pointerdown', 51, cx, cy);
      fire('pointermove', 51, cx + 40, cy + 20);
      vp.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, cancelable: false, pointerId: 51, pointerType: 'touch' }));
      // (b) pointercancel mid-drag
      fire('pointerdown', 52, cx, cy);
      fire('pointermove', 52, cx - 30, cy - 20);
      fire('pointercancel', 52, cx - 30, cy - 20);
      // (c) window blur mid-drag
      fire('pointerdown', 53, cx, cy);
      fire('pointermove', 53, cx + 35, cy - 25);
      window.dispatchEvent(new Event('blur'));
      // (d) Duplicate pointerId (54) without intervening pointerup -> next pointerdown with 54 must start drag, NOT pinch
      fire('pointerdown', 54, cx, cy);
      fire('pointerdown', 54, cx + 10, cy + 10);
      fire('pointermove', 54, cx + 90, cy + 50);
      fire('pointerup', 54, cx + 90, cy + 50);
    });
    await page.waitForTimeout(40);
    expect(await page.locator('.vo-stage-shell').evaluate((el) => el.classList.contains('is-interacting'))).toBe(false);
    // Verify 1-finger pan still works normally right after all interruptions (no ghost pointers).
    const beforeRecoveryPan = await readStageTransform();
    await page.evaluate(() => {
      const vp = document.querySelector('.vo-stage-viewport') as HTMLElement;
      const r = vp.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const fire = (type: string, x: number, y: number) =>
        vp.dispatchEvent(
          new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 55, pointerType: 'touch', clientX: x, clientY: y }),
        );
      fire('pointerdown', cx, cy);
      fire('pointermove', cx + 80, cy + 60);
      fire('pointerup', cx + 80, cy + 60);
    });
    await page.waitForTimeout(40);
    const afterRecoveryPan = await readStageTransform();
    expect(afterRecoveryPan.tx - beforeRecoveryPan.tx, 'pan recovers cleanly after interruptions').toBeGreaterThan(30);
    expect(afterRecoveryPan.scale, 'no ghost-pointer pinch after interruptions').toBeCloseTo(beforeRecoveryPan.scale, 2);

    // 2c. Rapid tap immediately (<30ms) after a drag must still activate interactive targets because fresh pointerdown clears suppression.
    await page.locator('.vo-stage-toolbar button').last().click();
    await page.waitForTimeout(30);
    await page.evaluate(() => {
      const vp = document.querySelector('.vo-stage-viewport') as HTMLElement;
      const r = vp.getBoundingClientRect();
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      vp.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 56, pointerType: 'touch', clientX: cx, clientY: cy }));
      vp.dispatchEvent(
        new PointerEvent('pointermove', { bubbles: true, pointerId: 56, pointerType: 'touch', clientX: cx + 30, clientY: cy }),
      );
      vp.dispatchEvent(
        new PointerEvent('pointerup', { bubbles: true, pointerId: 56, pointerType: 'touch', clientX: cx + 30, clientY: cy }),
      );
    });
    // Tap room plate immediately without waiting 380ms -> inspector must open!
    await page.locator('.vo-room-plate').first().tap();
    await expect(page.locator('.vo-inspector')).toBeVisible();
    await page.locator('.vo-inspector-head button').click();
    await expect(page.locator('.vo-inspector')).toHaveCount(0);

    // Reset view before hardware touch / tap checks.
    await page.locator('.vo-stage-toolbar button').last().click();
    await page.waitForTimeout(40);

    // 3. Real hardware-level touch input via Chromium CDP (`Input.dispatchTouchEvent`):
    // Exercises real Chromium touch hit-testing, implicit pointer capture transfer, and pinch-to-pan handoff.
    if (browserName === 'chromium') {
      const cdp = await page.context().newCDPSession(page);
      const cdpDrag = async (x0: number, y0: number, x1: number, y1: number, steps = 8) => {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [{ x: Math.round(x0), y: Math.round(y0), id: 1 }],
        });
        for (let i = 1; i <= steps; i++) {
          const x = Math.round(x0 + ((x1 - x0) * i) / steps);
          const y = Math.round(y0 + ((y1 - y0) * i) / steps);
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x, y, id: 1 }],
          });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      };

      // Drag right-and-down starting directly on the room plate -> pans cleanly, drawer stays closed, inspector stays closed.
      const plateBox = await page.locator('.vo-room-plate').first().boundingBox();
      expect(plateBox).not.toBeNull();
      const px0 = plateBox!.x + plateBox!.width / 2;
      const py0 = plateBox!.y + plateBox!.height / 2;
      const beforePlateDrag = await readStageTransform();
      await cdpDrag(px0, py0, px0 + 110, py0 + 80);
      await page.waitForTimeout(80);
      const afterPlateDrag = await readStageTransform();
      expect(afterPlateDrag.tx - beforePlateDrag.tx, 'real CDP touch drag right from room plate').toBeGreaterThan(40);
      expect(afterPlateDrag.ty - beforePlateDrag.ty, 'real CDP touch drag down from room plate').toBeGreaterThan(25);
      await expect(page.locator('.vo-inspector')).toHaveCount(0);
      expect(await page.locator('.app').evaluate((el) => el.classList.contains('sidebar-open'))).toBe(false);

      // Drag left-and-up starting directly on a mascot sprite -> pans cleanly, profile modal stays closed.
      const agentBox = await page.locator('.vo-agent-node').first().boundingBox();
      expect(agentBox).not.toBeNull();
      const ax0 = agentBox!.x + agentBox!.width / 2;
      const ay0 = agentBox!.y + agentBox!.height / 2;
      const beforeAgentDrag = await readStageTransform();
      await cdpDrag(ax0, ay0, ax0 - 100, ay0 - 70);
      await page.waitForTimeout(80);
      const afterAgentDrag = await readStageTransform();
      expect(afterAgentDrag.tx - beforeAgentDrag.tx, 'real CDP touch drag left from mascot').toBeLessThan(-40);
      expect(afterAgentDrag.ty - beforeAgentDrag.ty, 'real CDP touch drag up from mascot').toBeLessThan(-25);
      await expect(page.locator('.member-profile-dialog')).toHaveCount(0);

      // Real 2-finger pinch zoom -> lift 1 finger -> continue 1-finger pan smoothly.
      const vpBox = await page.locator('.vo-stage-viewport').boundingBox();
      expect(vpBox).not.toBeNull();
      const cx = Math.round(vpBox!.x + vpBox!.width / 2);
      const cy = Math.round(vpBox!.y + vpBox!.height / 2);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          { x: cx - 30, y: cy, id: 1 },
          { x: cx + 30, y: cy, id: 2 },
        ],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          { x: cx - 90, y: cy, id: 1 },
          { x: cx + 90, y: cy, id: 2 },
        ],
      });
      // Lift finger 2 while keeping finger 1 down.
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: [{ x: cx - 90, y: cy, id: 1 }],
      });
      await page.waitForTimeout(40);
      const afterPinchBeforePan = await readStageTransform();
      expect(afterPinchBeforePan.scale, 'real CDP 2-finger pinch zoomed in').toBeGreaterThan(1.5);
      // Continue dragging with finger 1 alone.
      for (let i = 1; i <= 5; i++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: cx - 90 + i * 20, y: cy + i * 12, id: 1 }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(80);
      const afterPinchPan = await readStageTransform();
      expect(afterPinchPan.tx - afterPinchBeforePan.tx, '1-finger pan continues after pinch').toBeGreaterThan(30);
      expect(afterPinchPan.ty - afterPinchBeforePan.ty, '1-finger vertical pan continues after pinch').toBeGreaterThan(15);

      await page.locator('.vo-stage-toolbar button').last().click();
      await page.waitForTimeout(40);
      await cdp.detach();
    }

    // 4. Short tap on mascot still opens MemberProfileModal cleanly.
    await page.locator('.vo-agent-node').first().tap();
    await expect(page.locator('.member-profile-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.member-profile-dialog')).toBeHidden();

    // 5. Embedded ProjectVirtualOffice in TaskBoard pans freely without opening the mobile sidebar drawer.
    await page.goto(`${relay.base}/#/task/${encodeURIComponent(proj.id)}`);
    const officeTab = page.locator('.task-views [role="radio"]', { hasText: /Office|辦公室/ });
    await expect(officeTab).toBeVisible();
    await officeTab.click();
    await expect(page.locator('.vo-project-embed .vo-stage-viewport')).toBeVisible();
    const embedBefore = await readStageTransform();
    await dispatchTouchSwipe(page, '.vo-project-embed .vo-stage-viewport', 150, true, 40);
    await page.waitForTimeout(60);
    const embedAfter = await readStageTransform();
    expect(embedAfter.tx - embedBefore.tx, 'embedded project office touch drag right pans smoothly').toBeGreaterThan(40);
    expect(
      await page.locator('.app').evaluate((el) => el.classList.contains('sidebar-open')),
      'embedded project office touch drag right never opens sidebar drawer',
    ).toBe(false);

    // 6. Inline ConversationVirtualOffice inside ChatView also pans freely without opening the mobile sidebar drawer.
    await page.goto(`${relay.base}/#/c/${encodeURIComponent(conv.id)}`);
    const chatActions = await openChatActions(page);
    await chatActions.locator('.office-head-button').click();
    await expect(page.locator('.vo-inline-panel .vo-stage-viewport')).toBeVisible();
    const inlineBefore = await readStageTransform();
    await dispatchTouchSwipe(page, '.vo-inline-panel .vo-stage-viewport', 150, true, 41);
    await page.waitForTimeout(60);
    const inlineAfter = await readStageTransform();
    expect(inlineAfter.tx - inlineBefore.tx, 'inline office touch drag right pans smoothly').toBeGreaterThan(40);
    expect(
      await page.locator('.app').evaluate((el) => el.classList.contains('sidebar-open')),
      'inline office touch drag right never opens sidebar drawer',
    ).toBe(false);
  });
});

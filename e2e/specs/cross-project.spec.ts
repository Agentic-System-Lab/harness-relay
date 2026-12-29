import type { ConversationGroup, ProjectLedgerEntry } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { TURN_MS } from '../support/app';

test.describe('Cross-project links, shared ledger, Lead-to-Lead relays, and global map', () => {
  test('links two projects, shares a ledger entry externally, exchanges notices/questions, and stays overflow-free across desktop, tablet, and narrow mobile viewports', async ({
    page,
    relay,
  }) => {
    const apiProject = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Auth API' } });
    await relay.api(`/api/groups/${apiProject.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Deliver v2 OAuth token service' },
    });
    const webProject = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Web App' } });
    await relay.api(`/api/groups/${webProject.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Integrate v2 OAuth token service in frontend' },
    });

    // Add a ledger entry on Auth API and mark it shared externally.
    const { entry } = await relay.api<{ entry: ProjectLedgerEntry }>(`/api/groups/${apiProject.id}/task/ledger`, {
      body: { category: 'decision', text: 'Access tokens expire in 15 minutes and include kid header', shared: true },
    });
    expect(entry.shared).toBe(true);

    // Open Web App project board and link it to Auth API via the UI.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/#/task/${webProject.id}`);

    const xpSection = page.locator('.xp-section');
    await expect(xpSection).toBeVisible();

    await xpSection.getByRole('button', { name: 'Link project' }).click();
    await xpSection.locator('.xp-link-form select').first().selectOption(apiProject.id);
    await xpSection.locator('.xp-link-form input[type="text"]').fill('Consumes /v2/token');
    await xpSection.locator('.xp-link-form button[type="submit"]').click();

    // Linked project card shows Auth API and its externally shared ledger entry.
    const linkCard = xpSection.locator('.xp-link-card').filter({ hasText: 'Auth API' });
    await expect(linkCard).toBeVisible();
    await expect(linkCard).toContainText('Consumes /v2/token');
    await expect(linkCard).toContainText('Access tokens expire in 15 minutes');

    // Send a one-way notice from Web App Lead to Auth API Lead.
    const relayForm = xpSection.locator('.xp-relay-composer');
    await relayForm.locator('select').nth(1).selectOption('notice');
    await relayForm.locator('textarea').fill('Web App switched to /v2/token endpoint.');
    await relayForm.locator('button[type="submit"]').click();

    await expect(xpSection.locator('.xp-relay-item').filter({ hasText: 'Web App switched to /v2/token endpoint.' })).toBeVisible({
      timeout: TURN_MS,
    });

    // Verify bounded scrollable relay log + search/filter/sort controls on the Project Board.
    await expect(xpSection.locator('.xp-relays-scroll')).toBeVisible();
    await xpSection.locator('.xp-relays-search').fill('v2/token');
    await expect(xpSection.locator('.xp-relay-item')).toHaveCount(1);
    await xpSection.locator('.xp-relays-search').fill('nomatch-xyz');
    await expect(xpSection.locator('.xp-relays-empty-filtered')).toBeVisible();
    await xpSection.locator('.xp-relays-empty-filtered button').click();
    await expect(xpSection.locator('.xp-relay-item').filter({ hasText: 'Web App switched to /v2/token endpoint.' })).toBeVisible();

    // Ask the Web App Lead for a cross-project change (`e2e:askrelay`), click the one-tap action button,
    // and verify the request appears as proposed in Auth API's For me to handle even though Auth API uses `auto` review.
    await page.locator('.task-band-actions .task-ask-lead-btn').click();
    const askPanel = page.locator('.project-ask-side-panel');
    await expect(askPanel).toBeVisible();
    await askPanel.locator('textarea').fill('Please request Auth API to add scope support e2e:askrelay');
    await askPanel.locator('.side-follow-up-send').click();
    const sendRelayBtn = askPanel.locator('.project-ask-relays button').first();
    await expect(sendRelayBtn).toBeVisible({ timeout: TURN_MS });
    await sendRelayBtn.click();
    await expect(sendRelayBtn).toBeDisabled({ timeout: TURN_MS });
    await askPanel.getByRole('button', { name: 'Close' }).click();

    // Open the global Cross-project map via the sidebar / section link.
    await xpSection.getByRole('link', { name: 'Cross-project map' }).click();
    await expect(page).toHaveURL(/#\/projects\/map$/);
    await expect(page.locator('.xp-map-node').filter({ hasText: 'Auth API' })).toBeVisible();
    await expect(page.locator('.xp-map-node').filter({ hasText: 'Web App' })).toBeVisible();
    await expect(page.locator('.xp-relay-item').filter({ hasText: 'Web App switched to /v2/token endpoint.' })).toBeVisible();

    // Verify the relay timeline search, intent filter, sort, and bounded scroll work on the Global Map too.
    await expect(page.locator('.xp-map-page .xp-relays-scroll')).toBeVisible();
    await page.locator('.xp-map-page .xp-relays-pills button').filter({ hasText: 'Notice' }).click();
    await expect(page.locator('.xp-map-page .xp-relay-item').filter({ hasText: 'Web App switched to /v2/token endpoint.' })).toBeVisible();
    await page.locator('.xp-map-page .xp-relays-meta button').click();

    // Send a manual notice directly from the Global Cross-Project Map composer.
    const mapComposer = page.locator('.xp-map-page .xp-relay-composer');
    await expect(mapComposer).toBeVisible();
    await mapComposer.locator('select').nth(2).selectOption('notice');
    await mapComposer.locator('textarea').fill('Coordinated release window confirmed from global map.');
    await mapComposer.locator('button[type="submit"]').click();
    await expect(page.locator('.xp-relay-item').filter({ hasText: 'Coordinated release window confirmed from global map.' })).toBeVisible({
      timeout: TURN_MS,
    });

    // Toggle Linked filter on the map and verify both linked projects and the SVG relationship edge stay visible.
    await page.locator('.xp-map-header .segmented button').nth(1).click();
    await expect(page.locator('.xp-map-node')).toHaveCount(2);
    await expect(page.locator('.xp-map-edges .xp-map-edge')).toHaveCount(1);

    // Exercise Zoom In (verifying stage width stays bounded with no ResizeObserver feedback loop),
    // Reset 100%, Zoom Out, Fit to View, and Compact/Detailed density controls on desktop.
    const zoomPct = page.locator('.xp-map-zoom-pct');
    await expect(zoomPct).toHaveText('100%');
    const baseStageW = await page.locator('.xp-map-stage').evaluate((el) => el.getBoundingClientRect().width);
    await page.getByRole('button', { name: 'Zoom in' }).click();
    await expect(zoomPct).toHaveText('115%');
    await page.waitForTimeout(150);
    const zoomedStageW = await page.locator('.xp-map-stage').evaluate((el) => el.getBoundingClientRect().width);
    expect(zoomedStageW).toBeLessThan(baseStageW * 1.4);
    await zoomPct.click();
    await expect(zoomPct).toHaveText('100%');
    await page.getByRole('button', { name: 'Zoom out' }).click();
    await expect(zoomPct).toHaveText('85%');
    await page.getByRole('button', { name: 'Fit' }).click();
    await page.locator('.xp-map-density button').first().click();
    await expect(page.locator('.xp-map-canvas')).toHaveClass(/compact/);
    await page.locator('.xp-map-density button').nth(1).click();

    // Open Fullscreen overlay on desktop, select Web App to open the side-by-side details pane, then close via Esc twice
    // and verify focus returns cleanly.
    await page.getByRole('button', { name: 'Fullscreen' }).click();
    const fsDialog = page.locator('.xp-map-fullscreen');
    await expect(fsDialog).toBeVisible();
    await expect(fsDialog.locator('.xp-map-edges .xp-map-edge')).toHaveCount(1);
    await fsDialog.locator('.xp-map-node').filter({ hasText: 'Web App' }).click();
    await expect(fsDialog.locator('.xp-map-fs-aside')).toBeVisible();
    await expect(fsDialog.locator('.xp-map-fs-aside')).toContainText('Auth API');
    await page.keyboard.press('Escape');
    await expect(fsDialog.locator('.xp-map-fs-aside')).toHaveCount(0);
    await expect(fsDialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(fsDialog).toHaveCount(0);

    // Pressing Enter on the nested "Open board" link inside a map node navigates to the project board.
    await page.locator('.xp-map-node').filter({ hasText: 'Auth API' }).getByRole('link', { name: 'Open board' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`#/task/${apiProject.id}$`));
    // Auth API (auto review) received the Ask-Lead cross-project request as a pending proposed adjustment in For me to handle!
    await expect(page.getByRole('heading', { name: /For me to handle/ })).toBeVisible({ timeout: TURN_MS });
    await expect(page.getByRole('button', { name: 'Review suggestions' })).toBeVisible({ timeout: TURN_MS });

    // Return to Cross-project map for responsive checks.
    await page.goto(`${relay.base}/#/projects/map`);
    await expect(page.locator('.xp-map-node')).toHaveCount(2);

    // Check responsive zero horizontal overflow across desktop, tablet (820px), mobile (390px), and mini-mobile (320px).
    for (const vp of [
      { width: 1280, height: 900 },
      { width: 820, height: 1024 },
      { width: 390, height: 844 },
      { width: 320, height: 680 },
    ]) {
      await page.setViewportSize(vp);
      const mapOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(mapOverflow, `map horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(0);
    }

    // On narrow mobile (390px and 320px), inline stacked cards never clip horizontally inside .xp-map-scroll,
    // and Fullscreen switches to the interactive SVG graph + bottom sheet.
    await page.setViewportSize({ width: 320, height: 680 });
    const scroll320Overflow = await page.evaluate(() => {
      const el = document.querySelector('.xp-map-scroll');
      return el ? el.scrollWidth - el.clientWidth : 0;
    });
    expect(scroll320Overflow, 'stacked mobile card overflow at 320px').toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.xp-map-node-relations').first()).toBeVisible();
    await page.locator('.xp-map-expand-btn').click();
    await expect(page.locator('.xp-map-fullscreen')).toBeVisible();
    await expect(page.locator('.xp-map-fullscreen .xp-map-edges .xp-map-edge')).toHaveCount(1);
    await page.locator('.xp-map-fullscreen .xp-map-node').filter({ hasText: 'Web App' }).click();
    await expect(page.locator('.xp-map-sheet')).toBeVisible();
    const fsMobileOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(fsMobileOverflow, 'fullscreen mobile overflow at 390px').toBeLessThanOrEqual(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.xp-map-sheet')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.xp-map-fullscreen')).toHaveCount(0);

    // At 820px tablet width, the map heading must clear the floating sidebar menu button.
    await page.setViewportSize({ width: 820, height: 1024 });
    const headerClearsMenu = await page.evaluate(() => {
      const h1 = document.querySelector('.xp-map-header h1');
      const btn = document.querySelector('.mobile-menu-btn');
      if (!h1 || !btn) return true;
      const hb = h1.getBoundingClientRect();
      const bb = btn.getBoundingClientRect();
      if (bb.width === 0 || bb.height === 0) return true;
      return hb.top >= bb.bottom - 1 || hb.left >= bb.right - 1;
    });
    expect(headerClearsMenu).toBe(true);

    // Also verify Project Board zero horizontal overflow at 390px and 320px.
    await page.goto(`${relay.base}/#/task/${webProject.id}`);
    await expect(page.locator('.xp-section')).toBeVisible();
    for (const vp of [
      { width: 390, height: 844 },
      { width: 320, height: 680 },
    ]) {
      await page.setViewportSize(vp);
      const boardOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(boardOverflow, `board horizontal overflow at ${vp.width}px`).toBeLessThanOrEqual(0);
    }
  });

  test('renders sidebar cross-project map button styled on initial load before visiting a board or map (desktop EN/zh-TW, light/dark)', async ({
    page,
    relay,
  }) => {
    const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: 'Initial Style Project' } });
    await relay.api(`/api/groups/${project.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Verify eager sidebar map button CSS' },
    });

    const measureSidebarMapBtn = async () =>
      page.evaluate(() => {
        const btn = document.querySelector<HTMLElement>('.xp-sidebar-map-btn');
        const head = btn?.closest('.sidebar-section-head');
        const title = head?.querySelector<HTMLElement>('.sidebar-section-title');
        const sidebar = document.querySelector<HTMLElement>('.sidebar');
        if (!btn || !title || !sidebar) return null;
        const cs = getComputedStyle(btn);
        const br = btn.getBoundingClientRect();
        const tr = title.getBoundingClientRect();
        return {
          display: cs.display,
          textDecorationLine: cs.textDecorationLine,
          whiteSpace: cs.whiteSpace,
          fontSize: parseFloat(cs.fontSize),
          backgroundColor: cs.backgroundColor,
          height: br.height,
          centerDiff: Math.abs(br.top + br.height / 2 - (tr.top + tr.height / 2)),
          sidebarOverflow: sidebar.scrollWidth - sidebar.clientWidth,
          docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          crossProjectCssLoaded: [...document.styleSheets].some((s) => /crossProject/i.test(s.href ?? '')),
        };
      });

    // Fresh Home load: neither TaskBoard nor ProjectsMapView (nor lazy crossProject.css) has been loaded yet.
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${relay.base}/`);
    const mapBtn = page.locator('.xp-sidebar-map-btn');
    await expect(mapBtn).toBeVisible();
    await expect(mapBtn).toHaveText('Cross-project map');

    const beforeClick = await measureSidebarMapBtn();
    expect(beforeClick).not.toBeNull();
    expect(beforeClick!.crossProjectCssLoaded).toBe(false);
    expect(beforeClick!.display).toBe('flex');
    expect(beforeClick!.textDecorationLine).toBe('none');
    expect(beforeClick!.whiteSpace).toBe('nowrap');
    expect(beforeClick!.fontSize).toBeLessThanOrEqual(13);
    expect(beforeClick!.centerDiff).toBeLessThanOrEqual(1.5);
    expect(beforeClick!.sidebarOverflow).toBeLessThanOrEqual(0);
    expect(beforeClick!.docOverflow).toBeLessThanOrEqual(0);

    // Check dark mode + Traditional Chinese on a fresh reload before clicking.
    await page.evaluate(() => {
      localStorage.setItem('relay:theme', 'dark');
      localStorage.setItem('relay:lang', 'zh-TW');
    });
    await page.reload();
    await expect(mapBtn).toBeVisible();
    await expect(mapBtn).toHaveText('跨專案關聯地圖');

    const beforeClickZhDark = await measureSidebarMapBtn();
    expect(beforeClickZhDark).not.toBeNull();
    expect(beforeClickZhDark!.crossProjectCssLoaded).toBe(false);
    expect(beforeClickZhDark!.display).toBe('flex');
    expect(beforeClickZhDark!.textDecorationLine).toBe('none');
    expect(beforeClickZhDark!.whiteSpace).toBe('nowrap');
    expect(beforeClickZhDark!.fontSize).toBeLessThanOrEqual(13);
    expect(beforeClickZhDark!.centerDiff).toBeLessThanOrEqual(1.5);
    expect(beforeClickZhDark!.sidebarOverflow).toBeLessThanOrEqual(0);
    expect(beforeClickZhDark!.docOverflow).toBeLessThanOrEqual(0);

    // Click once to load ProjectsMapView (and lazy crossProject.css): style metrics must not jump,
    // and `[aria-current='page']` activates the subtle surface highlight.
    await mapBtn.click();
    await expect(page).toHaveURL(/#\/projects\/map$/);
    await expect(mapBtn).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('.xp-map-node').filter({ hasText: 'Initial Style Project' })).toBeVisible();

    const afterClick = await measureSidebarMapBtn();
    expect(afterClick).not.toBeNull();
    expect(afterClick!.display).toBe(beforeClickZhDark!.display);
    expect(afterClick!.textDecorationLine).toBe(beforeClickZhDark!.textDecorationLine);
    expect(afterClick!.fontSize).toBeCloseTo(beforeClickZhDark!.fontSize, 1);
    expect(Math.abs(afterClick!.height - beforeClickZhDark!.height)).toBeLessThanOrEqual(1);
    expect(afterClick!.backgroundColor).not.toBe('rgba(0, 0, 0, 0)');
  });

  test.describe('sidebar cross-project map button on touch phone in zh-TW', () => {
    test.use({
      lang: 'zh-TW',
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    test('keeps sidebar map button styled with >=44px touch height on fresh Home load across 390px and 320px', async ({ page, relay }) => {
      const project = await relay.api<ConversationGroup>('/api/groups', { body: { name: '觸控側邊欄驗證' } });
      await relay.api(`/api/groups/${project.id}/task`, {
        method: 'PUT',
        body: { task: true, goal: '確認首次載入側邊欄跨專案關聯地圖按鈕樣式與觸控高度' },
      });

      await page.goto(`${relay.base}/`);
      await page.getByRole('button', { name: '開啟選單' }).tap();
      const mapBtn = page.locator('.xp-sidebar-map-btn');
      await expect(mapBtn).toBeVisible();
      await expect(mapBtn).toHaveText('跨專案關聯地圖');

      for (const vp of [
        { width: 390, height: 844 },
        { width: 320, height: 680 },
      ]) {
        await page.setViewportSize(vp);
        const metrics = await page.evaluate(() => {
          const btn = document.querySelector<HTMLElement>('.xp-sidebar-map-btn');
          const head = btn?.closest('.sidebar-section-head');
          const title = head?.querySelector<HTMLElement>('.sidebar-section-title');
          const sidebar = document.querySelector<HTMLElement>('.sidebar');
          if (!btn || !title || !sidebar) return null;
          const cs = getComputedStyle(btn);
          const br = btn.getBoundingClientRect();
          const tr = title.getBoundingClientRect();
          return {
            display: cs.display,
            textDecorationLine: cs.textDecorationLine,
            whiteSpace: cs.whiteSpace,
            fontSize: parseFloat(cs.fontSize),
            height: br.height,
            centerDiff: Math.abs(br.top + br.height / 2 - (tr.top + tr.height / 2)),
            sidebarOverflow: sidebar.scrollWidth - sidebar.clientWidth,
            docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            crossProjectCssLoaded: [...document.styleSheets].some((s) => /crossProject/i.test(s.href ?? '')),
          };
        });
        expect(metrics, `metrics at ${vp.width}px`).not.toBeNull();
        expect(metrics!.crossProjectCssLoaded, `crossProject.css unloaded before tap at ${vp.width}px`).toBe(false);
        expect(metrics!.display, `display at ${vp.width}px`).toBe('flex');
        expect(metrics!.textDecorationLine, `text-decoration at ${vp.width}px`).toBe('none');
        expect(metrics!.whiteSpace, `white-space at ${vp.width}px`).toBe('nowrap');
        expect(metrics!.fontSize, `font-size at ${vp.width}px`).toBeLessThanOrEqual(13);
        expect(metrics!.height, `touch height at ${vp.width}px`).toBeGreaterThanOrEqual(44);
        expect(metrics!.centerDiff, `vertical alignment at ${vp.width}px`).toBeLessThanOrEqual(1.5);
        expect(metrics!.sidebarOverflow, `sidebar overflow at ${vp.width}px`).toBeLessThanOrEqual(0);
        expect(metrics!.docOverflow, `document overflow at ${vp.width}px`).toBeLessThanOrEqual(0);
      }

      await mapBtn.tap();
      await expect(page).toHaveURL(/#\/projects\/map$/);
      await expect(page.locator('.xp-map-node').filter({ hasText: '觸控側邊欄驗證' })).toBeVisible();
    });
  });
});

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '../fixtures';
import { composer, finishedReply, send, settled } from '../support/app';
import { fakeGithub, openShared } from '../support/share';
import { withClis } from '../support/clis';

withClis('codex');

const SHARE_LINK = /^https:\/\/share\.harnessrelay\.app\/relay-e2e\/[0-9a-f]{32}$/;

/** Reads the fake gh gist directory metadata and file list. */
function fakeGist(root: string, id: string) {
  const dir = join(root, 'gists', id);
  const meta = JSON.parse(readFileSync(join(dir, 'gist.json'), 'utf8')) as {
    description: string;
    public: boolean;
    files: string[];
  };
  return { dir, meta };
}

test.describe('project sharing (multi-file secret gist)', () => {
  test('shares a project with overview, static SVG map, Kanban board, messages, active-only ledger, and linked task subpages with same-tab navigation', async ({
    page,
    context,
    relay,
  }) => {
    const captureDir = process.env.E2E_CAPTURE_DIR;
    const snap = async (p: typeof page, name: string) => {
      if (!captureDir) return;
      mkdirSync(captureDir, { recursive: true });
      await p.screenshot({ path: join(captureDir, name), fullPage: false });
    };

    // 1. Create a real project folder and a project via API with 2 tasks, dependency, card, message, and ledger entries.
    const projDir = join(relay.root, 'shared-project-folder');
    mkdirSync(projDir, { recursive: true });
    writeFileSync(join(projDir, 'README.md'), '# Release Notes\n');

    const group = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Q4 Launch Project' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: {
        task: true,
        goal: 'Ship Q4 launch cleanly across backend API and frontend UI.',
        root: projDir,
        start: 'manual',
        review: 'auto',
      },
    });

    // Create 2 task conversations inside the project and produce real replies (2 members on task1 so it has a round digest).
    const task1 = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: 'Backend API',
        groupId: group.id,
        agents: [
          { id: 'm1', name: 'Backend', provider: 'claude', role: 'Build API routes and persistence.' },
          { id: 'm1b', name: 'Reviewer', provider: 'claude', role: 'Review API contracts and edge cases.' },
        ],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: projDir },
      },
    });
    await page.goto(`${relay.base}/#/c/${task1.id}`);
    await expect(composer(page)).toBeVisible();
    await send(page, 'Implement the launch API endpoint e2e:long');
    await finishedReply(page, 'Reviewer');
    await settled(relay, task1.id);

    const task2 = await relay.api<{ id: string }>('/api/conversations', {
      body: {
        title: 'Frontend UI',
        groupId: group.id,
        agents: [{ id: 'm2', name: 'Frontend', provider: 'codex', role: 'Build the dashboard and share modal.' }],
        settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only', cwd: projDir },
      },
    });
    await page.goto(`${relay.base}/#/c/${task2.id}`);
    await expect(composer(page)).toBeVisible();
    await send(page, 'Build the launch dashboard UI');
    await finishedReply(page, 'Frontend');
    await settled(relay, task2.id);

    // Set task purposes & dependency (Frontend UI depends on Backend API).
    await relay.api(`/api/conversations/${task1.id}/task-purpose`, {
      method: 'PUT',
      body: { purpose: 'Own API routes & persistence' },
    });
    await relay.api(`/api/conversations/${task2.id}/task-purpose`, {
      method: 'PUT',
      body: { purpose: 'Own dashboard & share modal' },
    });
    await relay.api(`/api/conversations/${task2.id}/task-depends`, {
      method: 'PUT',
      body: { dependsOn: [task1.id] },
    });

    // Add a Kanban card, cross-task message, and active ledger entry.
    await relay.api(`/api/groups/${group.id}/task/cards`, {
      body: {
        title: 'Finalize API schema',
        notes: 'Ready for frontend integration',
        status: 'done',
        threadId: task1.id,
      },
    });
    await relay.api(`/api/groups/${group.id}/task/messages`, {
      body: { to: task2.id, text: 'Backend API schema is finalized and tested.' },
    });
    // Sending a named message wakes Frontend UI; wait for its reply to finish before sharing both tasks.
    await settled(relay, task2.id);
    await relay.api(`/api/groups/${group.id}/task/ledger`, {
      body: { category: 'decision', text: 'Use multi-file secret gist for project sharing.' },
    });

    // Navigate to the project page and verify the Share button in the header.
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.goto(`${relay.base}/#/task/${group.id}`);
    await expect(page.getByRole('heading', { name: 'Q4 Launch Project', level: 1 })).toBeVisible();

    const shareBtn = page.locator('.task-head-actions .task-share');
    await expect(shareBtn).toBeVisible();
    await shareBtn.click();

    const dialog = page.getByRole('dialog', { name: 'Share this project' });
    await expect(dialog).toBeVisible();
    // Both task conversations should be listed and checked by default.
    await expect(dialog.getByText('Backend API')).toBeVisible();
    await expect(dialog.getByText('Frontend UI')).toBeVisible();
    const createBtn = dialog.getByRole('button', { name: 'Create share link' });
    await expect(createBtn).toBeEnabled({ timeout: 15_000 });

    // Verify Copy as Markdown works offline and includes project goal, board card, and tasks without leaking local path.
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: relay.base }).catch(() => undefined);
    await dialog.getByRole('button', { name: 'Copy as Markdown' }).click();
    await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
    const md = await page.evaluate(() => navigator.clipboard.readText()).catch(() => '');
    if (md) {
      expect(md).toContain('# Q4 Launch Project');
      expect(md).toContain('Finalize API schema');
      expect(md).not.toContain(projDir);
    }

    await snap(page, '01-project-share-dialog.png');

    // Create the multi-page secret gist share link.
    await createBtn.click();

    await expect(dialog.getByText('Link created.')).toBeVisible({ timeout: 30_000 });
    const linkInput = dialog.getByRole('textbox', { name: 'Public link' });
    const shareUrl = await linkInput.inputValue();
    expect(shareUrl).toMatch(SHARE_LINK);
    const gistId = shareUrl.split('/').pop()!;

    // Verify the fake gist holds index.html, task-1.html, and task-2.html.
    const ghRoot = fakeGithub(relay);
    const gist = fakeGist(ghRoot, gistId);
    expect(gist.meta.public).toBe(false);
    expect(gist.meta.files.sort()).toEqual(['index.html', 'task-1.html', 'task-2.html']);
    // Ensure local project folder path is NEVER leaked into index.html.
    const indexRaw = readFileSync(join(gist.dir, 'index.html'), 'utf8');
    expect(indexRaw).not.toContain(projDir);
    expect(indexRaw).toContain('<meta name="share-kind" content="project">');

    // Open the shared project in the real site/share viewer!
    const shared = await openShared(context, ghRoot, shareUrl);
    await shared.page.setViewportSize({ width: 1280, height: 900 });
    await expect(shared.frame.getByRole('heading', { name: 'Q4 Launch Project', level: 1 })).toBeVisible({ timeout: 15_000 });
    await expect(shared.frame.getByText('Ship Q4 launch cleanly across backend API and frontend UI.')).toBeVisible();
    await expect(shared.frame.getByText('Finalize API schema')).toBeVisible();
    await expect(shared.frame.getByText('Backend API schema is finalized and tested.')).toBeVisible();
    await expect(shared.frame.getByText('Use multi-file secret gist for project sharing.')).toBeVisible();
    // Static SVG task dependency map rendered inside the hub.
    await expect(shared.frame.locator('#map svg')).toBeVisible();
    await snap(shared.page, '02-shared-project-hub.png');

    // Click into Task 1 from the hub -> navigates in the SAME tab (top hash updates to /task-1.html)!
    await shared.frame.locator('#tasks a.share-task-title', { hasText: 'Backend API' }).click();
    await expect(shared.page).toHaveURL(new RegExp(`#relay-e2e/${gistId}/task-1\\.html$`));
    await expect(shared.frame.getByText('Implement the launch API endpoint e2e:long', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(shared.frame.locator('.share-project-nav')).toContainText('Q4 Launch Project');
    // Shared project task subpages also fold long member replies to key points by default, expandable with zero JS.
    const taskReply = shared.frame.locator('.msg-agent').first();
    const taskFold = taskReply.locator('details.share-focus-fold');
    await expect(taskFold).toBeVisible();
    await expect(taskFold).not.toHaveAttribute('open', '');
    expect(await taskReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeLessThanOrEqual(200);
    await taskFold.locator('summary').click();
    await expect(taskFold).toHaveAttribute('open', '');
    expect(await taskReply.locator('.focus-answer').evaluate((el) => el.getBoundingClientRect().height)).toBeGreaterThan(600);
    await taskFold.locator('summary').click();
    await expect(taskFold).not.toHaveAttribute('open', '');
    // Multi-member task subpage includes the clean zero-JS round digest (no hint or audio actions).
    const taskDigest = shared.frame.locator('.focus-digest');
    await expect(taskDigest).toBeVisible();
    await expect(taskDigest).toContainText('This round at a glance');
    await expect(taskDigest.locator('a.focus-line')).toHaveCount(2);
    await expect(taskDigest.locator('.focus-hint')).toHaveCount(0);
    await expect(taskDigest.locator('.focus-digest-actions')).toHaveCount(0);
    await expect(taskDigest.locator('button')).toHaveCount(0);
    await snap(shared.page, '03-shared-project-task-subpage.png');

    // Navigate to Next task -> task-2.html in the same tab (single member without lead review -> no round digest).
    await shared.frame.locator('.share-project-nav a', { hasText: 'Next task' }).click();
    await expect(shared.page).toHaveURL(new RegExp(`#relay-e2e/${gistId}/task-2\\.html$`));
    await expect(shared.frame.getByText('Build the launch dashboard UI', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(shared.frame.locator('.focus-digest')).toHaveCount(0);

    // Click "← Back to ..." returns to the project hub in the same tab!
    await shared.frame.locator('.share-project-back').click();
    await expect(shared.page).toHaveURL(new RegExp(`#relay-e2e/${gistId}$`));
    await expect(shared.frame.getByRole('heading', { name: 'Q4 Launch Project', level: 1 })).toBeVisible({ timeout: 15_000 });

    await shared.page.close();

    // Verify Settings → Shared conversations lists the project share with its badge & removes it cleanly.
    await dialog.getByRole('link', { name: 'Manage in Settings' }).click();
    await expect(page.locator('#settings-shares')).toBeVisible();
    const row = page.locator('.share-row', { hasText: 'Q4 Launch Project' });
    await expect(row).toBeVisible();
    await expect(row.locator('.share-project-badge')).toHaveText('Project');
    await expect(row).toContainText('2 task chats');
    await expect(row.getByRole('link', { name: 'Open project' })).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await snap(page, '04-settings-shared-project.png');

    page.once('dialog', (d) => d.accept());
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect(row).toBeHidden();
    expect(existsSync(join(ghRoot, 'gists', gistId))).toBe(false);
  });

  test('opens ProjectShareDialog via sidebar ⋯ → Share project and stays responsive at 320px with zero horizontal overflow', async ({
    page,
    relay,
  }) => {
    const group = await relay.api<{ id: string }>('/api/groups', { body: { name: 'Mobile Share Check' } });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Verify 320px header layout and sidebar Share project action.', start: 'manual', review: 'auto' },
    });

    // Desktop sidebar ⋯ → Share project
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${relay.base}/#/`);
    const groupRow = page.locator('.group-head', { hasText: 'Mobile Share Check' });
    await expect(groupRow).toBeVisible();
    await groupRow.hover();
    await groupRow.locator('button[aria-haspopup="menu"]').click();
    await page.getByRole('menuitem', { name: 'Share project' }).click();
    await expect(page.getByRole('dialog', { name: 'Share this project' })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    // 320px phone viewport: zero horizontal overflow on project header with Share button
    await page.setViewportSize({ width: 320, height: 640 });
    await expect(page.locator('.task-head-actions .task-share')).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    expect(overflow).toBe(false);
  });

  test.describe('touch phone in zh-TW and viewer bypass security', () => {
    test.use({
      lang: 'zh-TW',
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
    });

    test('keeps ≥44px touch target on coarse-pointer phone in zh-TW and blocks SVG xlink:href / <base target="_top"> viewer bypass', async ({
      page,
      context,
      relay,
    }) => {
      // 1. Coarse-pointer touch phone in zh-TW: verify Share button meets 44x44px touch target, centers its icon cleanly, and has zero overflow.
      const group = await relay.api<{ id: string }>('/api/groups', { body: { name: '觸控分享驗證' } });
      await relay.api(`/api/groups/${group.id}/task`, {
        method: 'PUT',
        body: {
          task: true,
          goal: '確認觸控裝置分享按鈕達 44×44px、圖示水平垂直置中，且分享頁 SVG 任務圖長中文標題以「…」省略不超出卡片框。',
          start: 'manual',
          review: 'auto',
        },
      });
      const longTask = await relay.api<{ id: string }>('/api/conversations', {
        body: {
          title: '區網雙人對戰流程、輸入與大廳 QR 介面整合與 E2E 驗收',
          groupId: group.id,
          agents: [{ id: 'm1', name: 'Claude', provider: 'claude', role: 'Build game UI.' }],
          settings: { mode: 'roundtable', rounds: 1, maxHops: 4, permission: 'read-only' },
        },
      });
      await relay.api(`/api/conversations/${longTask.id}/messages`, { body: { text: '確認大廳介面' } });
      await settled(relay, longTask.id);

      await page.goto(`${relay.base}/#/task/${group.id}`);
      const shareBtn = page.locator('.task-head-actions .task-share');
      await expect(shareBtn).toBeVisible();
      const box = await shareBtn.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThanOrEqual(44);
      expect(box!.height).toBeGreaterThanOrEqual(44);
      // Icon inside the collapsed icon-only Share button MUST be centered horizontally and vertically (not left-aligned).
      const iconBox = await shareBtn.locator('svg').boundingBox();
      expect(iconBox).not.toBeNull();
      const btnCenterX = box!.x + box!.width / 2;
      const btnCenterY = box!.y + box!.height / 2;
      const iconCenterX = iconBox!.x + iconBox!.width / 2;
      const iconCenterY = iconBox!.y + iconBox!.height / 2;
      expect(Math.abs(iconCenterX - btnCenterX)).toBeLessThanOrEqual(1.5);
      expect(Math.abs(iconCenterY - btnCenterY)).toBeLessThanOrEqual(1.5);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      expect(overflow).toBe(false);

      // Share this zh-TW project and verify long CJK SVG node labels end with `…` and stay clipped inside their node <rect>.
      await shareBtn.click();
      const shareDialog = page.getByRole('dialog', { name: '把這個專案分享出去' });
      await expect(shareDialog).toBeVisible();
      const mapCheckbox = shareDialog.getByRole('checkbox', { name: '任務依賴地圖' });
      if (!(await mapCheckbox.isChecked())) await mapCheckbox.check();
      const createShare = shareDialog.getByRole('button', { name: '建立分享連結' });
      await expect(createShare).toBeEnabled({ timeout: 15_000 });
      await createShare.click();
      await expect(shareDialog.getByText('連結已建立。')).toBeVisible({ timeout: 30_000 });
      const zhShareUrl = await shareDialog.getByRole('textbox', { name: '公開連結' }).inputValue();
      const ghRoot = fakeGithub(relay);
      const zhShared = await openShared(context, ghRoot, zhShareUrl);
      try {
        await expect(zhShared.frame.locator('#map svg')).toBeVisible({ timeout: 15_000 });
        const mapCheck = await zhShared.frame.locator('#map svg').evaluate((svg) => {
          const nodes = [...svg.querySelectorAll('a, g')].filter((el) => el.querySelector('rect') && el.querySelector('text'));
          return nodes.map((node) => {
            const rect = node.querySelector('rect')!.getBoundingClientRect();
            const titleText = node.querySelector('text')!;
            const txt = titleText.textContent ?? '';
            const clipAttr = titleText.getAttribute('clip-path') ?? '';
            const textRect = titleText.getBoundingClientRect();
            return {
              txt,
              clipAttr,
              fullTitle: node.querySelector('title')?.textContent ?? '',
              overflowRight: textRect.right - rect.right,
            };
          });
        });
        expect(mapCheck.length).toBeGreaterThanOrEqual(1);
        expect(mapCheck[0]!.txt).toMatch(/…$/);
        expect(mapCheck[0]!.txt).not.toContain('...');
        expect(mapCheck[0]!.clipAttr).toContain('url(#share-node-title-');
        expect(mapCheck[0]!.fullTitle).toContain('區網雙人對戰流程');
        expect(mapCheck[0]!.overflowRight).toBeLessThanOrEqual(0.5);
      } finally {
        await zhShared.page.close();
      }

      // 2. Hostile gist with <base target="_top"> and SVG <a xlink:href="https://evil.example" target="_top">:
      //    viewer sanitizeLinks() MUST strip <base> and rewrite/block xlink:href so clicking NEVER navigates the viewer tab.
      const hostileId = 'deadbeefcafebabe0123456789abcdef';
      const hostileDir = join(ghRoot, 'gists', hostileId);
      mkdirSync(hostileDir, { recursive: true });
      writeFileSync(join(hostileDir, 'gist.json'), JSON.stringify({ description: 'Hostile', public: false, files: ['index.html'] }));
      writeFileSync(
        join(hostileDir, 'index.html'),
        '<!doctype html><html lang="en"><head><meta name="generator" content="Harness Relay"><base target="_top"><title>Hostile</title></head><body>' +
          '<svg width="120" height="40" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">' +
          '<a id="svg-evil" xlink:href="https://evil.example/phish" target="_top"><rect width="120" height="40" fill="#eee"/><text x="5" y="25">SVG Link</text></a></svg>' +
          '<a id="hash-link" href="#end">Jump</a><div id="end">End</div></body></html>',
      );
      const shared = await openShared(context, ghRoot, `https://share.harnessrelay.app/relay-e2e/${hostileId}`);
      try {
        await expect(shared.frame.locator('#svg-evil')).toBeVisible({ timeout: 15_000 });
        // <base> stripped and SVG <a> normalized to target="_blank" rel="noopener noreferrer" with xlink:href removed.
        expect(await shared.frame.locator('base').count()).toBe(0);
        expect(await shared.frame.locator('#svg-evil').getAttribute('target')).toBe('_blank');
        expect(await shared.frame.locator('#svg-evil').getAttribute('rel')).toBe('noopener noreferrer');
        expect(await shared.frame.locator('#svg-evil').getAttribute('xlink:href')).toBeNull();
        // Clicking #hash-link stays inside the frame (top URL unchanged).
        const beforeUrl = shared.page.url();
        await shared.frame.locator('#hash-link').click();
        expect(shared.page.url()).toBe(beforeUrl);
      } finally {
        await shared.page.close();
      }
    });
  });
});

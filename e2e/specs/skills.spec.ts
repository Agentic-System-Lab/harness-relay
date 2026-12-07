import { devices } from '@playwright/test';
import { expect, test } from '../fixtures';
import { composer, finishedReply, openTeamChat, replies, settled } from '../support/app';

/*
 * The message box's `/` menu: the skills of the agents a message can be for, Harness Relay's built-in
 * harness-relay-doctor first (its kind "Built-in"), each with its description cut with "…"; only the
 * skills of a member the message @mentions; and a skill picked goes to its member alone, with no team.
 */
const DOCTOR = 'harness-relay-doctor';

test.describe('skills picked with /', () => {
  test('lists the built-in doctor first with its description cut, filters by @mention, and sends to that member alone', async ({
    page,
    relay,
  }) => {
    const id = await openTeamChat(
      page,
      relay,
      [
        { name: 'Alice', provider: 'claude' },
        { name: 'Bob', provider: 'claude' },
      ],
      { mode: 'roundtable', rounds: 1, permission: 'read-only' },
    );
    const menu = page.getByRole('listbox', { name: 'Skills' });

    await composer(page).fill('/');
    await expect(menu).toBeVisible();
    const rows = menu.getByRole('option');
    await expect(rows.first().locator('.skill-name')).toHaveText(`/${DOCTOR}`);
    await expect(rows.first().locator('.skill-source')).toHaveText('Built-in');
    await expect(rows.first().locator('.skill-agent')).toHaveText('@Alice');
    await expect(rows.nth(1).locator('.skill-agent')).toHaveText('@Bob');
    // The description follows the name, cut with "…" past the menu's length; the whole of it is the row's title.
    const desc = rows.first().locator('.skill-desc');
    await expect(desc).toHaveText(/…$/);
    expect((await desc.textContent())!.length).toBeLessThanOrEqual(90);
    await expect(rows.first()).toHaveAttribute('title', /fewer tokens/);
    // Nothing in the menu is wider than the menu.
    expect(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    // Escape closes it; typing on opens it again.
    await composer(page).press('Escape');
    await expect(menu).toHaveCount(0);
    // A / anywhere but the message's start (or after its @mentions) is text: no menu, so Enter would send it.
    await composer(page).fill('ls /');
    await expect(menu).toHaveCount(0);
    await composer(page).fill('@Bob look at /d');
    await expect(menu).toHaveCount(0);

    // A message for Bob lists Bob's skills alone.
    await composer(page).fill('@Bob /har');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('.skill-agent')).toHaveText('@Bob');
    await composer(page).press('Enter');
    await expect(composer(page)).toHaveValue(`@Bob /${DOCTOR} `);
    await expect(page.locator('.follow-up-route')).toContainText(`/${DOCTOR} goes straight to Bob, with no team designed`);

    await composer(page).pressSequentially('trim my setup');
    await composer(page).press('Enter');
    const sent = page.locator('.msg-user').filter({ hasText: 'trim my setup' });
    await expect(sent.locator('.skill-tag')).toHaveText(`/${DOCTOR} · @Bob`);
    await finishedReply(page, 'Bob');
    await settled(relay, id);
    await expect(replies(page, 'Alice')).toHaveCount(0);

    // Cancelling a picked skill takes its name out of the box.
    await composer(page).fill('/');
    await rows.first().click();
    await page.getByRole('button', { name: 'Cancel the skill' }).click();
    await expect(composer(page)).toHaveValue('');
  });
});

// A phone's touch screen, in Traditional Chinese: the menu fits, rows are 44px to tap, the kind reads 內建, and a short description shows whole.
test.describe('skills picked with / on a phone', () => {
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices['Pixel 7'];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch, lang: 'zh-TW' });
  test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

  test('the menu fits the screen, a row is 44px high to tap, and the description still shows', async ({ page, relay }) => {
    await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }], { permission: 'read-only' });
    await composer(page).fill('/');
    const menu = page.getByRole('listbox', { name: '技能' });
    await expect(menu).toBeVisible();
    const box = (await menu.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const row = menu.getByRole('option').first();
    await expect(row.locator('.skill-source')).toHaveText('內建');
    // Shorter than the menu's length, the description shows whole, on a line of its own below the name.
    const desc = row.locator('.skill-desc');
    await expect(desc).toBeVisible();
    await expect(desc).toHaveText(/減少 token 消耗.*。$/);
    expect((await desc.boundingBox())!.y).toBeGreaterThan((await row.locator('.skill-name').boundingBox())!.y);
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    // A tap picks it.
    await row.tap();
    await expect(composer(page)).toHaveValue(`/${DOCTOR} `);
    await expect(page.locator('.follow-up-route')).toContainText(`/${DOCTOR} 直接交給 Claude`);
  });
});

import type { Locator } from '@playwright/test';
import { PROVIDERS, type ModelBackendsView, type Provider } from '../../src/shared/types';
import { MIN_VERSIONS } from '../../src/shared/cliVersions';
import { expect, test } from '../fixtures';
import {
  DESIGN_MS,
  awaitingPlan,
  finishedReply,
  openSettingsCategory,
  openTeamChat,
  openToolCategory,
  replies,
  send,
  startChat,
  confirmTeam,
} from '../support/app';
import { belowFull, chatWith, CLIS, eachCli, faked, member, OPEN, SIGNED_IN, withClis, withEveryCli } from '../support/clis';
import { notInstalledBut } from '../support/fake-cli';
import { APPS_ITEMS, LIBRARY_ITEMS, itemHref, itemId, itemTab, type SettingsItem } from '../../src/web/route';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('Recommended kits, Common apps, and Tool library sit together in Tools, each at its own address, a draft kept while another category shows', async ({
  page,
  relay,
}) => {
  await page.goto(relay.base + '/#/settings');
  const nav = page.getByRole('navigation', { name: 'Settings categories' });
  const category = (name: string) => nav.getByRole('link', { name, exact: true });
  await category('Tools').click();
  await expect(page).toHaveURL(/#\/settings\/apps$/);
  await expect(category('Tools')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#recommended-tools')).toBeVisible();
  const card = page.getByRole('region', { name: 'Common apps' });
  await expect(card).toBeVisible();
  await expect(page.getByRole('region', { name: 'Tool library' })).toBeVisible();
  const rows = card.locator('.common-apps .app-row');
  await expect(rows).toHaveCount(11);
  const groups = card.locator('.common-apps > section');
  const categories = [
    ['Mail and calendar', ['Mail', 'Calendar']],
    ['Team messaging', ['Microsoft Teams', 'Slack']],
    ['Documents and notes', ['Google Drive', 'Notion', 'Heptabase', 'Obsidian']],
    ['Development and browsing', ['GitHub', 'Browser', 'Computer (Cua)']],
  ] as const;
  await expect(groups.locator('h4')).toHaveText(categories.map(([name]) => name));
  for (const [name, apps] of categories) {
    await expect(card.getByRole('region', { name, exact: true }).locator('.app-row-copy > strong:visible')).toHaveText([...apps]);
  }
  // Device and account tools can be selected for a chat from their service row.
  for (const name of ['Mail', 'Calendar', 'GitHub', 'Obsidian', 'Browser', 'Computer (Cua)']) {
    await expect(rows.and(page.getByRole('listitem', { name, exact: true })).locator('.app-chat-access')).toHaveCount(1);
  }
  // Hosted apps offer account management. Direct actions need a grant before showing their own assistant selector.
  for (const name of ['Google Drive', 'Microsoft Teams', 'Slack', 'Notion', 'Heptabase']) {
    await expect(rows.and(page.getByRole('listitem', { name, exact: true })).locator('.app-chat-access')).toHaveCount(0);
  }

  // The tool library, also under Tools: a draft there stays while Advanced shows, and Back returns to it.
  await page.goto(relay.base + '/#/settings/tools');
  await expect(category('Tools')).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#settings-tools .app-chat-access')).toHaveCount(0);
  const memory = await openToolCategory(page, 'Memory');
  const field = memory.getByRole('textbox', { name: 'Memory: All members' });
  await field.fill('Unfinished draft');
  await category('Advanced').click();
  await expect(page).toHaveURL(/#\/settings\/advanced$/);
  await expect(field).toBeHidden();
  await page.goBack();
  await expect(page).toHaveURL(/#\/settings\/tools$/);
  await expect(field).toHaveValue('Unfinished draft');
  await page.reload();
  await expect(page.getByRole('region', { name: 'Tool library' })).toBeInViewport();
  await expect(category('Tools')).toHaveAttribute('aria-current', 'page');
});

test('each row of Apps and tools has an address of its own, which opens it in its category at the top of the view', async ({
  page,
  relay,
}) => {
  /** Each row as the page names it: Common apps' rows, then the tool library's parts. */
  const names: Record<SettingsItem, string> = {
    mail: 'Mail',
    calendar: 'Calendar',
    teams: 'Microsoft Teams',
    slack: 'Slack',
    drive: 'Google Drive',
    notion: 'Notion',
    heptabase: 'Heptabase',
    obsidian: 'Obsidian',
    github: 'GitHub',
    browser: 'Browser',
    computer: 'Computer (Cua)',
    mcp: 'MCP servers',
    skills: 'Skills',
    memory: 'Memory',
    jobs: 'Background jobs',
    ui: 'Interactive replies',
    cost: 'Token cost optimization',
    guard: 'Action guard',
    hooks: 'Hooks',
    checks: 'Default team checks',
  };
  const nav = page.getByRole('navigation', { name: 'Settings categories' });
  /**
   * Whether a row is at the top of the view (the cards' scroll margin, 16 pixels), or whole in view with the
   * page scrolled to its end (the last rows of a category, which cannot scroll higher), else how far.
   */
  const atTop = (row: Locator) => async () => {
    const scroller = page.locator('.settings-page');
    const [top, view, end] = await Promise.all([
      row.boundingBox(),
      scroller.boundingBox(),
      scroller.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 1),
    ]);
    const gap = Math.round(top!.y - view!.y);
    if (gap >= 0 && gap <= 24) return 'at the top';
    return end && gap > 0 && top!.y + top!.height <= view!.y + view!.height ? 'at the top' : gap;
  };
  // A bookmark: the page opens at the row, unfolded, its title focused.
  await page.goto(relay.base + '/#/settings/apps/computer');
  const computer = page.locator('#settings-apps').getByRole('listitem', { name: 'Computer (Cua)', exact: true });
  await expect(computer.locator(':scope > details')).toHaveAttribute('open', '');
  await expect(computer.locator(':scope > details > summary')).toBeFocused();
  // Then every row, one link after another, each in its category, the others' state kept.
  for (const item of [...APPS_ITEMS, ...LIBRARY_ITEMS]) {
    await page.evaluate((hash) => (location.hash = hash), itemHref(item));
    const apps = itemTab(item) === 'apps';
    await expect(nav.getByRole('link', { name: 'Tools', exact: true })).toHaveAttribute('aria-current', 'page');
    const row = apps
      ? page.locator('#settings-apps').getByRole('listitem', { name: names[item], exact: true })
      : page.locator('#settings-tools .library-category').and(page.getByRole('group', { name: names[item], exact: true }));
    await expect(row, item).toHaveAttribute('id', itemId(item));
    await expect(apps ? row.locator(':scope > details') : row, item).toHaveAttribute('open', '');
    // The focus on its title, or on the row where it shows none (Notion and Heptabase, not connected here).
    const title = row.locator(apps ? ':scope > details > summary' : ':scope > summary');
    await expect(item === 'notion' || item === 'heptabase' ? row : title, item).toBeFocused();
    await expect.poll(atTop(row), { message: item }).toBe('at the top');
  }
  // A row this version does not have: the card in its category, nothing opened.
  await page.evaluate(() => (location.hash = '#/settings/tools/nope'));
  await expect(nav.getByRole('link', { name: 'Tools', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#settings-tools')).toBeInViewport();
});

test.describe('assistant setup on a fresh installation', () => {
  test.use({ missingClis: PROVIDERS, lang: 'zh-TW', signIn: false });

  test('waits for assistant status and opens the first setup choices', async ({ page, relay }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/api\/providers(?:\?|$)/, async (route) => {
      await gate;
      await route.continue();
    });
    const overview = page.locator('#settings-overview');
    try {
      await page.goto(`${relay.base}/#code=${await relay.newSignInCode()}`);
      await page.getByRole('link', { name: '設定', exact: true }).click();
      await expect(overview.getByRole('heading', { name: '可用的成員' })).toBeInViewport();
      await expect(overview.getByRole('status')).toHaveText('檢查中…');
      await expect(overview.getByText('需要安裝')).toHaveCount(0);
    } finally {
      release();
    }
    // None ready: the members to add are listed at once, each with what it needs and Connect; Lead member stays hidden.
    await expect(overview.getByRole('status')).toHaveText('還沒有成員。');
    await expect(page.locator('#settings-lead')).toHaveCount(0);
    await expect(overview.getByRole('button', { name: '＋ 加入成員' })).toHaveAttribute('aria-expanded', 'true');
    await expect(overview.getByRole('listitem').filter({ hasText: 'OpenAI Codex' })).toContainText(/需要安裝|查看安裝需求/);
    const setup = overview.getByRole('link', { name: '連接 OpenAI Codex' });
    await expect(setup).toBeVisible();
    await setup.press('Enter');
    await expect(page.locator('#settings-codex .section-title a')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#settings-codex :focus')).toHaveCount(1);
    await expect(page.locator('#settings-codex')).toBeInViewport();
    // Navigating directly to #/settings/lead still reveals the Lead member card.
    await page.goto(`${relay.base}/#/settings/lead`);
    await expect(page.locator('#settings-lead')).toBeVisible();
  });
});

test.describe('first ready member becomes lead automatically', () => {
  // OpenCode, then Goose: the first ready, unless its runs below full access are refused here.
  test.use({ openBackend: false, missingClis: PROVIDERS.filter((p) => p !== 'opencode' && p !== 'goose') });

  test('hides Lead member while none are ready, then reveals it with the first ready member that runs below full access here selected', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings`);
    await expect(page.locator('#settings-overview').getByRole('status')).toHaveText('No members yet.');
    await expect(page.locator('#settings-lead')).toHaveCount(0);

    // Connect a model backend so OpenCode and Goose become ready members.
    const backends = page.locator('#settings-backends');
    await backends.locator('.backend-keys > summary').click();
    await backends.getByLabel('OpenAI API keys').fill('sk-test-lead-first-member');
    await backends.locator('.backend-keys').getByRole('button', { name: 'Save', exact: true }).first().click();

    // Lead member card appears automatically. The lead member's runs are all read-only, so it is never
    // one whose runs below full access are refused here: OpenCode on Linux, an open agent on Windows or
    // without Harness Relay's own sandbox.
    const lead = page.locator('#settings-lead');
    await expect(lead).toBeVisible();
    const adopted = (['opencode', 'goose'] as const).find((p) => belowFull(p));
    const leadSelect = lead.getByRole('combobox', { name: 'Lead member' });
    if (adopted) {
      await expect(leadSelect).toHaveValue(adopted);
      await expect(lead.locator('.warn-line')).toHaveCount(0);
    } else {
      // None adopted: the lead member stays the default, Claude Code, which is not installed here, and the card says so.
      await expect(leadSelect).toHaveValue('claude');
      await expect(lead.locator('.warn-line')).toBeVisible();
    }
    expect((await relay.api<{ lead: { provider: string } }>('/api/settings')).lead.provider).toBe(adopted ?? 'claude');
  });
});

test.describe('a CLI that is not signed in', () => {
  eachCli(SIGNED_IN, (cli) => {
    test.describe(() => {
      test.use({ serverEnv: { E2E_FAKE_SIGNED_OUT: cli.provider } });
      // Claude Code's test checks that Codex stays signed in: install it too (the others check Claude Code).
      if (cli.provider === 'claude') withClis('codex');

      test(`${cli.provider}: shows as signed out in Settings and the sidebar, and its reply says why`, async ({ page, relay }) => {
        // Another CLI stays signed in.
        const other = SIGNED_IN.find((c) => c.provider === (cli.provider === 'claude' ? 'codex' : 'claude'))!;
        await expect(page.locator(`.provider-health a[href="#/settings/${cli.provider}"]`)).toHaveAttribute(
          'title',
          `${cli.label} · Not signed in`,
        );
        await expect(page.locator(`.provider-health a[href="#/settings/${other.provider}"]`)).toHaveAttribute(
          'title',
          new RegExp(`^${escape(other.label)} · Signed in`),
        );
        // Its dot leads to its card (not in Settings' list of members while it is not ready).
        await page.locator(`.provider-health a[href="#/settings/${cli.provider}"]`).click();
        const card = page.locator(`#settings-${cli.provider}`);
        await expect(card).toBeInViewport();
        const head = card.locator('.account-block').first().locator('.account-head');
        await expect(head).toContainText('Not signed in');
        // Nothing of the CLI's own words after it (Codex's "Not logged in"). (Elsewhere on the card,
        // a CLI whose models it asks for may say why it could not list them.)
        if (cli.signedOutError) await expect(head).not.toContainText(cli.signedOutError);
        await expect(card.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();

        await openTeamChat(page, relay, [member(cli)]);
        await send(page, 'Anyone there?');
        if (cli.signedOutError) await expect(replies(page, cli.name).last().locator('.msg-error')).toContainText(cli.signedOutError);
        else await expect(replies(page, cli.name).last().locator('.msg-error')).not.toBeEmpty();
      });
    });
  });
});

test.describe('a CLI that is not installed', () => {
  // Left out, as they are by default (the CLIs installed here are Claude Code, Codex and Grok).
  test.use({ missingClis: [...new Set<Provider>([...notInstalledBut(['codex', 'grok']), 'copilot', 'antigravity'])] });

  test('shows so in Settings and the sidebar', async ({ page }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const overview = page.locator('#settings-overview');
    await expect(overview).toBeInViewport();
    await expect(overview.getByRole('link', { name: 'Anthropic Claude Code Ready' })).toBeVisible();
    // Not ready: neither in the list nor with a card of its own, until ＋ Add a member lists it.
    const copilot = overview.getByRole('link', { name: 'Connect GitHub Copilot' });
    await expect(copilot).toBeHidden();
    await expect(page.locator('#settings-copilot')).toBeHidden();
    const add = overview.getByRole('button', { name: '＋ Add a member' });
    await add.click();
    await expect(page.locator('#settings-copilot')).toBeVisible();
    // Closed again: the list and the cards it showed go.
    await add.click();
    await expect(add).toHaveAttribute('aria-expanded', 'false');
    await expect(copilot).toBeHidden();
    await expect(page.locator('#settings-copilot')).toBeHidden();
    await add.click();
    await expect(overview.getByRole('listitem').filter({ hasText: 'GitHub Copilot' })).toContainText(
      /Needs installation|View install requirements/,
    );
    await expect(overview.getByRole('listitem').filter({ hasText: 'GitHub Copilot' })).toContainText('Not ready yet');
    await copilot.click();
    await expect(page.locator('#settings-copilot')).toBeInViewport();
    for (const c of SIGNED_IN.filter((x) => x.provider === 'copilot' || x.provider === 'antigravity')) {
      await expect(page.locator(`.provider-health .health.off[href="#/settings/${c.provider}"]`)).toHaveAttribute(
        'title',
        `${c.label} · Not installed`,
      );
      await expect(page.locator(`#settings-${c.provider} .provider-head .pill`)).toHaveText('Not installed');
    }
  });
});

test.describe('a CLI older than Harness Relay supports', () => {
  // Its fake says 0.0.1 and fails at anything else, as Codex 0.27 does without a terminal.
  test.use({ serverEnv: { E2E_FAKE_TOO_OLD: 'codex' } });

  test('says so in Settings and the sidebar, offers a current one, and its turn says which version it needs; it is asked nothing but its version', async ({
    page,
    relay,
  }) => {
    const min = MIN_VERSIONS.codex!;
    await expect(page.locator('.provider-health a[href="#/settings/codex"]')).toHaveAttribute(
      'title',
      'OpenAI Codex · Too old: needs an update',
    );
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const overview = page.locator('#settings-overview');
    await overview.getByRole('button', { name: '＋ Add a member' }).click();
    await expect(overview.getByRole('listitem').filter({ hasText: 'OpenAI Codex' })).toContainText('Needs an update');
    await overview.getByRole('link', { name: 'Connect OpenAI Codex' }).click();
    const card = page.locator('#settings-codex');
    await expect(card.locator('.provider-head .pill')).toHaveText('Too old');
    await expect(card.locator('.provider-head')).toContainText('v0.0.1');
    await expect(card.locator('.warn-line').first()).toContainText(
      `OpenAI Codex 0.0.1 is older than Harness Relay supports (it needs ${min} or later), so nothing runs on it.`,
    );
    await expect(card.locator('.warn-line').first()).toContainText('Your own copy stays as it is');
    // Another copy, in Harness Relay's own folder (not clicked: it would download Codex).
    await expect(card.getByRole('button', { name: 'Install OpenAI Codex', exact: true })).toBeVisible();
    await expect(card.locator('.account-block').first().locator('.account-head .pill')).toHaveText('Too old');
    await expect(card.getByRole('button', { name: 'Sign in', exact: true })).toBeDisabled();

    const codex = SIGNED_IN.find((c) => c.provider === 'codex')!;
    await openTeamChat(page, relay, [member(codex)]);
    await send(page, 'Anyone there?');
    await expect(replies(page, codex.name).last().locator('.msg-error')).toContainText(
      `OpenAI Codex 0.0.1 is too old: Harness Relay needs ${min} or later.`,
    );
    // Not its sign-in, usage, models or a turn: only its version.
    expect(relay.fakeLog().filter((e) => e.cli === 'codex' && e.args && e.args.join(' ') !== '--version')).toEqual([]);
  });
});

test.describe('an open agent without a model backend', () => {
  test.use({ openBackend: false });
  withClis(
    ...faked(OPEN)
      .slice(0, 1)
      .map((c) => c.provider),
  );

  test('is not ready, and its turn says to set one up', async ({ page, relay }) => {
    const cli = faked(OPEN)[0];
    test.skip(!cli, 'no open agent has a fake written yet');
    await expect(page.locator(`.provider-health a[href="#/settings/${cli!.provider}"]`)).toHaveAttribute(
      'title',
      `${cli!.label} · Model access not set up`,
    );
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const overview = page.locator('#settings-overview');
    await overview.getByRole('button', { name: '＋ Add a member' }).click();
    await expect(overview.getByRole('listitem').filter({ hasText: cli!.label })).toContainText('Set up model connections');
    await overview.getByRole('link', { name: `Connect ${cli!.label}` }).press('Enter');
    await expect(page.locator('#settings-backends .section-title a')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('#settings-backends :focus')).toHaveCount(1);
    await expect(page.locator('#settings-backends')).toBeInViewport();
    const card = page.locator(`#settings-${cli!.provider}`);
    await expect(card.locator('.provider-head .pill')).toHaveText('Not ready');
    await expect(card).toContainText('No model connection set up yet (Settings → Members → Model connections)');

    await chatWith(page, relay, cli!);
    await send(page, 'Anyone there?');
    await expect(replies(page, cli!.name).last().locator('.msg-error')).toContainText(`${cli!.label} has no model.`);
  });
});

test.describe('settings', () => {
  // Every CLI installed: the others' tests leave all but Claude Code (Codex and Grok, here) and their own out.
  test.describe(() => {
    withEveryCli();

    test('each CLI is found, with its version, and signed in', async ({ page }) => {
      await page.getByRole('link', { name: 'Settings', exact: true }).click();
      await expect(page.getByRole('heading', { name: 'Settings', exact: true, level: 1 })).toBeVisible();
      // Each CLI whose fake is written, with its version: signed in, or for an open agent ready on the
      // test's fake endpoint. Those whose fake is not written yet are not installed here.
      for (const cli of CLIS) {
        const card = page.locator(`#settings-${cli.provider}`);
        await expect(card.locator('.provider-head')).toContainText(cli.label);
        if (!cli.implemented) {
          await expect(card.locator('.provider-head .pill')).toHaveText('Not installed');
          continue;
        }
        await expect(card.locator('.provider-head')).toContainText(cli.version);
        if (cli.open) await expect(card.locator('.provider-head .pill')).toHaveText('Ready');
        else await expect(card).toContainText('Signed in');
      }
      await expect(page.locator('#settings-claude')).toContainText('e2e@example.com');
      // The sidebar's health dots say the same; the open agents get a dot only once installed.
      for (const cli of faked(CLIS)) {
        const dot = page.locator(`.provider-health .health.ok[href="#/settings/${cli.provider}"]`);
        await expect(dot).toBeVisible();
        if (cli.open) await expect(dot).toHaveAttribute('title', `${cli.label} · Model access set up`);
      }
      for (const cli of SIGNED_IN.filter((c) => !c.implemented)) {
        await expect(page.locator(`.provider-health .health.off[href="#/settings/${cli.provider}"]`)).toHaveAttribute(
          'title',
          `${cli.label} · Not installed`,
        );
      }
      const dots = SIGNED_IN.length + faked(OPEN).length;
      await expect(page.locator('.provider-health .health')).toHaveCount(dots);
      // Dots alone on one line, with how many are ready; their names beside them when asked for, kept after a reload.
      const toggle = page.locator('.provider-health .health-toggle');
      await expect(toggle).toHaveText(`${faked(CLIS).length}/${dots} ready`);
      const nameWidth = async () =>
        (await page.locator('.provider-health a[href="#/settings/grok"] .health-name').boundingBox())?.width ?? 0;
      expect(await nameWidth()).toBeLessThanOrEqual(1);
      await toggle.click();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator('.provider-health a[href="#/settings/grok"]')).toContainText('xAI Grok');
      await expect.poll(nameWidth).toBeGreaterThan(10);
      await page.reload();
      await expect(page.locator('.provider-health .health-toggle')).toHaveAttribute('aria-expanded', 'true');
    });
  });

  test("a CLI's executable path can be set, and a wrong one shows it as missing", async ({ page }) => {
    await page.goto(page.url().replace(/#.*$/, '#/settings/grok'));
    const card = page.locator('#settings-grok');
    // The version can arrive before the settings, which populate the executable field and
    // enable the account's Rename button. Typing sooner lets the saved path overwrite the edit.
    await expect(card.locator('.provider-head')).toContainText('v1.0.999');
    await expect(card.getByRole('button', { name: 'Rename', exact: true })).toBeEnabled();
    const executable = card.locator('details.sub').filter({ has: page.locator('summary', { hasText: 'Executable' }) });
    await executable.locator('summary').click();
    const bin = executable.getByRole('textbox', { name: 'Executable' });
    const save = executable.getByRole('button', { name: 'Save', exact: true });
    await bin.fill('/no/such/grok');
    await expect(save).toBeEnabled();
    await bin.press('Enter');
    // The server looks for it again at that path (a process started): on a busy runner, more than a moment.
    await expect(card.locator('.provider-head .pill')).toHaveText('Not installed', { timeout: 30_000 });
    await expect(card).toContainText('/no/such/grok');

    await bin.fill('');
    await expect(save).toBeEnabled();
    await bin.press('Enter');
    await expect(card.locator('.provider-head')).toContainText('v1.0.999');
  });

  test("the Tool library links to the members, whose rows lead to each member's card", async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings/tools');
    const link = page.locator('#settings-tools').getByRole('link', { name: 'Open member settings' });
    await expect(link).toHaveAttribute('href', '#/settings/agents');
    await link.click();
    await expect(
      page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link', { name: 'Members', exact: true }),
    ).toHaveAttribute('aria-current', 'page');
    const overview = page.locator('#settings-overview');
    await expect(overview).toBeInViewport();
    await overview.getByRole('link', { name: /^OpenAI Codex/ }).click();
    await expect(page).toHaveURL(/#\/settings\/codex$/);
    await expect(page.locator('#settings-codex')).toContainText('this CLI loads by itself');
    await page.goBack();
    await expect(page).toHaveURL(/#\/settings\/agents$/);
    await expect(overview).toBeInViewport();
  });

  test("Settings' seven categories show one at a time, each with its first sentence, kept on the left as the page scrolls; a card's address opens its category", async ({
    page,
    relay,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const nav = page.getByRole('navigation', { name: 'Settings categories' });
    const category = (name: string) => nav.getByRole('link', { name, exact: true });
    await expect(nav.getByRole('link')).toHaveText([
      'Members',
      'Teams',
      'Tools',
      'Notifications',
      'Appearance',
      'Advanced',
      'Plan & license',
    ]);
    // Members first: the members who can start, then the lead member.
    await expect(category('Members')).toHaveAttribute('aria-current', 'page');
    const members = page.getByRole('region', { name: 'Members', exact: true });
    await expect(members.locator('.settings-category-head')).toContainText('The members who can start working are listed here.');
    await expect(page.locator('#settings-lead')).toBeVisible();
    await expect(page.locator('#settings-overview')).toBeVisible();
    // The members who can start first, as the sentence says, then the lead member (one of them).
    const [list, lead] = await Promise.all([
      page.locator('#settings-overview').boundingBox(),
      page.locator('#settings-lead').boundingBox(),
    ]);
    expect(list!.y + list!.height).toBeLessThanOrEqual(lead!.y);
    await expect(page.locator('#settings-language')).toBeHidden();
    // Another category: its cards alone, from its top.
    await category('Advanced').click();
    await expect(page).toHaveURL(/#\/settings\/advanced$/);
    await expect(members).toBeHidden();
    const advanced = page.getByRole('region', { name: 'Advanced', exact: true });
    await expect(advanced.locator('.settings-category-head')).toContainText(
      'Voice input, sandboxes, Labs and other things you rarely change.',
    );
    // The version first, then the default folder; Labs last.
    const cards = advanced.locator(':scope > .card');
    await expect(cards.first()).toHaveAttribute('id', 'settings-version');
    await expect(cards.nth(1)).toHaveAttribute('id', 'settings-cwd');
    await expect(cards.last()).toHaveAttribute('id', 'settings-labs');
    // The categories stay in view as the long column scrolls.
    await page.locator('.settings-page').evaluate((el) => el.scrollTo(0, el.scrollHeight));
    await expect(category('Advanced')).toBeInViewport();
    // Each category, picked with the page scrolled down, shows from its top: its name and first sentence in
    // view (Apps and Notifications too, whose address is also their first card's).
    for (const name of ['Teams', 'Tools', 'Notifications', 'Appearance', 'Members', 'Advanced', 'Plan & license']) {
      await page.locator('.settings-page').evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await category(name).click();
      await expect(category(name)).toHaveAttribute('aria-current', 'page');
      const head = page.getByRole('region', { name, exact: true }).locator('.settings-category-head');
      await expect(head).toBeInViewport();
      await expect.poll(() => page.locator('.settings-page').evaluate((el) => el.scrollTop)).toBe(0);
    }
    // A card's address: its category, the card at the top.
    await page.goto(relay.base + '/#/settings/templates');
    await expect(category('Teams')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#settings-templates')).toBeInViewport();
    await expect(page.locator('#settings-templates .preset-row')).toBeVisible();
    await page.goto(relay.base + '/#/settings/voice');
    await expect(category('Advanced')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#settings-voice')).toBeInViewport();
    // Guided tour lives in Settings' top-right header (not as a card under Appearance).
    await page.goto(relay.base + '/#/settings/appearance');
    await expect(category('Appearance')).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('#settings-category-appearance #settings-tour')).toHaveCount(0);
    await expect(page.locator('.page-title-actions #settings-tour')).toHaveText('Guided tour');
    await expect(page.locator('.page-title-actions #settings-tour')).toBeInViewport();
    await page.goto(relay.base + '/#/settings/tour');
    await expect(page.locator('#settings-tour')).toBeInViewport();
    // Settings that come late (half a second on a slow computer) leave a category where the reader has
    // scrolled it by then: its top was shown once, as its link was followed.
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/settings', async (route) => {
      await held;
      await route.continue();
    });
    await page.goto(relay.base + '/#/settings/advanced');
    await page.reload();
    await expect(page.locator('#settings-labs')).toBeVisible();
    // The card that waits for the settings.
    const sessions = page.locator('#settings-sessions');
    await expect(sessions).toHaveCount(0);
    const scroller = page.locator('.settings-page');
    await scroller.evaluate((el) => el.scrollTo(0, 400));
    release();
    await expect(sessions).toBeAttached();
    // The page's effects, which follow the cards.
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50))));
    expect(await scroller.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(400);
    await page.unroute('**/api/settings');
  });

  test('on a phone, the categories are a row above the cards, each a touch target', async ({ page, relay }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(relay.base + '/#/settings');
    const nav = page.getByRole('navigation', { name: 'Settings categories' });
    const links = nav.getByRole('link');
    await expect(links).toHaveCount(7);
    const boxes = await links.evaluateAll((all) =>
      all.map((a) => a.getBoundingClientRect()).map((r) => ({ top: r.top, height: r.height })),
    );
    expect(new Set(boxes.map((b) => Math.round(b.top))).size).toBe(1);
    for (const b of boxes) expect(b.height).toBeGreaterThanOrEqual(44);
    // Above the cards, not beside them.
    const [row, list] = await Promise.all([nav.boundingBox(), page.locator('#settings-overview').boundingBox()]);
    expect(list!.y).toBeGreaterThan(row!.y + row!.height);
    await nav.getByRole('link', { name: 'Advanced', exact: true }).click();
    await expect(page.locator('#settings-labs')).toBeVisible();
    await expect(page.locator('#settings-lead')).toBeHidden();
  });

  test('the language can be switched, and the choice is kept', async ({ page, relay }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    // Visiting Teams first loads English built-in templates; switching language refreshes them live without reload.
    await openSettingsCategory(page, 'Teams');
    await expect(page.locator('#settings-templates .preset-card', { hasText: 'Three-way debate' })).toBeVisible();
    await openSettingsCategory(page, 'Appearance');
    const languages = page.locator('#settings-language');
    await languages.getByRole('radio', { name: '繁體中文' }).click();
    await expect(page.getByRole('heading', { name: '設定', exact: true, level: 1 })).toBeVisible();
    const nav = page.getByRole('navigation', { name: '設定分類' });
    await nav.getByRole('link', { name: '團隊', exact: true }).click();
    await expect(page.locator('#settings-templates .preset-card', { hasText: '三方辯論' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('heading', { name: '設定', exact: true, level: 1 })).toBeVisible();
    await expect(nav.getByRole('link')).toHaveText(['成員', '團隊', '工具', '通知', '外觀', '進階', '方案與授權']);
    await page.goto(relay.base + '/#/settings/backends');
    const title = page.locator('#settings-backends .section-title');
    await expect(title).toHaveAccessibleName('模型連線');
    const backends = page.locator('#settings-backends');
    await expect(backends.locator('.backend-keys > summary', { hasText: '開源成員的 API Key' })).toBeVisible();
    await expect(backends.locator('summary', { hasText: '自訂端點' })).toBeVisible();
    await nav.getByRole('link', { name: '外觀', exact: true }).click();
    await languages.getByRole('radio', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: 'Settings', exact: true, level: 1 })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link')).toHaveText([
      'Members',
      'Teams',
      'Tools',
      'Notifications',
      'Appearance',
      'Advanced',
      'Plan & license',
    ]);
    await openSettingsCategory(page, 'Teams');
    await expect(page.locator('#settings-templates .preset-card', { hasText: 'Three-way debate' })).toBeVisible();
    await page.goto(relay.base + '/#/settings/backends');
    await expect(title).toHaveAccessibleName('Model connections');
    await expect(backends.locator('.backend-keys > summary', { hasText: 'API keys for open-source members' })).toBeVisible();
    await expect(backends.locator('summary', { hasText: 'Custom endpoints' })).toBeVisible();
  });

  test("an endpoint's selected models appear in the assistant's model menu", async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings/backends');
    const card = page.locator('#settings-backends');
    const endpoints = card.locator('details', { has: page.locator('summary', { hasText: 'Custom endpoints' }) });
    const summary = endpoints.locator('summary', { hasText: 'Custom endpoints' });
    const add = endpoints.getByRole('button', { name: /Add endpoint/ });
    await expect(card.locator('.backend-keys > summary', { hasText: 'API keys for open-source members' })).toBeVisible();
    await expect(card.getByText(/OpenCode, Goose, Cline, OpenHands and Pi can use/)).toBeVisible();
    await expect(card.getByText(/plus Anthropic Claude Code, OpenAI Codex, xAI Grok and GitHub Copilot/)).toBeVisible();
    const keys = card.locator('.backend-keys');
    await expect(keys).not.toHaveAttribute('open', '');
    await expect(card.getByLabel('OpenAI API keys')).toBeHidden();
    await keys.locator('summary').press('Enter');
    await expect(card.getByLabel('OpenAI API keys')).toBeVisible();
    await keys.locator('summary').press('Space');
    await expect(card.getByLabel('OpenAI API keys')).toBeHidden();
    await expect(endpoints).not.toHaveAttribute('open', '');
    await expect(add).toBeHidden();
    await summary.press('Enter');
    await add.click();

    const load = endpoints.getByRole('button', { name: 'Load models' });
    await expect(load).toBeDisabled();
    await endpoints.getByLabel('Name', { exact: true }).fill('Lab');
    const address = endpoints.getByLabel('Base URL');
    const key = endpoints.getByLabel('API key (optional)');
    await address.fill(relay.fakeEndpoint.url + '/previous');
    await key.fill('fixture-key-for-previous-address');
    await address.fill(relay.fakeEndpoint.url + '/previous/');
    await expect(key).toHaveValue('fixture-key-for-previous-address');
    await address.clear();
    await address.fill(relay.fakeEndpoint.url);
    await expect(key).toBeEmpty();
    await load.click();
    const [first, second] = relay.fakeEndpoint.models;
    const unlisted = relay.fakeEndpoint.unlistedModel;
    const pick = (id: string) => endpoints.getByRole('checkbox', { name: id, exact: true });
    await pick(first).check();
    await expect(pick(second)).not.toBeChecked();
    await expect(pick(unlisted)).toHaveCount(0);
    await endpoints.locator('summary', { hasText: 'Enter model IDs manually' }).click();
    await endpoints.getByLabel('Model names (one per line)').fill(unlisted);
    const save = endpoints.getByRole('button', { name: 'Save', exact: true });
    await save.click();

    const lab = endpoints.locator('.field', { has: page.getByText('lab/…', { exact: true }) });
    await expect(lab).toContainText(unlisted);
    await page.reload();
    await expect(add).toBeHidden();
    await summary.click();
    await lab.getByRole('button', { name: 'Edit' }).click();
    await load.click();
    await expect(pick(first)).toBeChecked();
    await expect(pick(unlisted)).toBeChecked();
    await pick(second).check();
    await pick(first).uncheck();
    await save.click();
    await expect(lab).toContainText(second);

    const claude = page.locator('#settings-claude');
    await claude.locator('summary', { hasText: 'Default model and reasoning effort' }).click();
    const models = claude.getByRole('combobox', { name: 'Model', exact: true });
    await expect(models.locator(`option[value="lab/${second}"]`)).toHaveCount(1);
    await expect(models.locator(`option[value="lab/${unlisted}"]`)).toHaveCount(1);
    await expect(models.locator(`option[value="lab/${first}"]`)).toHaveCount(0);
  });

  test('saving manually entered model IDs checks them before creating or updating an endpoint', async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings/backends');
    const card = page.locator('#settings-backends');
    await card.locator('summary', { hasText: 'Custom endpoints' }).click();
    await card.getByRole('button', { name: /Add endpoint/ }).click();
    const manual = card.locator('summary', { hasText: 'Enter model IDs manually' });
    const ids = card.getByLabel('Model names (one per line)');
    const endpointName = card.getByLabel('Name', { exact: true });
    const save = card.locator('details').getByRole('button', { name: 'Save', exact: true });
    const savedEndpoint = async () => (await relay.api<ModelBackendsView>('/api/backends')).endpoints.find((e) => e.id === 'manual');
    const missing = 'missing-model';
    const { url, unlistedModel, models } = relay.fakeEndpoint;
    await endpointName.fill('Manual');
    await card.getByLabel('Base URL').fill(url);
    await manual.click();
    await ids.fill(missing);
    await save.click();
    const error = card.locator('.error-line');
    await expect(error).toContainText(missing);
    await expect(ids).toHaveValue(missing);
    await expect(endpointName).toHaveValue('Manual');
    expect(await savedEndpoint()).toBeUndefined();

    // The list omits this model, but GET /models/<id> confirms it.
    await ids.fill(unlistedModel);
    await save.click();
    const row = card.locator('.field', { has: page.getByText('manual/…', { exact: true }) });
    await expect(row).toContainText(unlistedModel);
    await row.getByRole('button', { name: 'Edit' }).click();
    await endpointName.fill('Renamed');
    await manual.click();
    await ids.fill(missing);
    await save.click();
    await expect(error).toContainText(missing);
    await expect(endpointName).toHaveValue('Renamed');
    await expect(ids).toHaveValue(missing);
    expect(await savedEndpoint()).toMatchObject({ name: 'Manual', models: [unlistedModel] });

    await ids.fill(models[0]);
    await save.click();
    await expect(row).toContainText('Renamed');
    expect(await savedEndpoint()).toMatchObject({ name: 'Renamed', models: [unlistedModel, models[0]] });

    // A server with neither metadata route may still serve chat requests. Keep the old settings
    // on decline, and save unverified IDs only after a second lookup and explicit consent.
    await row.getByRole('button', { name: 'Edit' }).click();
    const chatOnly = url + '/chat-only';
    await card.getByLabel('Base URL').fill(chatOnly);
    const confirmSave = async (accept: boolean) => {
      const dialog = page.waitForEvent('dialog');
      const clicking = save.click();
      const confirmation = await dialog;
      expect(confirmation.type()).toBe('confirm');
      expect(confirmation.message()).toContain('without verification?');
      if (accept) await confirmation.accept();
      else await confirmation.dismiss();
      await clicking;
    };
    await confirmSave(false);
    await expect(error).toContainText('no catalog');
    expect((await savedEndpoint())?.baseUrl).toBe(url);
    await confirmSave(true);
    await expect(row).toContainText(chatOnly);
    expect(await savedEndpoint()).toMatchObject({ baseUrl: chatOnly, models: [unlistedModel, models[0]] });
  });

  test("an endpoint model's context window comes from the server at Save, and one typed wins", async ({ page, relay }) => {
    await page.goto(relay.base + '/#/settings/backends');
    const card = page.locator('#settings-backends');
    await card.locator('summary', { hasText: 'Custom endpoints' }).click();
    await card.getByRole('button', { name: /Add endpoint/ }).click();
    await card.getByLabel('Name', { exact: true }).fill('Ctx');
    await card.getByLabel('Base URL').fill(relay.fakeEndpoint.url);
    await card.getByRole('button', { name: 'Load models' }).click();
    const [first, second] = relay.fakeEndpoint.models;
    await card.getByRole('checkbox', { name: first, exact: true }).check();
    await card.getByRole('checkbox', { name: second, exact: true }).check();
    // Before Save, nothing is known yet: the server is asked then.
    const limitsTitle = card.locator('summary', { hasText: 'Context windows and output limits' });
    const limits = limitsTitle.locator('xpath=..');
    await limitsTitle.click();
    const model = (id: string) => limits.locator('fieldset', { has: page.getByText(id, { exact: true }) });
    await expect(model(second).getByLabel('Context window (tokens)')).toHaveAttribute('placeholder', 'Read from the server when you save');
    const save = card.locator('details').getByRole('button', { name: 'Save', exact: true });
    await save.click();
    const row = card.locator('.field', { has: page.getByText('ctx/…', { exact: true }) });
    await expect(row).toContainText(`Context windows: ${second} 32,768 (from the server)`);

    // Typed in, a value wins over the server's, and is shown as the user's own.
    await row.getByRole('button', { name: 'Edit' }).click();
    await limitsTitle.click();
    await expect(model(second).getByLabel('Context window (tokens)')).toHaveAttribute('placeholder', '32,768 (from the server)');
    const context = model(first).getByLabel('Context window (tokens)');
    await context.fill('abc');
    await expect(card.getByText(/A context window is a whole number from 1,024 to 10,000,000/)).toBeVisible();
    await expect(save).toBeDisabled();
    await context.fill('16,384');
    await model(first).getByLabel('Output limit (tokens)').fill('2048');
    await save.click();
    await expect(row).toContainText(`${first} 16,384, output limit 2,048 · ${second} 32,768 (from the server)`);
    const saved = (await relay.api<ModelBackendsView>('/api/backends')).endpoints.find((e) => e.id === 'ctx');
    expect(saved?.limits).toEqual({ [first]: { context: 16384, output: 2048 }, [second]: { reported: { context: 32768 } } });
  });

  test.describe('endpoint context window warning', () => {
    withClis('cline', 'copilot');

    test('warns in the model picker when picking an endpoint model for Cline (not Copilot), with no overflow across viewports', async ({
      page,
      relay,
    }) => {
      const endpointModel = `e2e/${relay.fakeEndpoint.models[0]}`;
      await page.goto(relay.base + '/#/settings/backends');
      const backends = page.locator('#settings-backends');
      await backends.locator('summary', { hasText: 'Custom endpoints' }).click();
      await backends.getByRole('button', { name: 'Edit' }).first().click();
      await backends.locator('summary', { hasText: 'Context windows and output limits' }).click();
      await expect(backends).toContainText('Cline cannot compact over ACP and does not use it');

      await page.goto(relay.base + '/#/settings/cline');
      const cline = page.locator('#settings-cline');
      await cline.locator('summary', { hasText: 'Default model and reasoning effort' }).click();
      const select = cline.getByRole('combobox', { name: 'Model', exact: true });
      await select.selectOption(endpointModel);
      const note = cline.locator('.model-picker-note');
      await expect(note).toBeVisible();
      await expect(note).toContainText("Cline does not use this endpoint's context window (it cannot compact over ACP).");

      for (const width of [320, 390, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await expect(note).toBeVisible();
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `width ${width}`).toBeLessThanOrEqual(0);
      }

      // Save Cline's endpoint default, then confirm clearing back to "No default" hides the note immediately (even before Save),
      // while Lead member inherits Cline's saved endpoint default and shows the note.
      await cline.locator('details.sub').first().getByRole('button', { name: 'Save', exact: true }).click();
      await expect(cline.locator('details.sub > summary').first()).toContainText(endpointModel);
      await select.selectOption('');
      await expect(note).toHaveCount(0);

      const lead = page.locator('#settings-lead');
      await lead.getByRole('combobox', { name: 'Lead member' }).selectOption('cline');
      await expect(lead.locator('.model-picker-note')).toBeVisible();
      await expect(lead.locator('.model-picker-note')).toContainText("Cline does not use this endpoint's context window");

      // Copilot uses the endpoint's context window and shows no warning.
      await page.goto(relay.base + '/#/settings/copilot');
      const copilot = page.locator('#settings-copilot');
      await copilot.locator('summary', { hasText: 'Default model and reasoning effort' }).click();
      await copilot.getByRole('combobox', { name: 'Model', exact: true }).selectOption(endpointModel);
      await expect(copilot.locator('.model-picker-note')).toHaveCount(0);
    });
  });

  test('settings subheadings stay close to the first field or description on desktop and phone', async ({ page, relay }) => {
    await relay.api('/api/backends/endpoints/e2e', { method: 'DELETE', body: {} });
    await page.goto(relay.base + '/#/settings/backends');
    const summary = page.locator('#settings-backends summary', { hasText: 'Custom endpoints' });
    await expect(page.getByRole('heading', { name: 'Deleted endpoints' })).toBeHidden();
    await summary.click();
    // The model connections' (under Members) and the members' work history's (under Advanced), each in its category.
    const headings = page.locator('#settings-backends h4, #settings-sessions .settings-part > h4');
    await expect(headings).toHaveCount(3);
    const gapsBelow = () =>
      headings.evaluateAll((items) =>
        items
          .filter((heading) => heading.getClientRects().length > 0)
          .map((heading) => ({
            title: heading.textContent,
            gap: heading.nextElementSibling!.getBoundingClientRect().top - heading.getBoundingClientRect().bottom,
          })),
      );
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.evaluate(() => (location.hash = '#/settings/backends'));
      const gaps = await gapsBelow();
      gaps.push(
        await summary.evaluate((el) => ({
          title: el.textContent,
          gap: el.nextElementSibling!.firstElementChild!.getBoundingClientRect().top - el.getBoundingClientRect().bottom,
        })),
      );
      await page.evaluate(() => (location.hash = '#/settings/sessions'));
      await expect(page.locator('#settings-sessions')).toBeVisible();
      gaps.push(...(await gapsBelow()));
      expect(gaps).toHaveLength(4);
      for (const { title, gap } of gaps) {
        expect(gap, title + ' at ' + width).toBeGreaterThanOrEqual(8);
        expect(gap, title + ' at ' + width).toBeLessThanOrEqual(12);
      }
    }
  });

  test('another CLI can be the lead agent', async ({ page, relay }) => {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
    const lead = page.locator('#settings-lead');
    await expect(lead.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    await lead.getByRole('combobox', { name: 'Lead member' }).selectOption('codex');
    await expect(lead.locator('.saved-note')).toHaveText('Saved');
    await page.getByRole('button', { name: 'New chat' }).first().click();
    await expect(page.getByText(/OpenAI Codex will choose a team/)).toBeVisible();

    await startChat(page, 'Who picks the team? e2e:team=grok');
    await expect(awaitingPlan(page)).toContainText('Lead member: OpenAI Codex', { timeout: DESIGN_MS });
    await confirmTeam(page);
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “Who picks the team?”.');
    // The lead agent's prompt went to the fake codex.
    expect(relay.fakeLog().some((e) => e.cli === 'codex' && e.prompt?.includes('Choose the team that answers it'))).toBe(true);
  });
});

test('missing GitHub CLI and browser install in their rows and refresh after completion', async ({ page, relay }) => {
  const states = { github: 'missing', browser: 'missing' };
  const clicks = { github: 0, browser: 0 };
  await page.route('**/api/apps/github', (route) =>
    route.fulfill({ json: { status: states.github === 'ready' ? 'signed-out' : 'missing' } }),
  );
  await page.route('**/api/tools', async (route) => {
    // Retry transient keep-alive resets on Windows when route.fetch() hits an idle socket closing during reload.
    let response;
    for (let attempt = 1; ; attempt++) {
      try {
        response = await route.fetch();
        break;
      } catch (err) {
        if (attempt >= 3 || !/ECONNRESET|ECONNREFUSED|socket hang up/.test(String(err))) throw err;
      }
    }
    const tools = await response.json();
    await route.fulfill({ json: { ...tools, browser: states.browser === 'ready' ? { using: '/installed/browser' } : {} } });
  });
  for (const name of ['github', 'browser'] as const) {
    await page.route('**/api/apps/' + name + '/install', (route) => {
      if (route.request().method() === 'POST') {
        clicks[name]++;
        states[name] = 'running';
      }
      const state = states[name];
      return route.fulfill({
        json: {
          available: state === 'ready',
          canInstall: state === 'missing' || state === 'failed',
          job:
            state === 'missing'
              ? undefined
              : {
                  state: state === 'ready' ? 'success' : state,
                  startedAt: 1,
                  log: '',
                  error: state === 'failed' ? 'Download interrupted' : undefined,
                },
        },
      });
    });
  }
  try {
    await page.goto(relay.base + '/#/settings/apps');
    for (const name of ['github', 'browser'] as const) {
      const row = page.getByRole('listitem', { name: name === 'github' ? 'GitHub' : 'Browser', exact: true });
      const summary = row.locator('.app-options > summary');
      await summary.click();
      expect(clicks[name]).toBe(0);
      await row.getByRole('button', { name: name === 'github' ? 'Install GitHub CLI' : 'Install a browser', exact: true }).click();
      await expect(row.getByRole('status')).toContainText('Installing');
      await page.reload();
      await summary.click();
      await expect(row.getByRole('status')).toContainText('Installing');
      if (name === 'github') {
        states[name] = 'failed';
        await expect(row.getByRole('alert')).toHaveText('Download interrupted');
        await row.getByRole('button', { name: 'Retry installation' }).click();
        await expect(row.getByRole('status')).toContainText('Installing');
      }
      states[name] = 'ready';
      if (name === 'github') await expect(row.getByRole('button', { name: 'Sign in to GitHub' })).toBeVisible();
      else await expect(row.getByRole('textbox', { name: 'Browser to start' })).toHaveAttribute('placeholder', '/installed/browser');
      expect(clicks[name]).toBe(name === 'github' ? 2 : 1);
    }
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('Labs: off by default, one mode at a time, reading in parts with a model on a connection or through a CLI account, kept after a reload', async ({
  page,
  relay,
}) => {
  await page.goto(relay.base + '/#/settings/labs');
  const card = page.getByRole('region', { name: 'Labs' });
  const tools = card.getByRole('group', { name: "How members use Harness Relay's tools" });
  const decision = card.getByRole('group', { name: 'Decision model (fast routing and triage)' });
  const openTools = () => tools.locator(':scope > summary').click();
  await expect(tools).not.toHaveAttribute('open', '');
  await expect(decision).not.toHaveAttribute('open', '');
  await openTools();
  const off = tools.getByRole('radio', { name: 'Off (default)' });
  const code = tools.getByRole('radio', { name: 'Let members script the tools (CodeAct)' });
  const rlm = tools.getByRole('radio', { name: 'Read long texts in parts (RLM)' });
  const save = tools.getByRole('button', { name: 'Save' });
  await expect(off).toBeChecked();
  await expect(save).toBeDisabled();
  // Save at the bottom right, below the choices it saves.
  const [options, button] = await Promise.all([tools.locator('.labs-options').boundingBox(), save.boundingBox()]);
  expect(Math.abs(options!.x + options!.width - (button!.x + button!.width))).toBeLessThanOrEqual(1);
  expect(button!.y).toBeGreaterThanOrEqual(options!.y + options!.height);
  // Each mode says what it costs.
  await expect(code).toHaveAccessibleDescription(/no network, and it cannot change any file/);
  await expect(rlm).toHaveAccessibleDescription(/billed on the model connection's key or the CLI account's plan/);

  // Reading in parts needs a model on a connection of Model connections: none is set up here.
  await rlm.check();
  await expect(off).not.toBeChecked();
  const model = tools.getByLabel('Model for reading in parts');
  await model.fill('claude-haiku-5-5');
  await expect(tools.getByText('Write it as "backend/model"')).toBeVisible();
  await model.fill('anthropic/claude-haiku-5-5');
  await expect(tools.getByText('That backend is not in Model connections')).toBeVisible();
  await expect(save).toBeDisabled();

  // Or through a CLI account, on its plan: any model, or the account's default.
  const source = tools.getByLabel('Ask through');
  await expect(source.locator('option').first()).toHaveText(/A model connection/);
  await expect(source.locator('option', { hasText: /^Anthropic Claude Code/ })).toHaveCount(1);
  // Only the CLIs whose runs can have no tool at all: never Codex, whatever is installed.
  await expect(source).not.toContainText('Codex');
  await source.selectOption('cli:claude:');
  await expect(model).toHaveValue('');
  await expect(model).toHaveAttribute('placeholder', "Empty: this account's default model");
  await expect(tools.getByText(/Each question starts Anthropic Claude Code with all its tools/)).toBeVisible();
  await save.click();
  await expect(tools.getByText("Saved. It applies from the member's next turn.")).toBeVisible();
  await page.reload();
  await openTools();
  await expect(rlm).toBeChecked();
  await expect(source).toHaveValue('cli:claude:');

  await code.check();
  await expect(model).toBeHidden();
  await save.click();
  await expect(tools.getByText("Saved. It applies from the member's next turn.")).toBeVisible();
  await expect(save).toBeDisabled();
  await page.reload();
  await openTools();
  await expect(code).toBeChecked();
  await expect(off).not.toBeChecked();
});

test('Token cost optimization validates inputs, saves only changed fields, and keeps choices after reload', async ({ page, relay }) => {
  await page.goto(relay.base + '/#/settings/tools/cost');
  const row = page
    .locator('#settings-tools .library-category')
    .and(page.getByRole('group', { name: 'Token cost optimization', exact: true }));
  await expect(row).toHaveAttribute('open', '');

  const proxyCheck = row.getByLabel(/Compact repeated tool outputs/);
  const indexCheck = row.getByLabel(/Provide the read-only workspace_index/);
  const save = row.getByRole('button', { name: 'Save', exact: true });

  // E2E harness starts with RELAY_COST_PROXY=off & RELAY_WORKSPACE_INDEX=off -> both checkboxes unchecked.
  await expect(proxyCheck).not.toBeChecked();
  await expect(indexCheck).not.toBeChecked();
  await expect(save).toBeDisabled();

  // Enable both, validate out-of-range inline error, fix it, save, and verify persistence after reload.
  await proxyCheck.check();
  await row.getByLabel('Compaction level').selectOption('heavy');
  await indexCheck.check();

  const maxKb = row.getByLabel('Max file size (KB)');
  await maxKb.fill('10');
  await expect(row.getByText(/between 64 and 20,480 KB/)).toBeVisible();
  await expect(save).toBeDisabled();

  // Unchecking workspace index while an invalid number was typed must not leave Save stuck disabled.
  await indexCheck.uncheck();
  await expect(save).toBeEnabled();

  await indexCheck.check();
  await row.getByLabel('Minimum files').fill('150');
  await maxKb.fill('4096');
  await row.getByLabel('Max indexed files').fill('25000');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(row.getByRole('status')).toHaveText('Saved');

  await page.reload();
  await expect(row).toHaveAttribute('open', '');
  await expect(proxyCheck).toBeChecked();
  await expect(row.getByLabel('Compaction level')).toHaveValue('heavy');
  await expect(indexCheck).toBeChecked();
  await expect(row.getByLabel('Minimum files')).toHaveValue('150');
  await expect(row.getByLabel('Max file size (KB)')).toHaveValue('4096');
  await expect(row.getByLabel('Max indexed files')).toHaveValue('25000');
});

test.describe('cloud AI member company names across viewports', () => {
  withEveryCli();

  test('shows company prefixes for all six cloud members (and none for open-source members) without overflow at 320px, 375px, 768px, and 1280px', async ({
    page,
    relay,
  }) => {
    const cloudLabels = ['Anthropic Claude Code', 'OpenAI Codex', 'xAI Grok', 'Google Antigravity', 'GitHub Copilot', 'Meta Muse Code'];
    const openLabels = ['OpenCode', 'Goose', 'Cline', 'OpenHands', 'Pi'];

    for (const lang of ['en', 'zh-TW'] as const) {
      await page.evaluate((l) => localStorage.setItem('relay:lang', l), lang);
      for (const [width, height] of [
        [320, 640],
        [375, 812],
        [768, 1024],
        [1280, 800],
      ] as const) {
        await page.setViewportSize({ width, height });
        await page.goto(`${relay.base}/#/settings/members`);
        if (width === 320) await page.reload();
        const overview = page.locator('#settings-overview');
        await expect(overview).toBeVisible();
        await expect(overview.locator('h3').first()).toContainText(lang === 'en' ? 'Available members' : '可用的成員');
        const names = overview.locator('.settings-member-name');
        await expect(names).toHaveCount(cloudLabels.length + openLabels.length);
        const texts = await names.allTextContents();
        for (const label of cloudLabels) expect(texts, `${lang} @ ${width}px`).toContain(label);
        for (const label of openLabels) expect(texts, `${lang} @ ${width}px`).toContain(label);

        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow, `horizontal overflow (${lang} @ ${width}x${height})`).toBeLessThanOrEqual(0);
      }
    }
  });
});

import type { Page } from '@playwright/test';
import type { SandboxSetupView } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { homePage } from '../support/app';
import { DEV_WEB_DIR } from '../support/paths';

/*
 * What the agents' sandboxes lack, asked as New chat opens, and Settings → Advanced → Sandboxes. What a computer
 * lacks is its own (CI's runners differ), so the server's answers (`GET /api/sandbox-setup`, the
 * install) are the test's: `src/server/sandboxSetup.ts` itself is covered by test/sandbox-setup.test.ts.
 */

const PACKAGES = {
  kind: 'packages' as const,
  items: ['bubblewrap', 'socat'],
  for: ['claude' as const, 'open' as const],
  command: 'sudo apt-get install -y bubblewrap socat',
};

/** Answers the page's questions about the sandboxes' setup with `views` in turn (the last one from then on); records what it was asked to do. */
async function answer(page: Page, views: SandboxSetupView[], installed: SandboxSetupView = views[views.length - 1]!) {
  const asked: string[] = [];
  let i = 0;
  let after: SandboxSetupView | undefined;
  await page.route(/\/api\/sandbox-setup(\/install)?$/, async (route) => {
    const req = route.request();
    asked.push(`${req.method()} ${new URL(req.url()).pathname}`);
    if (req.method() === 'POST') {
      after = installed;
      return route.fulfill({
        json: {
          platform: 'linux',
          needs: views[0]!.needs,
          job: { state: 'running', startedAt: Date.now(), log: '$ sudo apt-get install bubblewrap socat\n' },
        },
      });
    }
    const view = after ?? views[Math.min(i++, views.length - 1)]!;
    return route.fulfill({ json: view });
  });
  return asked;
}

const dialog = (page: Page) => page.getByRole('dialog', { name: 'Installing what the sandboxes need is strongly recommended' });
const newChat = (page: Page) => page.getByRole('button', { name: 'New chat' }).first().click();

test.describe('what the sandboxes need', () => {
  test.use({ sandboxAsk: true });

  test('New chat asks to install it, strongly recommended; Not now leaves it to Settings → Advanced → Sandboxes', async ({ page }) => {
    await answer(page, [{ platform: 'linux', needs: [PACKAGES], admin: 'pkexec' }]);
    await newChat(page);
    const d = dialog(page);
    await expect(d).toBeVisible();
    await expect(d).toContainText('installing it now is strongly recommended');
    await expect(d).toContainText('Linux packages: bubblewrap, socat');
    await expect(d).toContainText('for the sandboxes of Anthropic Claude Code, the open-source members');
    await expect(d).toContainText('your system asks for the administrator password in a window of its own');
    await expect(d).toContainText('You can install it any time in Settings → Advanced → Sandboxes.');
    await expect(d.getByRole('button', { name: 'Install (strongly recommended)' })).toBeVisible();
    await d.getByRole('button', { name: 'Not now' }).click();
    await expect(d).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();

    // Not asked again in this browser, also after a reload.
    await page.locator('.sidebar').getByRole('link', { name: 'Harness Relay', exact: true }).click();
    await expect(homePage(page)).toBeVisible();
    await newChat(page);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);

    // Settings still offers it.
    await page.goto(page.url().replace(/#.*$/, '#/settings/sandboxes'));
    const card = page.locator('#settings-sandboxes');
    await expect(card.getByRole('heading', { name: 'Sandboxes' })).toBeVisible();
    await expect(card).toContainText('Linux packages: bubblewrap, socat');
    await expect(card.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
  });

  test('installing from the dialog shows its output, then that the sandboxes have everything', async ({ page }) => {
    const asked = await answer(page, [{ platform: 'linux', needs: [PACKAGES], admin: 'sudo' }], {
      platform: 'linux',
      needs: [],
      job: { state: 'success', startedAt: 1, finishedAt: 2, log: '$ sudo apt-get install bubblewrap socat\nok\n' },
    });
    await newChat(page);
    const d = dialog(page);
    await d.getByRole('button', { name: 'Install (strongly recommended)' }).click();
    await expect(d).toContainText('Installed: the sandboxes have everything they need.');
    // Done: no longer why to install it, nor that Settings still offers it.
    await expect(d).not.toContainText('still lack');
    await expect(d).not.toContainText('You can install it any time');
    expect(asked).toContain('POST /api/sandbox-setup/install');
    await d.locator('footer').getByRole('button', { name: 'Close' }).click();
    await expect(d).toHaveCount(0);
    // Answered: not asked again.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
  });

  test('what cannot be installed here comes with the command to run in a terminal, and no Install', async ({ page }) => {
    await answer(page, [{ platform: 'linux', needs: [{ ...PACKAGES, blocked: 'admin' }] }]);
    await newChat(page);
    const d = dialog(page);
    await expect(d).toContainText('There is no way to get administrator rights here');
    await expect(d).toContainText('To install it yourself, run this in a terminal:');
    await expect(d.locator('pre')).toHaveText('sudo apt-get install -y bubblewrap socat');
    await expect(d.getByRole('button', { name: 'Install (strongly recommended)' })).toHaveCount(0);
    // Escape closes it for this page only.
    await page.keyboard.press('Escape');
    await expect(d).toHaveCount(0);
    await page.reload();
    await expect(dialog(page)).toBeVisible();
  });

  test('an install that puts in what it can here says the rest, listed, is the user’s to install', async ({ page }) => {
    const node = { kind: 'node' as const, items: ['26.15.0'], for: ['open' as const], command: '' };
    const blocked = { ...PACKAGES, blocked: 'admin' as const };
    const asked = await answer(page, [{ platform: 'linux', needs: [node, blocked] }], {
      platform: 'linux',
      needs: [blocked],
      job: { state: 'success', startedAt: 1, finishedAt: 2, log: '$ curl -fsSL https://nodejs.org/…\n' },
    });
    await page.goto(page.url().replace(/#.*$/, '#/settings/sandboxes'));
    const card = page.locator('#settings-sandboxes');
    await card.getByRole('button', { name: 'Install', exact: true }).click();
    await expect(card).toContainText('Installed what Harness Relay can install here; the rest, listed here, is yours to install.');
    expect(asked).toContain('POST /api/sandbox-setup/install');
    await expect(card).toContainText('Linux packages: bubblewrap, socat');
    await expect(card.locator('pre')).toHaveText('sudo apt-get install -y bubblewrap socat');
    await expect(card).not.toContainText('Node.js 26.15.0');
    await expect(card.getByRole('button', { name: 'Install', exact: true })).toHaveCount(0);
  });

  test('turning off Ubuntu’s own profile for bwrap is said first, and fits a narrow phone', async ({ page }) => {
    const apparmor = {
      kind: 'apparmor' as const,
      items: ['/etc/apparmor.d/harness-relay-bwrap', '/etc/apparmor.d/bwrap-userns-restrict'],
      for: ['claude' as const, 'open' as const],
      command:
        'sudo mkdir -p /etc/apparmor.d/disable\nsudo ln -sf /etc/apparmor.d/bwrap-userns-restrict /etc/apparmor.d/disable/\nsudo apparmor_parser -R /etc/apparmor.d/bwrap-userns-restrict\nsudo apparmor_parser -r /etc/apparmor.d/harness-relay-bwrap',
      blocked: 'admin' as const,
    };
    await page.setViewportSize({ width: 320, height: 640 });
    await answer(page, [{ platform: 'linux', needs: [apparmor] }]);
    // The sidebar is a drawer at this width.
    await page.getByRole('button', { name: 'Open menu' }).click();
    await newChat(page);
    const d = dialog(page);
    await expect(d).toContainText('The AppArmor profile that lets bubblewrap make user namespaces (/etc/apparmor.d/harness-relay-bwrap)');
    await expect(d).toContainText("with the system's own profile for bubblewrap (/etc/apparmor.d/bwrap-userns-restrict) turned off");
    await expect(d).toContainText('every program here that runs /usr/bin/bwrap may make user namespaces');
    await expect(d.locator('pre')).toHaveText(apparmor.command);
    // Its long paths wrap: nothing past the dialog's edge, and the page does not scroll sideways.
    const item = d.locator('.sandbox-needs li').first();
    const [box, edge] = await Promise.all([item.boundingBox(), d.boundingBox()]);
    expect(box!.x + box!.width).toBeLessThanOrEqual(edge!.x + edge!.width + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  });

  test('with nothing missing, New chat asks nothing, and Settings says the sandboxes have everything', async ({ page }) => {
    await answer(page, [{ platform: 'linux', needs: [] }]);
    await newChat(page);
    await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
    await expect(dialog(page)).toHaveCount(0);
    await page.goto(page.url().replace(/#.*$/, '#/settings/sandboxes'));
    await expect(page.locator('#settings-sandboxes')).toContainText('The sandboxes have everything they need on this computer.');
  });
});

test.describe('what the sandboxes need, in a development build', () => {
  // React's StrictMode runs each effect twice there: the view must still arrive.
  test.use({ sandboxAsk: true, serverEnv: { RELAY_WEB_DIR: DEV_WEB_DIR } });

  test('New chat still asks, and Settings → Advanced → Sandboxes still lists it', async ({ page }) => {
    await answer(page, [{ platform: 'linux', needs: [PACKAGES], admin: 'sudo' }]);
    await newChat(page);
    const d = dialog(page);
    await expect(d).toContainText('Linux packages: bubblewrap, socat');
    await d.getByRole('button', { name: 'Not now' }).click();
    await page.goto(page.url().replace(/#.*$/, '#/settings/sandboxes'));
    const card = page.locator('#settings-sandboxes');
    await expect(card).toContainText('Linux packages: bubblewrap, socat');
    await expect(card.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
  });
});

test.describe('Windows desktop WSL2 guided setup and data migration', () => {
  test.use({ sandboxAsk: true });

  const wslNotInstalled: SandboxSetupView = {
    platform: 'win32',
    needs: [],
    wsl: {
      runtime: 'native',
      problem: 'not-installed',
      action: 'install',
      needsAdmin: true,
      needsReboot: true,
      command: 'wsl --install --no-distribution',
      phase: 'idle',
      hasNativeData: true,
      hasWslData: false,
      nativeWorktrees: 2,
    },
  };

  test('Settings offers elevated WSL install with data copy checkbox, worktree warning, and auto-apply after reboot', async ({ page }) => {
    const requests: { method: string; path: string; body?: unknown }[] = [];
    let phase: 'idle' | 'elevating' | 'reboot-required' = 'idle';
    let migrateQueued = false;
    await page.route(/\/api\/sandbox-setup(\/wsl)?$/, async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (req.method() === 'POST' && path.endsWith('/wsl')) {
        const body = req.postDataJSON() as { migrateData?: boolean };
        requests.push({ method: req.method(), path, body });
        migrateQueued = Boolean(body.migrateData);
        phase = 'elevating';
        return route.fulfill({
          json: {
            ...wslNotInstalled,
            wsl: { ...wslNotInstalled.wsl!, phase: 'elevating', migratePending: migrateQueued },
          },
        });
      }
      requests.push({ method: req.method(), path });
      const current = phase;
      if (phase === 'elevating') phase = 'reboot-required';
      return route.fulfill({
        json: {
          ...wslNotInstalled,
          wsl: {
            ...wslNotInstalled.wsl!,
            phase: current,
            ...(current === 'reboot-required' ? { autoApplyPending: true, migratePending: migrateQueued } : {}),
          },
        },
      });
    });

    await page.goto(page.url().replace(/#.*$/, '#/settings/sandboxes'));
    const card = page.locator('#settings-sandboxes');
    await expect(card).toContainText('WSL is not installed on this computer');
    await expect(card).toContainText('Windows will show an administrator permission (UAC) prompt.');
    await expect(card).toContainText('2 active parallel or project worktrees on Windows will not be copied.');

    const checkbox = card.getByRole('checkbox', { name: 'Also copy my current Windows conversations, settings, and keys to WSL2' });
    await expect(checkbox).toBeChecked();

    await card.getByRole('button', { name: 'Install WSL and use WSL2' }).click();
    await expect(card).toContainText('WSL is installed — restart Windows to finish enabling it.');
    await expect(card).toContainText('Copying your Windows conversations, settings, and keys is also queued for after the restart.');
    expect(requests.find((r) => r.method === 'POST')).toEqual({
      method: 'POST',
      path: '/api/sandbox-setup/wsl',
      body: { migrateData: true },
    });
  });

  test('New chat dialog offers WSL2 setup on Windows desktop, respects unchecking data copy, and fits 320px width', async ({ page }) => {
    const sent: unknown[] = [];
    const view: SandboxSetupView = {
      platform: 'win32',
      needs: [],
      wsl: {
        runtime: 'native',
        problem: 'old',
        action: 'update',
        needsAdmin: true,
        needsReboot: false,
        command: 'wsl --update',
        phase: 'idle',
        hasNativeData: true,
        hasWslData: false,
        nativeWorktrees: 0,
      },
    };
    let done = false;
    await page.route(/\/api\/sandbox-setup(\/wsl)?$/, async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        sent.push(req.postDataJSON());
        done = true;
        return route.fulfill({
          json: {
            platform: 'linux',
            needs: [],
            wsl: { ...view.wsl!, runtime: 'wsl', problem: undefined, action: undefined, phase: 'idle', hasWslData: true },
          },
        });
      }
      return route.fulfill({
        json: done
          ? {
              platform: 'linux',
              needs: [],
              wsl: { ...view.wsl!, runtime: 'wsl', problem: undefined, action: undefined, phase: 'idle', hasWslData: true },
            }
          : view,
      });
    });

    await page.setViewportSize({ width: 320, height: 640 });
    await page.getByRole('button', { name: 'Open menu' }).click();
    await newChat(page);

    const d = page.getByRole('dialog', { name: 'Run in WSL2 for full sandbox protection' });
    await expect(d).toBeVisible();
    await expect(d).toContainText('WSL is older than 2.4.4');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    const checkbox = d.getByRole('checkbox', { name: 'Also copy my current Windows conversations, settings, and keys to WSL2' });
    await checkbox.uncheck();
    await d.getByRole('button', { name: 'Update WSL and use WSL2' }).click();
    await expect(d).toContainText('Running in WSL2: member commands below full access run inside Linux sandboxes.');
    expect(sent).toEqual([{ migrateData: false }]);
  });

  test('Settings lets the user retry WSL2 from reboot-required at 320px and surfaces a real post-reboot virtualization error', async ({
    page,
  }) => {
    const sent: unknown[] = [];
    let state: 'reboot-required' | 'preparing' | 'virtualization' = 'reboot-required';
    const rebootView: SandboxSetupView = {
      platform: 'win32',
      needs: [],
      wsl: {
        runtime: 'native',
        problem: 'not-installed',
        action: 'install',
        needsAdmin: true,
        needsReboot: true,
        phase: 'reboot-required',
        hasNativeData: true,
        hasWslData: false,
        nativeWorktrees: 0,
        autoApplyPending: true,
        migratePending: true,
      },
    };
    await page.route(/\/api\/sandbox-setup(\/wsl)?$/, async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        sent.push(req.postDataJSON());
        state = 'preparing';
        return route.fulfill({
          json: {
            ...rebootView,
            wsl: { ...rebootView.wsl!, phase: 'preparing', autoApplyPending: undefined },
          },
        });
      }
      if (state === 'preparing') {
        state = 'virtualization';
        return route.fulfill({
          json: {
            ...rebootView,
            wsl: { ...rebootView.wsl!, phase: 'preparing', autoApplyPending: undefined },
          },
        });
      }
      if (state === 'virtualization') {
        return route.fulfill({
          json: {
            platform: 'win32',
            needs: [],
            wsl: {
              runtime: 'native',
              problem: 'virtualization',
              phase: 'idle',
              hasNativeData: true,
              hasWslData: false,
              nativeWorktrees: 0,
              migratePending: true,
            },
          },
        });
      }
      return route.fulfill({ json: rebootView });
    });

    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto(page.url().replace(/#.*$/, '#/settings/sandboxes'));
    const card = page.locator('#settings-sandboxes');
    await expect(card).toContainText('WSL is installed — restart Windows to finish enabling it.');
    const retryBtn = card.getByRole('button', { name: 'Already restarted? Check and apply WSL2 now' });
    await expect(retryBtn).toBeVisible();
    const [btnBox, cardBox, cardFits] = await Promise.all([
      retryBtn.boundingBox(),
      card.boundingBox(),
      card.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ]);
    expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);
    expect(cardFits).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

    await retryBtn.click();
    await expect(card).toContainText('virtualization is turned off in firmware or this VM lacks nested virtualization');
    await expect(card).not.toContainText('WSL is installed — restart Windows');
    await expect(retryBtn).toHaveCount(0);
    expect(sent).toEqual([{ migrateData: true }]);
  });
});

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { REPORT_EMAIL } from '../../src/web/report';
import { expect, test } from '../fixtures';
import { composer, finishedReply, TURN_MS } from '../support/app';

/** Writes an offline fake ACP script inside the test's temporary folder, launched via `process.execPath`. */
function writeScript(dir: string, name: string, source: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, source, 'utf8');
  return file;
}

const INCOMPATIBLE_POLLUTED_SCRIPT = `
console.log('NoisyCLI startup banner on stdout');
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } }) + '\\n');
  } else if (req.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'noisy-1' } }) + '\\n');
  }
});
rl.on('close', () => process.exit(0));
`;

const WARNINGS_ACP_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: 1, agentInfo: { name: 'MinimalACP', version: '0.3.0' }, agentCapabilities: {} },
    });
  } else if (req.method === 'session/new') {
    send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'min-acp-1' } });
  } else if (req.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: req.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Hello from custom ACP harness!' },
        },
      },
    });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 8 } } });
  }
});
rl.on('close', () => process.exit(0));
`;

interface CaughtMail {
  opened: string[];
  copied: string[];
}

async function catchMail(page: Page): Promise<() => Promise<CaughtMail>> {
  await page.evaluate(() => {
    const caught: CaughtMail = { opened: [], copied: [] };
    (window as unknown as { __acpMail: CaughtMail }).__acpMail = caught;
    window.open = (url?: string | URL) => {
      caught.opened.push(String(url));
      return null;
    };
    const nav = (window as unknown as { navigation?: EventTarget }).navigation;
    nav?.addEventListener('navigate', (e) => {
      const url = (e as Event & { destination: { url: string } }).destination.url;
      if (!url.startsWith('mailto:')) return;
      caught.opened.push(url);
      e.preventDefault();
    });
    navigator.clipboard.writeText = async (text: string) => {
      caught.copied.push(text);
    };
  });
  return () => page.evaluate(() => (window as unknown as { __acpMail: CaughtMail }).__acpMail);
}

async function openCustomAcpCard(page: Page, base: string) {
  await page.goto(`${base}/#/settings/custom-acp`);
  const card = page.locator('#settings-custom-acp');
  await expect(card).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  return card;
}

const enAcp = en.settings.customAcp;
const zhAcp = zhTW.settings.customAcp;

test.describe('custom ACP harnesses', () => {
  test('blocks an incompatible CLI with reasons, fix suggestions, no Add button, and a one-click email report', async ({ page, relay }) => {
    const script = writeScript(relay.root, 'noisy-acp', INCOMPATIBLE_POLLUTED_SCRIPT);
    const caught = await catchMail(page);
    const card = await openCustomAcpCard(page, relay.base);

    await card.getByRole('button', { name: enAcp.addFirstButton }).click();
    await card.getByLabel(enAcp.nameLabel).fill('Noisy CLI');
    await card.getByLabel(enAcp.binLabel).fill(process.execPath);
    await card.getByLabel(enAcp.argsLabel).fill(`"${script}"`);
    await card.getByRole('button', { name: enAcp.testButton }).click();

    const result = card.locator('.custom-acp-result.blocked');
    await expect(result).toBeVisible({ timeout: 15_000 });
    await expect(result).toContainText(enAcp.verdictBlockedTitle);
    await expect(result).toContainText('jsonrpc-stdio');
    await expect(result).toContainText('NoisyCLI startup banner');
    await expect(result).toContainText(enAcp.suggestionLabel);

    // Incompatible harness MUST NOT offer an Add button.
    await expect(card.locator('.custom-acp-save-row')).toHaveCount(0);

    // One-click email report: mailto, Gmail, and Copy all carry the structured diagnostics.
    await result.getByRole('button', { name: enAcp.emailButton }).click();
    await result.getByRole('button', { name: en.report.gmail }).click();
    await result.getByRole('button', { name: en.report.copy }).click();

    const mail = await caught();
    expect(mail.opened.some((u) => u.startsWith('https://mail.google.com/mail/') && u.includes(encodeURIComponent(REPORT_EMAIL)))).toBe(
      true,
    );
    expect(mail.copied.length).toBeGreaterThanOrEqual(1);
    expect(mail.copied[0]).toContain('[jsonrpc-stdio]');
    expect(mail.copied[0]).toContain('Noisy CLI');

    // Optional screenshot capture for PR documentation
    const shotsDir = process.env.E2E_CUSTOM_ACP_SHOTS_DIR;
    if (shotsDir) {
      mkdirSync(shotsDir, { recursive: true });
      await result.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'desktop-blocked-en.png'), fullPage: false });
    }
  });

  test('warns on design/safety deviations, requires acknowledgement, adds the harness, and chats with it', async ({ page, relay }) => {
    const script = writeScript(relay.root, 'minimal-acp', WARNINGS_ACP_SCRIPT);
    const card = await openCustomAcpCard(page, relay.base);

    await card.getByRole('button', { name: enAcp.addFirstButton }).click();
    await card.getByLabel(enAcp.nameLabel).fill('Minimal ACP');
    await card.getByLabel(enAcp.binLabel).fill(process.execPath);
    await card.getByLabel(enAcp.argsLabel).fill(`"${script}"`);
    await card.getByRole('button', { name: enAcp.testButton }).click();

    const result = card.locator('.custom-acp-result.warnings');
    await expect(result).toBeVisible({ timeout: 15_000 });
    await expect(result).toContainText('ACP-compatible, with');
    await expect(result).toContainText(enAcp.whyDesignDiffersLabel);
    await expect(result).toContainText('safety-permission-modes');
    await expect(result).toContainText('safety-own-credentials');

    const addBtn = card.getByRole('button', { name: enAcp.addWithWarningsButton });
    await expect(addBtn).toBeDisabled();

    const shotsDir = process.env.E2E_CUSTOM_ACP_SHOTS_DIR;
    if (shotsDir) {
      mkdirSync(shotsDir, { recursive: true });
      await result.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'desktop-warnings-en.png'), fullPage: false });
    }

    await card.getByRole('checkbox').check();
    await expect(addBtn).toBeEnabled();
    await addBtn.click();

    // Connected harness appears in the list with its warning pill and expandable details.
    const list = card.locator('.custom-acp-list');
    await expect(list).toBeVisible();
    await expect(list).toContainText('Minimal ACP');
    await list.locator('details summary').click();
    await expect(list).toContainText(enAcp.authBadge.own);

    // Also appears in Available members overview (ready list) and "+ Add a member" lists Custom ACP harnesses.
    const overview = page.locator('#settings-overview');
    await expect(overview.getByRole('link', { name: /Minimal ACP/ })).toBeVisible();
    await overview.getByRole('button', { name: en.settings.assistants.add }).click();
    await expect(overview.getByRole('link', { name: en.settings.assistants.connectMember(enAcp.title) })).toBeVisible();

    if (shotsDir) {
      await overview.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'desktop-overview-add-member-en.png'), fullPage: false });
      await card.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'desktop-connected-en.png'), fullPage: false });
    }

    // Create a conversation using the newly connected custom ACP harness and verify a real reply streams in.
    const conv = await relay.api<{ id: string }>('/api/conversations', {
      method: 'POST',
      body: {
        title: 'Custom ACP chat',
        settings: {
          cwd: relay.workDir,
          mode: 'roundtable',
          permission: 'full',
        },
        agents: [{ name: 'Minimal', provider: 'acp:minimal-acp', role: 'ACP assistant' }],
      },
    });
    await page.goto(`${relay.base}/#/c/${conv.id}`);
    await expect(composer(page)).toBeVisible();
    await composer(page).fill('Ping custom ACP');
    await composer(page).press('Enter');

    const reply = await finishedReply(page, 'Minimal');
    await expect(reply).toContainText('Hello from custom ACP harness!', { timeout: TURN_MS });

    if (shotsDir) {
      await page.screenshot({ path: join(shotsDir, 'desktop-chat-en.png'), fullPage: false });
    }
  });

  test('edits and removes a connected custom ACP harness with confirmation dialog', async ({ page, relay }) => {
    const script = writeScript(relay.root, 'editable-acp', WARNINGS_ACP_SCRIPT);
    const card = await openCustomAcpCard(page, relay.base);

    await card.getByRole('button', { name: enAcp.addFirstButton }).click();
    await card.getByLabel(enAcp.nameLabel).fill('Draft ACP');
    await card.getByLabel(enAcp.binLabel).fill(process.execPath);
    await card.getByLabel(enAcp.argsLabel).fill(`"${script}"`);
    await card.getByRole('button', { name: enAcp.testButton }).click();
    await expect(card.locator('.custom-acp-result.warnings')).toBeVisible({ timeout: 15_000 });
    await card.getByRole('checkbox').check();
    await card.getByRole('button', { name: enAcp.addWithWarningsButton }).click();
    await expect(card.locator('.custom-acp-list')).toContainText('Draft ACP');

    // Edit display name (command unchanged -> Save enabled without re-probing)
    await card.getByRole('button', { name: enAcp.editButton }).click();
    await card.getByLabel(enAcp.nameLabel).fill('Renamed ACP');
    await card.getByRole('button', { name: en.common.save }).click();
    await expect(card.locator('.custom-acp-list')).toContainText('Renamed ACP');

    // Remove via confirmation dialog
    await card.getByRole('button', { name: enAcp.removeLabel('Renamed ACP') }).click();
    const dialog = page.getByRole('dialog', { name: enAcp.removeTitle('Renamed ACP') });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: enAcp.removeConfirm }).click();
    await expect(card.locator('.custom-acp-list')).toHaveCount(0);
    await expect(card.getByRole('button', { name: enAcp.addFirstButton })).toBeVisible();
  });

  test('responsive layout has zero horizontal overflow across 320px, 390px, 768px, and 1280px viewports', async ({ page, relay }) => {
    const noisy = writeScript(relay.root, 'resp-noisy', INCOMPATIBLE_POLLUTED_SCRIPT);
    const shotsDir = process.env.E2E_CUSTOM_ACP_SHOTS_DIR;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });

    const viewports = [
      { name: 'desktop-1280', width: 1280, height: 800 },
      { name: 'tablet-768', width: 768, height: 1024 },
      { name: 'mobile-390', width: 390, height: 844 },
      { name: 'narrow-320', width: 320, height: 640 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${relay.base}/#/settings/custom-acp`);
      await page.reload();
      const card = page.locator('#settings-custom-acp');
      await expect(card).toBeVisible();

      await card.getByRole('button', { name: enAcp.addFirstButton }).click();
      await card.getByLabel(enAcp.nameLabel).fill('Noisy CLI');
      await card.getByLabel(enAcp.binLabel).fill(process.execPath);
      await card.getByLabel(enAcp.argsLabel).fill(`"${noisy}"`);
      await card.getByRole('button', { name: enAcp.testButton }).click();
      await expect(card.locator('.custom-acp-result.blocked')).toBeVisible({ timeout: 15_000 });

      const overflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(overflow.docScroll, `${vp.name} horizontal overflow`).toBeLessThanOrEqual(overflow.winInner + 1);

      if (vp.width <= 600) {
        const emailBtn = card.getByRole('button', { name: enAcp.emailButton });
        const box = await emailBtn.boundingBox();
        expect(box?.height ?? 0, `${vp.name} touch target height`).toBeGreaterThanOrEqual(43.5);
      }

      if (shotsDir) {
        await card.locator('.custom-acp-result.blocked').scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-blocked.png`), fullPage: false });
      }
    }

    // Also verify dark theme & Traditional Chinese at desktop and mobile viewports
    await page.evaluate(() => {
      localStorage.setItem('relay:theme', 'dark');
      localStorage.setItem('relay:lang', 'zh-TW');
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(`${relay.base}/#/settings/custom-acp`);
    await page.reload();
    const zhCard = page.locator('#settings-custom-acp');
    await expect(zhCard).toContainText(zhAcp.title);
    await zhCard.getByRole('button', { name: zhAcp.addFirstButton }).click();
    await zhCard.getByLabel(zhAcp.nameLabel).fill('Noisy CLI');
    await zhCard.getByLabel(zhAcp.binLabel).fill(process.execPath);
    await zhCard.getByLabel(zhAcp.argsLabel).fill(`"${noisy}"`);
    await zhCard.getByRole('button', { name: zhAcp.testButton }).click();
    await expect(zhCard.locator('.custom-acp-result.blocked')).toBeVisible({ timeout: 15_000 });
    await expect(zhCard.locator('.custom-acp-result.blocked')).toContainText(zhAcp.emailButton);
    if (shotsDir) {
      await zhCard.locator('.custom-acp-result.blocked').scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'desktop-1280-dark-zhTW-blocked.png'), fullPage: false });
    }
  });
});

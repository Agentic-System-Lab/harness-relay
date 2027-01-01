import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { REPORT_EMAIL } from '../../src/web/report';
import { expect, test } from '../fixtures';
import { composer, finishedReply, openToolCategory, TURN_MS } from '../support/app';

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

    // Connected harness renders as a first-class built-in-style member card inside .provider-list!
    const memberCard = page.locator('#settings-acp-minimal-acp');
    await expect(memberCard).toBeVisible();
    await expect(memberCard).toHaveClass(/provider-card/);
    await expect(memberCard.locator('.provider-swatch')).toBeVisible();
    await expect(memberCard.locator('.section-title')).toContainText('Minimal ACP');
    await expect(memberCard).toContainText('v0.3.0');
    await expect(memberCard).toContainText(enAcp.authBadge.own);
    // Expand saved warnings disclosure inside the member card
    await memberCard.locator('.custom-acp-saved-warnings summary').click();
    await expect(memberCard.locator('.custom-acp-saved-warnings')).toContainText('Uses isolated Model connections');

    // Default model & effort disclosure matches built-in member cards (ModelPicker)
    const defaultsDetails = memberCard.locator('details.sub', { hasText: en.settings.defaults });
    await defaultsDetails.locator('summary').click();
    await expect(defaultsDetails.getByRole('button', { name: en.common.save })).toBeVisible();

    // Pause and resume directly from the member card header (same control as built-in members)
    await memberCard.getByRole('button', { name: en.settings.assistants.pauseMember('Minimal ACP') }).click();
    await expect(memberCard).toHaveClass(/paused/);
    await expect(memberCard.locator('.paused-member-note')).toBeVisible();
    await memberCard.getByRole('button', { name: en.settings.assistants.resumeMember('Minimal ACP') }).click();
    await expect(memberCard).not.toHaveClass(/paused/);

    // Also appears in Available members overview linking directly to #/settings/acp:minimal-acp
    const overview = page.locator('#settings-overview');
    const memberLink = overview.getByRole('link', { name: /Minimal ACP/ });
    await expect(memberLink).toBeVisible();
    await expect(memberLink).toHaveAttribute('href', '#/settings/acp:minimal-acp');
    await overview.getByRole('button', { name: en.settings.assistants.add }).click();
    await expect(overview.getByRole('link', { name: en.settings.assistants.connectMember(enAcp.title) })).toBeVisible();

    if (shotsDir) {
      await overview.scrollIntoViewIfNeeded();
      await page.screenshot({ path: join(shotsDir, 'desktop-overview-add-member-en.png'), fullPage: false });
      await memberCard.scrollIntoViewIfNeeded();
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
    const memberCard = page.locator('#settings-acp-draft-acp');
    await expect(memberCard).toBeVisible();
    await expect(memberCard.locator('.section-title')).toContainText('Draft ACP');

    // Open Executable & ACP connection inside the member card and edit display name (command unchanged -> Save enabled without re-probing)
    const connDetails = memberCard.locator('.custom-acp-conn-details');
    await connDetails.locator('summary').click();
    await connDetails.getByLabel(enAcp.nameLabel).fill('Renamed ACP');
    await connDetails.getByRole('button', { name: en.common.save }).click();
    await expect(memberCard.locator('.section-title')).toContainText('Renamed ACP');

    // Remove via confirmation dialog
    await connDetails.getByRole('button', { name: enAcp.removeLabel('Renamed ACP') }).click();
    const dialog = page.getByRole('dialog', { name: enAcp.removeTitle('Renamed ACP') });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: enAcp.removeConfirm }).click();
    await expect(memberCard).toHaveCount(0);
    await expect(card.getByRole('button', { name: enAcp.addFirstButton })).toBeVisible();
  });

  test('responsive layout has zero horizontal overflow across 320px, 390px, 768px, and 1280px viewports', async ({ page, relay }) => {
    const noisy = writeScript(relay.root, 'resp-noisy', INCOMPATIBLE_POLLUTED_SCRIPT);
    const minimal = writeScript(relay.root, 'resp-minimal', WARNINGS_ACP_SCRIPT);
    const shotsDir = process.env.E2E_CUSTOM_ACP_SHOTS_DIR;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });

    // Pre-connect one custom ACP member via API so every viewport verifies both the built-in-style
    // connected member card (#settings-acp-...) and the compatibility probe card.
    const created = await relay.api<{ harness: { id: string } }>('/api/custom-acp', {
      method: 'POST',
      body: {
        name: 'Qwen Code',
        bin: process.execPath,
        args: [minimal],
        authMode: 'own',
        acknowledgeWarnings: true,
      },
    });
    expect(created.harness.id).toBe('qwen-code');

    const viewports = [
      { name: 'desktop-1280', width: 1280, height: 800 },
      { name: 'tablet-768', width: 768, height: 1024 },
      { name: 'mobile-390', width: 390, height: 844 },
      { name: 'narrow-320', width: 320, height: 640 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${relay.base}/#/settings/acp:qwen-code`);
      await page.reload();
      const memberCard = page.locator('#settings-acp-qwen-code');
      await expect(memberCard).toBeVisible();
      await expect(memberCard).toHaveClass(/provider-card/);

      const memberOverflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(memberOverflow.docScroll, `${vp.name} member card horizontal overflow`).toBeLessThanOrEqual(memberOverflow.winInner + 1);

      if (shotsDir) {
        await memberCard.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-member-card-en.png`), fullPage: false });
      }

      await page.goto(`${relay.base}/#/settings/custom-acp`);
      const card = page.locator('#settings-custom-acp');
      await expect(card).toBeVisible();

      await card.getByRole('button', { name: enAcp.addButton }).click();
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
    for (const vp of [
      { name: 'desktop-1280', width: 1280, height: 800 },
      { name: 'mobile-390', width: 390, height: 844 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${relay.base}/#/settings/acp:qwen-code`);
      await page.reload();
      const zhMember = page.locator('#settings-acp-qwen-code');
      await expect(zhMember).toBeVisible();
      await expect(zhMember).toContainText('Qwen Code');
      const overflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(overflow.docScroll, `${vp.name} dark zh-TW overflow`).toBeLessThanOrEqual(overflow.winInner + 1);
      if (shotsDir) {
        await zhMember.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-dark-zhTW-member-card.png`), fullPage: false });
      }
    }
  });

  test('dynamically includes custom ACP CLIs in Recommended scenario kits, Common apps, and Tool library, wraps cleanly across viewports, and prunes on removal', async ({
    page,
    relay,
  }) => {
    test.setTimeout(180_000);
    const minimal = writeScript(relay.root, 'tools-minimal', WARNINGS_ACP_SCRIPT);
    const shotsDir = process.env.E2E_CUSTOM_ACP_TOOLS_SHOTS_DIR;
    if (shotsDir) mkdirSync(shotsDir, { recursive: true });
    const ensureOpen = async (details: ReturnType<typeof page.locator>) => {
      await expect(details).toBeVisible();
      if ((await details.getAttribute('open')) === null) {
        await details.locator(':scope > summary').click();
        await expect(details).toHaveAttribute('open', '');
      }
    };

    // Connect two custom ACP CLIs: one short name and one long name to verify wrapping on 320px viewports.
    const qwen = await relay.api<{ harness: { id: string; provider: string } }>('/api/custom-acp', {
      method: 'POST',
      body: {
        name: 'Qwen Code',
        bin: process.execPath,
        args: [minimal],
        authMode: 'own',
        acknowledgeWarnings: true,
      },
    });
    expect(qwen.harness.provider).toBe('acp:qwen-code');

    const longHarness = await relay.api<{ harness: { id: string; provider: string } }>('/api/custom-acp', {
      method: 'POST',
      body: {
        name: 'Enterprise ACP Coding Harness',
        bin: process.execPath,
        args: [minimal],
        authMode: 'own',
        acknowledgeWarnings: true,
      },
    });
    expect(longHarness.harness.provider).toBe('acp:enterprise-acp-coding-harness');

    // 1. Recommended scenario kits: apply a skill in Always mode, inspect & toggle custom ACP CLIs inline.
    await page.goto(`${relay.base}/#/settings/apps`);
    const rec = page.locator('#recommended-tools');
    await expect(rec).toBeVisible();
    await expect(rec).toHaveAttribute('open', '');

    const codeReviewRow = rec.locator('.rec-row', { hasText: 'code-review' });
    await expect(codeReviewRow).toBeVisible();
    await codeReviewRow.getByRole('button', { name: en.tools.recommendations.actions.applyAlways, exact: true }).click();
    await expect(codeReviewRow.locator('.rec-status')).toHaveText(en.tools.recommendations.status.always);

    const recAccess = codeReviewRow.locator('details.library-access');
    await ensureOpen(recAccess);
    const recQwenBtn = recAccess.getByRole('button', { name: 'Qwen Code', exact: true });
    const recLongBtn = recAccess.getByRole('button', { name: 'Enterprise ACP Coding Harness', exact: true });
    await expect(recQwenBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(recLongBtn).toHaveAttribute('aria-pressed', 'true');

    // Toggle the long-named custom ACP CLI off directly inside Recommended scenario kits and verify persistence.
    await recLongBtn.click();
    await expect(recLongBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(recQwenBtn).toHaveAttribute('aria-pressed', 'true');

    // Also verify an on-demand recommended item can grant directly to a custom ACP CLI.
    const debugRow = rec.locator('.rec-row', { hasText: 'root-cause-debug' });
    await debugRow.getByRole('button', { name: en.tools.recommendations.actions.applyOnDemand, exact: true }).click();
    await expect(debugRow.locator('.rec-status')).toHaveText(en.tools.recommendations.status['on-demand']);
    const onDemandAccess = debugRow.locator('details.library-access');
    await ensureOpen(onDemandAccess);
    await onDemandAccess.getByRole('button', { name: 'Qwen Code', exact: true }).click();
    await expect(debugRow.locator('.rec-status')).toHaveText(en.tools.recommendations.status.always);
    await expect(onDemandAccess.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // 2. Common apps: Browser and Mail member access pickers dynamically include both custom ACP CLIs.
    const browserRow = page.locator('#settings-apps-browser');
    await ensureOpen(browserRow.locator('details.app-options'));
    const browserAccess = browserRow.locator('details.app-chat-access');
    await ensureOpen(browserAccess);
    const browserQwenBtn = browserAccess.getByRole('button', { name: 'Qwen Code', exact: true });
    await expect(browserQwenBtn).toBeVisible();
    await expect(browserQwenBtn).toHaveAttribute('aria-pressed', 'true');
    await browserQwenBtn.click();
    await expect(browserQwenBtn).toHaveAttribute('aria-pressed', 'false');
    await browserQwenBtn.click();
    await expect(browserQwenBtn).toHaveAttribute('aria-pressed', 'true');

    const mailRow = page.locator('#settings-apps-mail');
    await ensureOpen(mailRow.locator('details.app-options'));
    const mailAccess = mailRow.locator('details.app-chat-access');
    await ensureOpen(mailAccess);
    await expect(mailAccess.getByRole('button', { name: 'Qwen Code', exact: true })).toBeVisible();

    // Unsigned-in Notion/Heptabase MUST NOT render .app-chat-access; when signed in, Notion shows custom ACP CLIs.
    const notionRow = page.locator('#settings-apps-notion');
    await expect(notionRow.locator('details.app-chat-access')).toHaveCount(0);
    await page.route('**/api/tools', async (route) => {
      const resp = await route.fetch();
      const body = (await resp.json()) as { mcpServers: Record<string, unknown>[] };
      body.mcpServers.push({
        id: 'notion-e2e',
        app: 'notion',
        name: 'notion',
        transport: 'http',
        command: '',
        args: [],
        url: 'https://mcp.notion.com/mcp',
        env: [],
        headers: [],
        providers: ['claude', 'acp:qwen-code'],
        oauth: { status: 'signed-in', signedInAt: Date.now() },
      });
      await route.fulfill({ response: resp, json: body });
    });
    await page.reload();
    const signedInNotion = page.locator('#settings-apps-notion');
    await ensureOpen(signedInNotion.locator('details.app-options'));
    const notionAccess = signedInNotion.locator('details.app-chat-access');
    await expect(notionAccess).toHaveCount(1);
    await ensureOpen(notionAccess);
    await expect(notionAccess.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.unroute('**/api/tools');

    // Reload and confirm Recommended scenario kits + Common apps persisted the custom ACP toggles.
    await page.reload();
    await ensureOpen(page.locator('#recommended-tools'));
    const reloadedCodeReview = page.locator('#recommended-tools .rec-row', { hasText: 'code-review' });
    await ensureOpen(reloadedCodeReview.locator('details.library-access'));
    await expect(reloadedCodeReview.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(reloadedCodeReview.getByRole('button', { name: 'Enterprise ACP Coding Harness', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    const reloadedBrowser = page.locator('#settings-apps-browser');
    await ensureOpen(reloadedBrowser.locator('details.app-options'));
    await ensureOpen(reloadedBrowser.locator('details.app-chat-access'));
    await expect(reloadedBrowser.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveAttribute('aria-pressed', 'true');

    // 3. Tool library: MCP servers, Skills, and Memory all dynamically include custom ACP CLIs.
    // Seed an MCP server granted solely to Qwen Code via API, then verify its display and editor picker in UI.
    await relay.api('/api/tools/mcp/acp-only-mcp', {
      method: 'PUT',
      body: {
        transport: 'http',
        url: 'https://mcp.example.test/acp',
        headers: [],
        providers: ['acp:qwen-code'],
      },
    });

    await page.goto(`${relay.base}/#/settings/tools`);
    await page.reload();
    const mcpCat = await openToolCategory(page, en.tools.mcp);
    const mcpRow = mcpCat.locator('.lib-row', { hasText: 'acp-only-mcp' });
    await expect(mcpRow).toBeVisible();
    await expect(mcpRow).toContainText('Only Qwen Code');
    await mcpRow.getByRole('button', { name: en.tools.edit, exact: true }).click();
    const mcpAccess = mcpCat.locator('details.library-access');
    await ensureOpen(mcpAccess);
    await expect(mcpAccess.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(mcpAccess.getByRole('button', { name: 'Enterprise ACP Coding Harness', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await mcpCat.getByRole('button', { name: en.common.cancel }).click();

    const skillsCat = await openToolCategory(page, en.tools.skills);
    const skillRow = skillsCat.locator('.lib-row', { hasText: 'code-review' });
    await ensureOpen(skillRow.locator('details.library-access'));
    await expect(skillRow.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(skillRow.getByRole('button', { name: 'Enterprise ACP Coding Harness', exact: true })).toHaveAttribute(
      'aria-pressed',
      'false',
    );

    const memoryCat = await openToolCategory(page, en.tools.memory);
    const memSelect = memoryCat.getByRole('combobox', { name: en.tools.memory });
    await expect(memSelect.locator(`option[value="${qwen.harness.provider}"]`)).toHaveText('Qwen Code');
    await memSelect.selectOption(qwen.harness.provider);
    const memBox = memoryCat.locator('textarea');
    await memBox.fill('Always output concise unified diffs for Qwen Code.');
    const saveMemoryBtn = memoryCat.getByRole('button', { name: en.common.save });
    await saveMemoryBtn.click();
    await expect(saveMemoryBtn).toBeDisabled();
    await page.reload();
    const reloadedMemCat = await openToolCategory(page, en.tools.memory);
    const reloadedMemSelect = reloadedMemCat.getByRole('combobox', { name: en.tools.memory });
    await expect(reloadedMemSelect.locator(`option[value="${qwen.harness.provider}"]`)).toHaveText('Qwen Code •');
    await reloadedMemSelect.selectOption(qwen.harness.provider);
    await expect(reloadedMemCat.locator('textarea')).toHaveValue('Always output concise unified diffs for Qwen Code.');

    // 4. Cross-device responsive check across 1280px, 768px, 390px, and 320px (en light + zh-TW dark).
    const viewports = [
      { name: 'desktop-1280', width: 1280, height: 800 },
      { name: 'tablet-768', width: 768, height: 1024 },
      { name: 'mobile-390', width: 390, height: 844 },
      { name: 'narrow-320', width: 320, height: 640 },
    ];

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const toolsOverflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(toolsOverflow.docScroll, `${vp.name} tool library horizontal overflow`).toBeLessThanOrEqual(toolsOverflow.winInner + 1);

      if (shotsDir && (vp.name === 'desktop-1280' || vp.name === 'mobile-390')) {
        await reloadedMemCat.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-memory-en-light.png`), fullPage: false });
      }
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      window.location.hash = '#/settings/apps';
    });
    const vpRec = page.locator('#recommended-tools');
    await ensureOpen(vpRec);
    const vpCodeReview = vpRec.locator('.rec-row', { hasText: 'code-review' });
    await ensureOpen(vpCodeReview.locator('details.library-access'));
    const vpBrowser = page.locator('#settings-apps-browser');
    await ensureOpen(vpBrowser.locator('details.app-options'));
    await ensureOpen(vpBrowser.locator('details.app-chat-access'));

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const appsOverflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(appsOverflow.docScroll, `${vp.name} apps/kits horizontal overflow`).toBeLessThanOrEqual(appsOverflow.winInner + 1);

      // Verify long custom ACP pill wraps within its container rather than overflowing horizontally.
      const longBtnBox = await vpBrowser.getByRole('button', { name: 'Enterprise ACP Coding Harness', exact: true }).boundingBox();
      expect(longBtnBox, `${vp.name} long custom ACP button bounding box`).toBeTruthy();
      expect(longBtnBox!.x + longBtnBox!.width, `${vp.name} long custom ACP button right edge`).toBeLessThanOrEqual(vp.width + 1);

      if (shotsDir) {
        await vpCodeReview.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-kits-en-light.png`), fullPage: false });
        await vpBrowser.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-apps-en-light.png`), fullPage: false });
      }
    }

    // Also verify Traditional Chinese + Dark mode across desktop, tablet, mobile, and narrow mobile.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      localStorage.setItem('relay:theme', 'dark');
      localStorage.setItem('relay:lang', 'zh-TW');
    });
    await page.reload();
    const darkRec = page.locator('#recommended-tools');
    await ensureOpen(darkRec);
    const darkCodeReview = darkRec.locator('.rec-row', { hasText: 'code-review' });
    await ensureOpen(darkCodeReview.locator('details.library-access'));
    const darkBrowser = page.locator('#settings-apps-browser');
    await ensureOpen(darkBrowser.locator('details.app-options'));
    await ensureOpen(darkBrowser.locator('details.app-chat-access'));

    for (const vp of viewports) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      const overflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(overflow.docScroll, `${vp.name} dark zh-TW overflow`).toBeLessThanOrEqual(overflow.winInner + 1);

      if (shotsDir) {
        await darkCodeReview.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-kits-zhTW-dark.png`), fullPage: false });
        await darkBrowser.scrollIntoViewIfNeeded();
        await page.screenshot({ path: join(shotsDir, `${vp.name}-apps-zhTW-dark.png`), fullPage: false });
      }
    }

    // Switch back to English light for the live deletion pruning check.
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => {
      localStorage.setItem('relay:theme', 'light');
      localStorage.setItem('relay:lang', 'en');
    });
    await page.goto(`${relay.base}/#/settings/acp:qwen-code`);
    await page.reload();
    const qwenCard = page.locator('#settings-acp-qwen-code');
    await expect(qwenCard).toBeVisible();
    const connDetails = qwenCard.locator('.custom-acp-conn-details');
    await ensureOpen(connDetails);
    await connDetails.getByRole('button', { name: enAcp.removeLabel('Qwen Code') }).click();
    const dialog = page.getByRole('dialog', { name: enAcp.removeTitle('Qwen Code') });
    await dialog.getByRole('button', { name: enAcp.removeConfirm }).click();
    await expect(qwenCard).toHaveCount(0);

    // Navigate back to Tools WITHOUT reloading: Qwen Code must be dynamically pruned everywhere.
    await page.evaluate(() => {
      window.location.hash = '#/settings/apps';
    });
    const afterRec = page.locator('#recommended-tools');
    await ensureOpen(afterRec);
    const afterCodeReview = afterRec.locator('.rec-row', { hasText: 'code-review' });
    await ensureOpen(afterCodeReview.locator('details.library-access'));
    await expect(afterCodeReview.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveCount(0);
    await expect(afterCodeReview.getByRole('button', { name: 'Enterprise ACP Coding Harness', exact: true })).toBeVisible();

    const afterBrowser = page.locator('#settings-apps-browser');
    await ensureOpen(afterBrowser.locator('details.app-options'));
    await ensureOpen(afterBrowser.locator('details.app-chat-access'));
    await expect(afterBrowser.getByRole('button', { name: 'Qwen Code', exact: true })).toHaveCount(0);

    await page.evaluate(() => {
      window.location.hash = '#/settings/tools';
    });
    const afterMcp = await openToolCategory(page, en.tools.mcp);
    const afterMcpRow = afterMcp.locator('.lib-row', { hasText: 'acp-only-mcp' });
    await expect(afterMcpRow).toContainText(en.tools.offByDefault);
    const afterMem = await openToolCategory(page, en.tools.memory);
    const afterMemSelect = afterMem.getByRole('combobox', { name: en.tools.memory });
    await expect(afterMemSelect.locator(`option[value="${qwen.harness.provider}"]`)).toHaveCount(0);
    await expect(afterMemSelect.locator(`option[value="${longHarness.harness.provider}"]`)).toHaveText('Enterprise ACP Coding Harness');
  });

  test.describe('touch targets', () => {
    test.use({ hasTouch: true, viewport: { width: 375, height: 812 } });

    test('provider-picks buttons meet 44px touch target height with zero overflow', async ({ page, relay }) => {
      const minimal = writeScript(relay.root, 'touch-minimal', WARNINGS_ACP_SCRIPT);
      await relay.api('/api/custom-acp', {
        method: 'POST',
        body: {
          name: 'Touch Custom ACP Harness',
          bin: process.execPath,
          args: [minimal],
          authMode: 'own',
          acknowledgeWarnings: true,
        },
      });
      await page.goto(`${relay.base}/#/settings/apps`);
      const rec = page.locator('#recommended-tools');
      await expect(rec).toHaveAttribute('open', '');
      const row = rec.locator('.rec-row', { hasText: 'code-review' });
      await row.getByRole('button', { name: en.tools.recommendations.actions.applyAlways, exact: true }).click();
      const access = row.locator('details.library-access');
      await access.locator(':scope > summary').click();
      const customBtn = access.getByRole('button', { name: 'Touch Custom ACP Harness', exact: true });
      await expect(customBtn).toBeVisible();
      const box = await customBtn.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(43.5);
      const overflow = await page.evaluate(() => ({
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }));
      expect(overflow.docScroll).toBeLessThanOrEqual(overflow.winInner + 1);
    });
  });
});

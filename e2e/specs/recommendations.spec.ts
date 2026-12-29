import type { ToolLibraryView } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { DESIGN_MS, finishedReply, openToolCategory, proposedTeam, replayTour, settled, startChat } from '../support/app';

test.describe('recommended scenario tool kits in Settings', () => {
  test('auto-expands when zero tools are applied, remembers manual collapse, switches 12 kits via dropdown, and supports one-click mode switching and remove-all', async ({
    page,
    relay,
  }) => {
    test.setTimeout(120_000);
    await page.goto(`${relay.base}/#/settings/apps`);
    const section = page.locator('#recommended-tools');
    await expect(section).toBeVisible();
    await expect(section).toContainText('Recommended scenario kits');
    // Auto-expands when zero tools are applied yet.
    await expect(section).toHaveAttribute('open', '');
    await expect(section).toContainText('Never auto-upgraded');

    // Manual collapse is remembered on reload, and opening from the onboarding guide auto-expands it again.
    await section.locator(':scope > summary').click();
    await expect(section).not.toHaveAttribute('open', '');
    await page.reload();
    await expect(section).not.toHaveAttribute('open', '');

    await replayTour(page);
    const tour = page.getByRole('dialog', { name: 'Guided tour' });
    await tour
      .getByRole('navigation', { name: 'Tour topics' })
      .getByRole('button', { name: /^Apps & scenario kits/ })
      .click();
    await tour.getByRole('link', { name: 'Open Tools' }).click();
    await expect(tour).toBeHidden();
    await expect(section).toHaveAttribute('open', '');

    // Twelve scenario kits are selectable via a clean workflow dropdown (status counts render under the selected kit title).
    const kitSelect = section.getByRole('combobox', { name: 'Workflow scenario' });
    await expect(kitSelect).toBeVisible();
    await expect(kitSelect.locator('option')).toHaveCount(12);

    // Check the Engineering kit includes Native App debugging/publishing MCPs and Official CLIs.
    await expect(section.locator('.kit-panel')).toContainText('Expo (EAS Mobile)');
    await expect(section.locator('.kit-panel')).toContainText('BrowserStack');
    await expect(section.locator('.kit-panel')).toContainText('Official CLI');

    // One-click install & remove for a verified official CLI (Expo EAS CLI via fake-npm, isolated inside clis/recommended/eas).
    const easRow = section.locator('.rec-row', { hasText: 'Expo EAS CLI' });
    await expect(easRow).toBeVisible();
    const easInstallBtn = easRow.getByRole('button', { name: 'Install', exact: true });
    if ((await easInstallBtn.count()) > 0) {
      await easInstallBtn.click();
      await expect(easRow.locator('.rec-status')).toHaveText('Installed');
      await expect(easRow).toContainText('Managed by Harness Relay');
      await easRow.getByRole('button', { name: 'Remove', exact: true }).click();
      await expect(easRow.locator('.rec-status')).toHaveText('Not installed');
      await expect(easRow.getByRole('button', { name: 'Install', exact: true })).toBeVisible();
    }

    // Verify right-side buttons on an OAuth needs-signin MCP row sit cleanly side-by-side on one horizontal row on desktop.
    const expoRow = section.locator('.rec-row', { hasText: 'Expo (EAS Mobile)' });
    await expoRow.getByRole('button', { name: 'Apply (on-demand)', exact: true }).click();
    await expect(expoRow.locator('.rec-status')).toHaveText('Sign in needed');
    const signInBox = await expoRow.getByRole('button', { name: 'Sign in', exact: true }).boundingBox();
    const removeBox = await expoRow.getByRole('button', { name: 'Remove', exact: true }).boundingBox();
    expect(signInBox && removeBox).toBeTruthy();
    expect(Math.abs(signInBox!.y - removeBox!.y)).toBeLessThanOrEqual(4);
    await expoRow.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(expoRow.locator('.rec-status')).toHaveText('Not applied');

    // Check the expanded Data Engineering, BI & AI kit (pipelines, ML, LLM eval, Dagster+, Neon, dbt, Metabase, Astral uv).
    await kitSelect.selectOption('data-analytics');
    await expect(section.locator('.kit-panel')).toContainText('data-pipeline-modeling');
    await expect(section.locator('.kit-panel')).toContainText('ml-experiment-design');
    await expect(section.locator('.kit-panel')).toContainText('Dagster+');
    await expect(section.locator('.kit-panel')).toContainText('Neon Postgres');
    await expect(section.locator('.kit-panel')).toContainText('dbt CLI');
    await expect(section.locator('.kit-panel')).toContainText('Metabase CLI');
    await expect(section.locator('.kit-panel')).toContainText('Astral uv CLI');

    // Check the Hardware Design & Embedded kit (PCB review, BOM/Gerber sandboxed script, Microchip, KiCad CLI).
    await kitSelect.selectOption('hardware-design');
    await expect(section.locator('.kit-panel')).toContainText('pcb-schematic-layout-review');
    const bomRow = section.locator('.rec-row', { hasText: 'bom-gerber-fab-check' });
    await expect(bomRow).toContainText('Sandboxed script');
    await expect(section.locator('.kit-panel')).toContainText('Microchip Product Docs');
    await expect(section.locator('.kit-panel')).toContainText('KiCad CLI');

    const toolsInitial = await relay.api<ToolLibraryView>('/api/tools');
    const browserDefaultApplied = toolsInitial.browser.using ? 1 : 0;

    // Check the Cybersecurity & AppSec kit (threat modeling, OWASP audit, LLM/agent security, pentest/SARIF triage, SOC 2/ISO 27001 readiness, hygiene sandboxed script, Socket MCP, Semgrep/Trivy/Promptfoo CLIs).
    await expect(kitSelect.locator('option[value="cybersecurity"]')).toHaveText('Cybersecurity & AppSec');
    await kitSelect.selectOption('cybersecurity');
    await expect(section.locator('.kit-panel .kit-panel-stats')).toHaveText(
      new RegExp(`^${browserDefaultApplied}/25 applied · \\d+/9 CLIs installed$`),
    );
    await expect(section.locator('.kit-panel')).toContainText('threat-modeling');
    await expect(section.locator('.kit-panel')).toContainText('appsec-audit');
    await expect(section.locator('.kit-panel')).toContainText('llm-agent-security');
    await expect(section.locator('.kit-panel')).toContainText('vuln-triage-remediation');
    await expect(section.locator('.kit-panel')).toContainText('security-compliance-evidence');
    const secRow = section.locator('.rec-row', { hasText: 'supply-chain-secret-audit' });
    await expect(secRow).toContainText('Sandboxed script');
    await expect(section.locator('.kit-panel')).toContainText('Socket Supply-Chain Security');
    await expect(section.locator('.kit-panel')).toContainText('Semgrep CLI');
    await expect(section.locator('.kit-panel')).toContainText('Trivy CLI');
    await expect(section.locator('.kit-panel')).toContainText('Promptfoo CLI');

    // Check the Game Dev & 3D Modeling kit (5 offline skills + Meshy/Tripo3D/Spline/Scenario + official CLIs).
    await kitSelect.selectOption('game-dev');
    await expect(section.locator('.kit-panel')).toContainText('3d-retopology-uv');
    await expect(section.locator('.kit-panel')).toContainText('Meshy 3D');
    await expect(section.locator('.kit-panel')).toContainText('Blender CLI');

    // Check Manim Community and HyperFrames skills & CLIs across Marketing, Deep Research, and Product Design kits.
    await kitSelect.selectOption('marketing-research');
    await expect(section.locator('.kit-panel .kit-panel-stats')).toHaveText(
      new RegExp(`^${browserDefaultApplied}/16 applied · \\d+/3 CLIs installed$`),
    );
    await expect(section.locator('.kit-panel')).toContainText('manim-math-animation');
    await expect(section.locator('.kit-panel')).toContainText('hyperframes-video');
    await expect(section.locator('.kit-panel')).toContainText('Manim Community CLI');
    await expect(section.locator('.kit-panel')).toContainText('HyperFrames CLI');

    await kitSelect.selectOption('deep-research');
    await expect(section.locator('.kit-panel .kit-panel-stats')).toHaveText(
      new RegExp(`^${browserDefaultApplied}/15 applied · \\d+/2 CLIs installed$`),
    );
    await expect(section.locator('.kit-panel')).toContainText('manim-math-animation');
    await expect(section.locator('.kit-panel')).toContainText('Manim Community CLI');

    await kitSelect.selectOption('product-design');
    await expect(section.locator('.kit-panel .kit-panel-stats')).toHaveText(
      new RegExp(`^${browserDefaultApplied}/16 applied · \\d+/2 CLIs installed$`),
    );
    await expect(section.locator('.kit-panel')).toContainText('hyperframes-video');
    await expect(section.locator('.kit-panel')).toContainText('HyperFrames CLI');

    // Switch to Finance & Legal Review kit (four offline skills + Stripe + Notion + Drive + Mail + DuckDB/Pandoc CLIs).
    await kitSelect.selectOption('finance-legal');
    await expect(section.locator('.kit-panel')).toContainText('contract-redline');

    // Inspect bundled Scheme A sandboxed script on ledger-reconciliation and save it as a pinned Fixed Command.
    const ledgerRow = section.locator('.rec-row', { hasText: 'ledger-reconciliation' });
    await expect(ledgerRow).toContainText('Sandboxed script');
    await ledgerRow.getByRole('button', { name: 'Preview', exact: true }).click();
    const scriptDialog = page.getByRole('dialog');
    await scriptDialog.getByRole('button', { name: 'Sandboxed script', exact: true }).click();
    await expect(scriptDialog.locator('.skill-preview-raw')).toContainText('node:fs');
    await expect(scriptDialog.getByRole('link', { name: 'What are fixed commands?' })).toHaveAttribute(
      'href',
      'https://harnessrelay.app/docs/permissions/#secrets',
    );
    await expect(scriptDialog).toContainText('Not added yet');
    // Save button is vertically centered beside the folder input.
    const folderInputBox = await scriptDialog.locator('#skill-script-folder-input').boundingBox();
    const saveCmdBtn = scriptDialog.getByRole('button', { name: 'Save as fixed command', exact: true });
    const saveCmdBtnBox = await saveCmdBtn.boundingBox();
    expect(folderInputBox && saveCmdBtnBox).toBeTruthy();
    const inputCenterY = folderInputBox!.y + folderInputBox!.height / 2;
    const btnCenterY = saveCmdBtnBox!.y + saveCmdBtnBox!.height / 2;
    expect(Math.abs(inputCenterY - btnCenterY)).toBeLessThanOrEqual(4);
    await saveCmdBtn.click();
    await expect(scriptDialog).toContainText('Saved "reconcile-csv" as a fixed command');
    await expect(scriptDialog).toContainText('Added as fixed command');
    const handoffs = await relay.api<{ folders: { commands: { name: string; hosts: string[] }[] }[] }>('/api/handoffs');
    expect(handoffs.folders.some((f) => f.commands.some((c) => c.name === 'reconcile-csv' && c.hosts.length === 0))).toBe(true);
    // Remove fixed command directly from the Sandboxed script tab.
    await scriptDialog.getByRole('button', { name: 'Remove fixed command', exact: true }).click();
    await expect(scriptDialog).toContainText('Removed fixed command "reconcile-csv"');
    await expect(scriptDialog).toContainText('Not added yet');
    const handoffsAfter = await relay.api<{ folders: { commands: { name: string }[] }[] }>('/api/handoffs');
    expect(handoffsAfter.folders.some((f) => f.commands.some((c) => c.name === 'reconcile-csv'))).toBe(false);
    await scriptDialog.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(scriptDialog).toBeHidden();

    // Preview an unapplied skill before installing (formatted view + raw SKILL.md toggle; read-only until applied).
    const redlineRow = section.locator('.rec-row', { hasText: 'contract-redline' });
    await redlineRow.getByRole('button', { name: 'Preview', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Contract Playbook Review & Redline');
    await expect(dialog).toContainText('anthropics/knowledge-work-plugins');
    await expect(dialog).toContainText('Apply this skill to edit it directly here.');
    await expect(dialog.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Raw SKILL.md', exact: true }).click();
    await expect(dialog.locator('.skill-preview-raw')).toContainText('name: contract-redline');
    await expect(dialog.locator('.skill-preview-raw')).toContainText('## Safety Boundaries');
    await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
    await expect(dialog).toBeHidden();

    // One-click kit bulk transitions: Apply kit (on-demand) -> Set all to always-on -> Set all to on-demand -> Remove all.
    await section.getByRole('button', { name: 'Apply kit (on-demand)', exact: true }).click();
    const financeRow = section.locator('.rec-row', { hasText: 'ledger-reconciliation' });
    await expect(redlineRow.locator('.rec-status')).toHaveText('On-demand');
    await expect(financeRow.locator('.rec-status')).toHaveText('On-demand');

    // One-click switch all ready items to Always on, then one-click switch all back to On-demand.
    await section.getByRole('button', { name: 'Set all to always-on', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('Always on');
    await expect(financeRow.locator('.rec-status')).toHaveText('Always on');

    await section.getByRole('button', { name: 'Set all to on-demand', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('On-demand');
    await expect(financeRow.locator('.rec-status')).toHaveText('On-demand');

    // Mix modes (one always-on, one on-demand), then verify one-click Remove all clears both!
    await financeRow.getByRole('button', { name: 'Switch to always-on', exact: true }).click();
    await expect(financeRow.locator('.rec-status')).toHaveText('Always on');
    await section.getByRole('button', { name: 'Remove all', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('Not applied');
    await expect(financeRow.locator('.rec-status')).toHaveText('Not applied');

    // Apply the single Contract redline skill in on-demand mode.
    await redlineRow.getByRole('button', { name: 'Apply (on-demand)', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('On-demand');

    // Verify in Tool library that it is saved with onDemand=true and providers=[] (zero token overhead on unrelated chats).
    const lib = await relay.api<ToolLibraryView>('/api/tools');
    const savedSkill = lib.skills.find((s) => s.name === 'contract-redline');
    expect(savedSkill).toBeTruthy();
    expect(savedSkill!.providers).toEqual([]);
    expect(savedSkill!.onDemand).toBe(true);

    // Switch it to Always on, then back to On-demand, then Disable, then Re-enable, then Remove.
    await redlineRow.getByRole('button', { name: 'Switch to always-on', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('Always on');

    await redlineRow.getByRole('button', { name: 'Switch to on-demand', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('On-demand');

    await redlineRow.getByRole('button', { name: 'Disable', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('Disabled');

    await redlineRow.getByRole('button', { name: 'Re-enable', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('Not applied');

    // Apply on-demand in Tool library view check.
    await redlineRow.getByRole('button', { name: 'Apply (on-demand)', exact: true }).click();
    await expect(redlineRow.locator('.rec-status')).toHaveText('On-demand');
    await page.goto(`${relay.base}/#/settings/tools`);
    const skillsCat = await openToolCategory(page, 'Skills');
    await expect(skillsCat).toContainText('contract-redline');
    await expect(skillsCat).toContainText('On-demand');
    // Preview, inline-edit, live-preview, save, and reset an installed skill directly from Tool library → Skills.
    await skillsCat.getByRole('button', { name: 'Preview', exact: true }).first().click();
    const libDialog = page.getByRole('dialog');
    await expect(libDialog).toContainText('Contract Playbook Review & Redline');
    await libDialog.getByRole('button', { name: 'Edit', exact: true }).click();
    const editor = libDialog.getByRole('textbox', { name: 'SKILL.md content' });
    await expect(editor).toBeVisible();
    const originalText = await editor.inputValue();
    // Removing frontmatter triggers live SKILL.md format validation and disables Save.
    await editor.fill('# Missing frontmatter only');
    await expect(libDialog.getByRole('alert')).toContainText('YAML frontmatter');
    await expect(libDialog.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await editor.fill(`${originalText}\n## Team Note\nAlways flag auto-renewal clauses.\n`);
    await expect(libDialog).toContainText('Unsaved changes');
    // Clicking Discard restores the original draft without closing.
    await libDialog.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(libDialog).not.toContainText('Unsaved changes');
    await editor.fill(`${originalText}\n## Team Note\nAlways flag auto-renewal clauses.\n`);
    await expect(libDialog).toContainText('Unsaved changes');
    // Switching back to Formatted shows the live unsaved preview before saving.
    await libDialog.getByRole('button', { name: 'Formatted', exact: true }).click();
    await expect(libDialog.locator('.skill-preview-rendered')).toContainText('Always flag auto-renewal clauses.');
    await libDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(libDialog).toContainText('Saved');
    await expect(libDialog).toContainText('Edited locally');
    // Explicit two-step Reset to default hides Discard/Save/Close while confirming and uses ghost danger button styling.
    await libDialog.getByRole('button', { name: 'Reset to default', exact: true }).click();
    await expect(libDialog.getByRole('button', { name: 'Discard', exact: true })).toHaveCount(0);
    await expect(libDialog.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    const confirmResetBtn = libDialog.getByRole('button', { name: 'Confirm reset', exact: true });
    await expect(confirmResetBtn).toHaveClass(/ghost/);
    await expect(confirmResetBtn).toHaveClass(/danger/);
    await confirmResetBtn.click();
    await expect(libDialog).toContainText('Restored to built-in default');
    await expect(libDialog.locator('.skill-preview-custom')).toHaveCount(0);
    await expect(libDialog.locator('.skill-preview-rendered')).not.toContainText('Always flag auto-renewal clauses.');
    await page.keyboard.press('Escape');
    await expect(libDialog).toBeHidden();

    // Remove via Recommended kits (stays open when switching back between Settings categories) and confirm it leaves the library.
    await page.goto(`${relay.base}/#/settings/apps`);
    await expect(section).toHaveAttribute('open', '');
    await section.getByRole('combobox', { name: 'Workflow scenario' }).selectOption('finance-legal');
    await section.locator('.rec-row', { hasText: 'contract-redline' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(section.locator('.rec-row', { hasText: 'contract-redline' }).locator('.rec-status')).toHaveText('Not applied');

    // Collapse it again, then verify Settings search finds Recommended scenario kits and individual kits,
    // auto-expanding and switching the dropdown directly to the matched kit.
    await section.locator(':scope > summary').click();
    await expect(section).not.toHaveAttribute('open', '');
    const search = page.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('context7');
    const hit = page
      .locator('.settings-search-results')
      .getByRole('link')
      .filter({ has: page.locator('.settings-result-title', { hasText: 'Recommended scenario kits' }) });
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(section).toHaveAttribute('open', '');
    await expect(section).toBeInViewport();

    // Searching a kit-specific official MCP (Quartr / Meshy) opens Recommended scenario kits directly on that kit.
    await search.fill('Quartr');
    const kitHit = page
      .locator('.settings-search-results')
      .getByRole('link')
      .filter({ has: page.locator('.settings-result-title', { hasText: 'Investing & Market Research' }) });
    await expect(kitHit).toBeVisible();
    await kitHit.click();
    await expect(section).toHaveAttribute('open', '');
    await expect(section.getByRole('combobox', { name: 'Workflow scenario' })).toHaveValue('investing-research');

    await search.fill('Meshy');
    const gameHit = page
      .locator('.settings-search-results')
      .getByRole('link')
      .filter({ has: page.locator('.settings-result-title', { hasText: 'Game Dev & 3D Modeling' }) });
    await expect(gameHit).toBeVisible();
    await gameHit.click();
    await expect(section).toHaveAttribute('open', '');
    await expect(section.getByRole('combobox', { name: 'Workflow scenario' })).toHaveValue('game-dev');

    // Regression: switching kits and applying after arriving via Settings search keeps the chosen kit and status notice.
    await section.getByRole('combobox', { name: 'Workflow scenario' }).selectOption('finance-legal');
    await section
      .locator('.rec-row', { hasText: 'contract-redline' })
      .getByRole('button', { name: 'Apply (on-demand)', exact: true })
      .click();
    await expect(section.getByRole('combobox', { name: 'Workflow scenario' })).toHaveValue('finance-legal');
    await expect(section.locator('.recommended-notice')).toContainText('Applied 1');
  });

  test('starts collapsed once at least one recommended tool is already applied', async ({ page, relay }) => {
    const toolsBefore = await relay.api<ToolLibraryView>('/api/tools');
    const browserDefaultApplied = toolsBefore.browser.using ? 1 : 0;
    await relay.api('/api/tools/recommendations/apply', {
      method: 'POST',
      body: { itemIds: ['skill:contract-redline'], mode: 'on-demand' },
    });
    await page.goto(`${relay.base}/#/settings/apps`);
    const section = page.locator('#recommended-tools');
    await expect(section).toBeVisible();
    await expect(section).toContainText(`${1 + browserDefaultApplied} applied`);
    await expect(section).not.toHaveAttribute('open', '');
  });

  test('matches Common apps card layout, flush hover corners, and mobile tap targets across viewports', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/apps`);
    const section = page.locator('#recommended-tools');
    const appsCard = page.locator('#settings-apps');
    await expect(section).toBeVisible();
    await expect(appsCard).toBeVisible();
    await expect(section).toHaveAttribute('open', '');

    for (const viewport of [
      { width: 320, height: 780 },
      { width: 360, height: 780 },
      { width: 768, height: 1024 },
      { width: 1024, height: 900 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      for (const expanded of [true, false]) {
        const isOpen = (await section.getAttribute('open')) !== null;
        if (isOpen !== expanded) {
          await section.locator(':scope > summary').click();
        }
        if (expanded) await expect(section).toHaveAttribute('open', '');
        else await expect(section).not.toHaveAttribute('open', '');

        const metrics = await page.evaluate(() => {
          const rec = document.querySelector('#recommended-tools') as HTMLElement;
          const recSummary = document.querySelector('#recommended-tools > summary') as HTMLElement;
          const recTitle = document.querySelector('#recommended-tools .recommended-tools-title') as HTMLElement;
          const recTitleText = recTitle.querySelector('span') as HTMLElement;
          const recMeta = document.querySelector('#recommended-tools .recommended-tools-meta') as HTMLElement;
          const recBody = document.querySelector('#recommended-tools .recommended-tools-body') as HTMLElement;
          const apps = document.querySelector('#settings-apps') as HTMLElement;
          const appsTitle = document.querySelector('#settings-apps > .section-title') as HTMLElement;

          const recRect = rec.getBoundingClientRect();
          const appsRect = apps.getBoundingClientRect();
          const recTitleRect = recTitleText.getBoundingClientRect();
          const appsTitleRect = appsTitle.getBoundingClientRect();
          const recSumRect = recSummary.getBoundingClientRect();

          const recCardStyle = getComputedStyle(rec);
          const recSummaryStyle = getComputedStyle(recSummary);
          const recTitleStyle = getComputedStyle(recTitle);
          const recMetaStyle = getComputedStyle(recMeta);
          const recBodyStyle = getComputedStyle(recBody);
          const appsTitleStyle = getComputedStyle(appsTitle);

          return {
            overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            cardLeftDiff: Math.abs(recRect.left - appsRect.left),
            cardWidthDiff: Math.abs(recRect.width - appsRect.width),
            titleLeftDiff: Math.abs(recTitleRect.left - appsTitleRect.left),
            titleTopDiff: Math.abs(recTitleRect.top - recRect.top - (appsTitleRect.top - appsRect.top)),
            recTitleFont: `${recTitleStyle.fontSize}/${recTitleStyle.fontWeight}/${recTitleStyle.lineHeight}`,
            appsTitleFont: `${appsTitleStyle.fontSize}/${appsTitleStyle.fontWeight}/${appsTitleStyle.lineHeight}`,
            recMetaWeight: recMetaStyle.fontWeight,
            cardRadius: parseFloat(recCardStyle.borderTopLeftRadius),
            cardBorder: parseFloat(recCardStyle.borderTopWidth),
            sumTopLeftRadius: parseFloat(recSummaryStyle.borderTopLeftRadius),
            sumTopRightRadius: parseFloat(recSummaryStyle.borderTopRightRadius),
            sumBottomLeftRadius: parseFloat(recSummaryStyle.borderBottomLeftRadius),
            sumBottomRightRadius: parseFloat(recSummaryStyle.borderBottomRightRadius),
            sumHeight: recSumRect.height,
            bodyPadLeft: parseFloat(recBodyStyle.paddingLeft),
            bodyPadRight: parseFloat(recBodyStyle.paddingRight),
            bodyPadBottom: parseFloat(recBodyStyle.paddingBottom),
          };
        });

        expect(metrics.overflow).toBeLessThanOrEqual(1);
        expect(metrics.cardLeftDiff).toBeLessThanOrEqual(1);
        expect(metrics.cardWidthDiff).toBeLessThanOrEqual(1);
        expect(metrics.titleLeftDiff).toBeLessThanOrEqual(1);
        expect(metrics.titleTopDiff).toBeLessThanOrEqual(1);
        expect(metrics.recTitleFont).toBe(metrics.appsTitleFont);
        expect(metrics.recMetaWeight).toBe('400');
        expect(metrics.sumHeight).toBeGreaterThanOrEqual(44);
        const innerRadius = metrics.cardRadius - metrics.cardBorder;
        expect(metrics.sumTopLeftRadius).toBeCloseTo(innerRadius, 1);
        expect(metrics.sumTopRightRadius).toBeCloseTo(innerRadius, 1);
        if (expanded) {
          expect(metrics.sumBottomLeftRadius).toBe(0);
          expect(metrics.sumBottomRightRadius).toBe(0);
          expect(metrics.bodyPadLeft).toBe(20);
          expect(metrics.bodyPadRight).toBe(20);
          expect(metrics.bodyPadBottom).toBe(18);
        } else {
          expect(metrics.sumBottomLeftRadius).toBeCloseTo(innerRadius, 1);
          expect(metrics.sumBottomRightRadius).toBeCloseTo(innerRadius, 1);
        }
      }
    }

    // On a 360px phone (expanded), the workflow dropdown and action buttons all meet >= 44px touch height with zero horizontal overflow.
    await page.setViewportSize({ width: 360, height: 780 });
    await section.locator(':scope > summary').click();
    await expect(section).toHaveAttribute('open', '');

    const kitSelect = section.getByRole('combobox', { name: 'Workflow scenario' });
    await expect(kitSelect).toBeVisible();
    await expect(kitSelect.locator('option')).toHaveCount(12);
    const selectBox = await kitSelect.boundingBox();
    expect(selectBox!.height).toBeGreaterThanOrEqual(44);

    const kitAction = section.locator('.kit-panel-actions button').first();
    const kitActionBox = await kitAction.boundingBox();
    expect(kitActionBox!.height).toBeGreaterThanOrEqual(44);

    const firstAction = section.locator('.rec-row-actions button').first();
    const actionBox = await firstAction.boundingBox();
    expect(actionBox!.height).toBeGreaterThanOrEqual(44);
  });

  test('shows dismissible scenario tool-kit shortcut in New chat, New automation, and New project until applied or dismissed', async ({
    page,
    relay,
  }) => {
    // 1. Appears across all three creation flows when zero recommended tools are applied, preserving typed drafts on return.
    await page.goto(`${relay.base}/#/new`);
    await page.locator('#first-question').fill('Draft chat question to keep');
    await expect(page.locator('.creation-kits-nudge')).toBeVisible();
    await page.locator('.creation-kits-nudge').getByRole('link', { name: 'Pick scenario tool kits', exact: true }).click();
    await expect(page).toHaveURL(/#\/settings\/apps$/);
    await expect(page.locator('#recommended-tools')).toHaveAttribute('open', '');
    await page.getByRole('link', { name: 'Return to new chat draft' }).first().click();
    await expect(page).toHaveURL(/#\/new$/);
    await expect(page.locator('#first-question')).toHaveValue('Draft chat question to keep');

    for (const { url, returnLabel } of [
      { url: `${relay.base}/#/schedule`, returnLabel: 'Return to automation draft' },
      { url: `${relay.base}/#/new-project`, returnLabel: 'Return to new project draft' },
    ]) {
      await page.goto(url);
      const nudge = page.locator('.creation-kits-nudge');
      await expect(nudge).toBeVisible();
      await nudge.getByRole('link', { name: 'Pick scenario tool kits', exact: true }).click();
      await expect(page).toHaveURL(/#\/settings\/apps$/);
      await expect(page.locator('#recommended-tools')).toHaveAttribute('open', '');
      await expect(page.getByRole('link', { name: returnLabel }).first()).toBeVisible();
    }

    // 2. Dismissing hides it across all creation pages.
    await page.goto(`${relay.base}/#/new`);
    await page.getByRole('button', { name: 'Dismiss scenario tool kits tip', exact: true }).click();
    await expect(page.locator('.creation-kits-nudge')).toHaveCount(0);
    await page.goto(`${relay.base}/#/schedule`);
    await expect(page.locator('.creation-kits-nudge')).toHaveCount(0);
    await page.goto(`${relay.base}/#/new-project`);
    await expect(page.locator('.creation-kits-nudge')).toHaveCount(0);

    // 3. Clearing dismissal and applying a tool also hides it automatically.
    await page.evaluate(() => localStorage.removeItem('relay:kits-prompt-dismissed'));
    await relay.api('/api/tools/recommendations/apply', {
      method: 'POST',
      body: { itemIds: ['skill:game-design-doc'], mode: 'on-demand' },
    });
    await page.goto(`${relay.base}/#/new`);
    await expect(page.locator('.creation-kits-nudge')).toHaveCount(0);
  });
});

test.describe('Auto Team dynamic tool recommendations and on-demand auto-attach', () => {
  test('auto-expands the team design card with recommended tools inside when waiting for confirmation, surfaces notifications and For me to handle, and only installs checked ones on confirm', async ({
    page,
    relay,
  }) => {
    const id = await startChat(page, 'Review this contract e2e:team=claude e2e:recommend=skill:contract-redline,mcp:context7 e2e:skills', {
      autoConfirm: false,
    });

    // Team design card is automatically expanded (not folded) with recommended tools nested INSIDE .plan-card.
    const card = await proposedTeam(page);
    await expect(card).toBeVisible({ timeout: DESIGN_MS });
    await expect(page.locator('.plan-card.plan-folded')).toHaveCount(0);
    await expect(page.locator('.plan-recommendations-card')).toHaveCount(0);
    const recBlock = card.locator('.plan-recommendations');
    await expect(recBlock).toBeVisible();
    await expect(recBlock).toContainText('Recommended tools for this task');

    // Sidebar status and Notification Inbox surface the `confirm` notification.
    await expect(page.locator('.conv-status.confirm')).toContainText('Confirm the team');
    await expect
      .poll(async () => {
        const items = await relay.api<{ conversationId?: string; kind: string }[]>('/api/notifications');
        return items.find((n) => n.conversationId === id && n.kind === 'confirm');
      })
      .toMatchObject({ kind: 'confirm' });

    // Moving this chat into a project also surfaces it in the project board's "For me to handle".
    const group = await relay.api<{ id: string }>('/api/groups', {
      method: 'POST',
      body: { name: 'Confirm Team Project' },
    });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Review contract with recommended tools' },
    });
    await relay.api(`/api/conversations/${id}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
    await page.goto(`${relay.base}/#/task/${group.id}`);
    const pendingBox = page.locator('.project-pending');
    await expect(pendingBox).toContainText('Review team');
    await pendingBox.getByRole('link', { name: /Review team/ }).click();
    await expect(card).toBeVisible();
    await expect(recBlock).toBeVisible();

    // Responsive check across phone/tablet/desktop viewports: zero horizontal overflow and >= 44px touch targets on narrow screens.
    for (const viewport of [
      { width: 320, height: 780 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow).toBeLessThanOrEqual(1);
      if (viewport.width <= 600) {
        const checkBox = await recBlock.locator('.plan-rec-check').first().boundingBox();
        expect(checkBox!.height).toBeGreaterThanOrEqual(44);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    // Both zero-config items start checked; preview the proposed skill right inside the team design card before confirming.
    const redlineBox = recBlock.getByRole('checkbox', { name: /contract-redline/ });
    const context7Box = recBlock.getByRole('checkbox', { name: /Context7/ });
    await expect(redlineBox).toBeChecked();
    await expect(context7Box).toBeChecked();
    await recBlock.getByRole('button', { name: 'Preview', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Contract Playbook Review & Redline');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await context7Box.uncheck();

    await card.getByRole('button', { name: 'Confirm team', exact: true }).click();
    const reply = await finishedReply(page, 'Claude');
    await settled(relay, id);

    // Team design folds into one line (no standalone card outside it); expanding View team shows the applied tool inside.
    await expect(page.locator('.plan-card.plan-folded')).toBeVisible();
    await expect(page.locator('.plan-recommendations-card')).toHaveCount(0);
    await page.locator('.plan-card.plan-folded').getByRole('button', { name: 'View team', exact: true }).click();
    const unfoldedRec = page.locator('.plan-card .plan-recommendations');
    await expect(unfoldedRec).toBeVisible();
    await expect(unfoldedRec).toContainText('Applied (on-demand)');

    // Claude actually received and read the newly applied bundled skill!
    await expect(reply).toContainText('I read the skill contract-redline: “# Contract Playbook Review & Redline”.');

    // Tool library holds contract-redline (on-demand), NOT unchecked context7.
    const lib = await relay.api<ToolLibraryView>('/api/tools');
    expect(lib.skills.some((s) => s.name === 'contract-redline' && s.onDemand && s.providers.length === 0)).toBe(true);
    expect(lib.mcpServers.some((m) => m.name === 'context7')).toBe(false);
  });

  test('auto-applies all recommended tools immediately on autoConfirm without pausing, notifications, or For me to handle, and attaches on-demand tools cleanly', async ({
    page,
    relay,
  }) => {
    // Pre-apply root-cause-debug in on-demand mode via API.
    await relay.api('/api/tools/recommendations/apply', {
      method: 'POST',
      body: { itemIds: ['skill:root-cause-debug'], mode: 'on-demand' },
    });

    // 1. On autoConfirm ("start answering right away"), all suggested scenario tools are applied immediately
    //    on demand, Claude starts answering without pausing, and no confirm notification or project "For me to handle" appears.
    const id1 = await startChat(page, 'Triage this outage e2e:team=claude e2e:recommend=skill:incident-triage,mcp:context7 e2e:skills', {
      autoConfirm: true,
    });

    const reply1 = await finishedReply(page, 'Claude');
    await settled(relay, id1);

    // Claude immediately received and read the auto-applied skill on the very first turn (without leaking root-cause-debug).
    await expect(reply1).toContainText('I read the skill incident-triage');
    await expect(reply1).not.toContainText('root-cause-debug');

    const libAfter = await relay.api<ToolLibraryView>('/api/tools');
    expect(libAfter.skills.some((s) => s.name === 'incident-triage' && s.onDemand && s.providers.length === 0)).toBe(true);
    expect(libAfter.mcpServers.some((m) => m.name === 'context7' && m.onDemand && m.providers.length === 0)).toBe(true);

    // No standalone card outside .plan-card; unfolding View team shows the applied recommended tools inside .plan-card.
    await expect(page.locator('.plan-recommendations-card')).toHaveCount(0);
    await expect(page.locator('.plan-card.plan-folded')).toBeVisible();
    await page.locator('.plan-card.plan-folded').getByRole('button', { name: 'View team', exact: true }).click();
    const unfoldedRec = page.locator('.plan-card .plan-recommendations');
    await expect(unfoldedRec).toBeVisible();
    await expect(unfoldedRec).toContainText('incident-triage');
    await expect(unfoldedRec).toContainText('Context7');
    await expect(unfoldedRec).toContainText('Applied (on-demand)');

    // No confirm notification recorded and not surfaced in Project Board "For me to handle".
    const notifications = await relay.api<{ conversationId?: string; kind: string }[]>('/api/notifications');
    expect(notifications.some((n) => n.conversationId === id1 && n.kind === 'confirm')).toBe(false);
    const group = await relay.api<{ id: string }>('/api/groups', {
      method: 'POST',
      body: { name: 'Auto Tools Project' },
    });
    await relay.api(`/api/groups/${group.id}/task`, {
      method: 'PUT',
      body: { task: true, goal: 'Verify no pending decision on autoConfirm' },
    });
    await relay.api(`/api/conversations/${id1}/group`, { method: 'PUT', body: { groupId: group.id, confirmTask: true } });
    await page.goto(`${relay.base}/#/task/${group.id}`);
    await expect(page.locator('.project-pending')).toContainText('Nothing to handle');

    // 2. A chat where the lead agent attaches already-applied on-demand skill:root-cause-debug delivers it straight to Claude!
    const id2 = await startChat(page, 'Debug this crash e2e:team=claude e2e:attachtools=skill:root-cause-debug e2e:skills', {
      autoConfirm: false,
    });
    const card2 = await proposedTeam(page);
    await expect(card2).toBeVisible({ timeout: DESIGN_MS });
    await expect(card2.locator('.plan-attached-tool')).toContainText('skill:root-cause-debug');
    await card2.getByRole('button', { name: 'Confirm team', exact: true }).click();
    const reply2 = await finishedReply(page, 'Claude');
    await settled(relay, id2);
    await expect(reply2).toContainText('I read the skill root-cause-debug: “# Root-Cause Debugging”.');
  });

  test('Suggest a tool or kit opens Tell us what is not working switched directly to the Idea tab', async ({ page, relay }) => {
    await page.goto(`${relay.base}/#/settings/apps`);
    const rec = page.locator('#recommended-tools');
    await expect(rec).toHaveAttribute('open', '');

    const suggest = rec.getByRole('button', { name: 'Suggest a tool or kit', exact: true });
    await expect(suggest).toBeVisible();
    await suggest.click();

    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    await expect(dialog).toBeVisible();
    const idea = dialog.getByRole('button', { name: 'Idea', exact: true });
    await expect(idea).toHaveAttribute('aria-pressed', 'true');
    await expect(idea).toBeFocused();
    await expect(dialog.getByRole('textbox', { name: 'Details' })).toHaveAttribute(
      'placeholder',
      'What would you like it to do? When would you use it?',
    );
  });
});

test.describe('first-run 2-step onboarding flow and default Browser access', () => {
  test.use({ tour: true });

  test('guides a first-time user from ready member directly to asking a question while keeping creation-page shortcuts and default Browser access', async ({
    page,
    relay,
  }) => {
    // 1. On first visit with a ready member, Home shows the 2-step cue (Add a member → Try a question) without Pick tool kits.
    const steps = page.getByRole('list', { name: 'Getting started steps' });
    await expect(steps).toBeVisible();
    await expect(steps.locator('.home-step')).toHaveCount(2);
    await expect(steps.locator('.home-step').nth(0)).toHaveClass(/done/);
    await expect(steps.locator('.home-step').nth(0)).toContainText('Add a member');
    await expect(steps.locator('.home-step').nth(1)).toHaveAttribute('aria-current', 'step');
    await expect(steps.locator('.home-step').nth(1)).toContainText('Try a question');

    const actions = page.locator('.home-actions');
    await expect(actions.getByRole('link', { name: 'Pick scenario tool kits', exact: true })).toHaveCount(0);
    await expect(actions.getByRole('link', { name: 'Try a question', exact: true })).toHaveAttribute('href', '#/new');
    await expect(actions.getByRole('button', { name: 'More to create', exact: true })).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Take the tour', exact: true })).toBeVisible();

    // Responsive check on Home with the 2-step cue across phone, tablet, and desktop viewports.
    for (const viewport of [
      { width: 320, height: 780 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1280, height: 900 },
    ]) {
      await page.setViewportSize(viewport);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(overflow, `Home overflow at ${viewport.width}px`).toBeLessThanOrEqual(1);
    }
    await page.setViewportSize({ width: 1280, height: 900 });

    // 2. Settings → Members points directly to asking a question (no Pick scenario tool kits step 2).
    await page.goto(`${relay.base}/#/settings/overview`);
    const nextBanner = page.locator('#settings-overview .overview-next-step');
    await expect(nextBanner).toBeVisible();
    await expect(nextBanner.getByRole('link', { name: /Pick scenario tool kits/ })).toHaveCount(0);
    const startAsking = nextBanner.getByRole('link', { name: 'Start asking', exact: true });
    await expect(startAsking).toHaveAttribute('href', '#/new');

    // 3. Settings → Tools still auto-expands Recommended scenario kits (no onboarding banner), and Common apps → Browser defaults to all members.
    await page.goto(`${relay.base}/#/settings/apps`);
    const rec = page.locator('#recommended-tools');
    await expect(rec).toHaveAttribute('open', '');
    await expect(rec.locator('.recommended-onboarding')).toHaveCount(0);

    const browserRow = page.locator('#settings-apps-browser');
    await expect(browserRow).toBeVisible();
    await browserRow.locator(':scope > details > summary').click();
    const browserAccess = browserRow.locator('.app-chat-access > summary');
    await expect(browserAccess).toContainText(/Members using this tool · \d+/);
    const tools = await relay.api<ToolLibraryView>('/api/tools');
    const browserProviders = tools.relayTools.find((g) => g.group === 'browser')?.providers ?? [];
    expect(browserProviders.length).toBeGreaterThanOrEqual(11);
    expect(browserProviders).toContain('claude');

    // 4. Creation pages (New chat / New automation / New project) still preserve the scenario tool-kit shortcut even with Browser enabled by default.
    for (const path of ['#/new', '#/schedule', '#/new-project']) {
      await page.goto(`${relay.base}/${path}`);
      await expect(page.locator('.creation-kits-nudge')).toBeVisible();
    }

    // 5. Starting a chat hides the first-run stepper on Home and the next-step banner in Settings → Members.
    const id = await startChat(page, 'Hello team e2e:team=claude', { autoConfirm: true });
    await finishedReply(page, 'Claude');
    await settled(relay, id);
    await page.locator('.sidebar').getByRole('link', { name: 'Harness Relay', exact: true }).click();
    await expect(page.locator('.home-steps')).toHaveCount(0);
    await expect(page.locator('.home-actions .home-start')).toHaveAttribute('href', '#/new');
    await page.goto(`${relay.base}/#/settings/overview`);
    await expect(page.locator('#settings-overview .overview-next-step')).toHaveCount(0);
  });
});

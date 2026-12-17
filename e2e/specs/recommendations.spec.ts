import type { ToolLibraryView } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { DESIGN_MS, finishedReply, openToolCategory, proposedTeam, replayTour, settled, startChat } from '../support/app';

test.describe('recommended scenario tool kits in Settings', () => {
  test('starts collapsed by default, auto-expands from the onboarding guide and search, and supports one-click mode switching and remove-all', async ({
    page,
    relay,
  }) => {
    await page.goto(`${relay.base}/#/settings/apps`);
    const section = page.locator('#recommended-tools');
    await expect(section).toBeVisible();
    await expect(section).toContainText('Recommended scenario kits');
    // Starts collapsed by default.
    await expect(section).not.toHaveAttribute('open', '');

    // Opening from the onboarding guide automatically expands Recommended scenario kits.
    await replayTour(page);
    const tour = page.getByRole('dialog', { name: 'Guided tour' });
    await tour
      .getByRole('navigation', { name: 'Tour topics' })
      .getByRole('button', { name: /^Apps & scenario kits/ })
      .click();
    await tour.getByRole('link', { name: 'Open Tools' }).click();
    await expect(tour).toBeHidden();
    await expect(section).toHaveAttribute('open', '');
    await expect(section).toContainText('Never auto-upgraded');

    // Nine scenario kit tabs are rendered.
    const tabs = section.getByRole('tab');
    await expect(tabs).toHaveCount(9);

    // Switch to Finance & Legal Review kit (four offline skills + Notion + Drive + Mail).
    await section.getByRole('tab', { name: /Finance & Legal Review/ }).click();
    await expect(section.locator('.kit-panel')).toContainText('contract-redline');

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
    // Explicit two-step Reset to default restores the bundled offline snapshot.
    await libDialog.getByRole('button', { name: 'Reset to default', exact: true }).click();
    await libDialog.getByRole('button', { name: 'Confirm reset', exact: true }).click();
    await expect(libDialog).toContainText('Restored to built-in default');
    await expect(libDialog.locator('.skill-preview-custom')).toHaveCount(0);
    await expect(libDialog.locator('.skill-preview-rendered')).not.toContainText('Always flag auto-renewal clauses.');
    await page.keyboard.press('Escape');
    await expect(libDialog).toBeHidden();

    // Remove via Recommended kits (stays open when switching back between Settings categories) and confirm it leaves the library.
    await page.goto(`${relay.base}/#/settings/apps`);
    await expect(section).toHaveAttribute('open', '');
    await section.getByRole('tab', { name: /Finance & Legal Review/ }).click();
    await section.locator('.rec-row', { hasText: 'contract-redline' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(section.locator('.rec-row', { hasText: 'contract-redline' }).locator('.rec-status')).toHaveText('Not applied');

    // Collapse it again, then verify Settings search finds Recommended scenario kits and auto-expands it.
    await section.locator(':scope > summary').click();
    await expect(section).not.toHaveAttribute('open', '');
    const search = page.getByRole('searchbox', { name: 'Search settings' });
    await search.fill('context7');
    const hit = page.locator('.settings-search-results').getByRole('link', { name: /Recommended scenario kits/ });
    await expect(hit).toBeVisible();
    await hit.click();
    await expect(section).toHaveAttribute('open', '');
    await expect(section).toBeInViewport();
  });

  test('keeps mobile tap targets accessible with zero horizontal overflow at 360px', async ({ page, relay }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(`${relay.base}/#/settings/apps`);
    const section = page.locator('#recommended-tools');
    await expect(section).toBeVisible();
    await expect(section).not.toHaveAttribute('open', '');
    await section.locator(':scope > summary').click();
    await expect(section).toHaveAttribute('open', '');

    // On a 360px phone, the 9 scenario kit tabs sit in a single horizontal scrollable strip (never stacked vertically),
    // with >= 44px touch height and zero document-level horizontal overflow.
    const tabs = section.getByRole('tab');
    await expect(tabs).toHaveCount(9);
    const tabBoxes = await tabs.evaluateAll((els) =>
      els.map((el) => {
        const r = el.getBoundingClientRect();
        return { top: Math.round(r.top), height: r.height };
      }),
    );
    expect(new Set(tabBoxes.map((b) => b.top)).size).toBe(1);
    for (const b of tabBoxes) expect(b.height).toBeGreaterThanOrEqual(44);

    const kitAction = section.locator('.kit-panel-actions button').first();
    const kitActionBox = await kitAction.boundingBox();
    expect(kitActionBox!.height).toBeGreaterThanOrEqual(44);

    const firstAction = section.locator('.rec-row-actions button').first();
    const actionBox = await firstAction.boundingBox();
    expect(actionBox!.height).toBeGreaterThanOrEqual(44);

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

test.describe('Auto Team dynamic tool recommendations and on-demand auto-attach', () => {
  test('lets the user tick/untick recommended tools on the plan card and only installs checked ones on confirm', async ({
    page,
    relay,
  }) => {
    const id = await startChat(page, 'Review this contract e2e:team=claude e2e:recommend=skill:contract-redline,mcp:context7 e2e:skills', {
      autoConfirm: false,
    });

    const card = await proposedTeam(page);
    await expect(card).toBeVisible({ timeout: DESIGN_MS });
    const recBlock = card.locator('.plan-recommendations');
    await expect(recBlock).toBeVisible();
    await expect(recBlock).toContainText('Recommended tools for this task');

    // Both zero-config items start checked; preview the proposed skill right from the plan card before confirming.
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

    // Claude actually received and read the newly applied bundled skill!
    await expect(reply).toContainText('I read the skill contract-redline: “# Contract Playbook Review & Redline”.');

    // Tool library holds contract-redline (on-demand), NOT unchecked context7.
    const lib = await relay.api<ToolLibraryView>('/api/tools');
    expect(lib.skills.some((s) => s.name === 'contract-redline' && s.onDemand && s.providers.length === 0)).toBe(true);
    expect(lib.mcpServers.some((m) => m.name === 'context7')).toBe(false);
  });

  test('attaches already-applied on-demand tools per task while leaving unrelated chats clean, and never silently installs on autoConfirm', async ({
    page,
    relay,
  }) => {
    // Pre-apply root-cause-debug in on-demand mode via API.
    await relay.api('/api/tools/recommendations/apply', {
      method: 'POST',
      body: { itemIds: ['skill:root-cause-debug'], mode: 'on-demand' },
    });

    // 1. An unrelated autoConfirm chat does NOT receive the on-demand skill, and does NOT silently install a proposed catalog tool!
    const id1 = await startChat(page, 'Quick note e2e:team=claude e2e:recommend=skill:incident-triage e2e:skills', {
      autoConfirm: true,
    });
    const reply1 = await finishedReply(page, 'Claude');
    await settled(relay, id1);
    await expect(reply1).toContainText('I was given no skills.');

    // Verify incident-triage was NOT silently installed by autoConfirm.
    const libBefore = await relay.api<ToolLibraryView>('/api/tools');
    expect(libBefore.skills.some((s) => s.name === 'incident-triage')).toBe(false);

    // User can unfold the auto-confirmed plan card and click Apply (on-demand) explicitly.
    await page.getByRole('button', { name: 'View team', exact: true }).click();
    const recBlock = page.locator('.plan-recommendations');
    await expect(recBlock).toContainText('incident-triage');
    await recBlock.getByRole('button', { name: 'Apply (on-demand)', exact: true }).click();
    await expect(recBlock).toContainText('Applied (on-demand)');

    const libAfter = await relay.api<ToolLibraryView>('/api/tools');
    expect(libAfter.skills.some((s) => s.name === 'incident-triage' && s.onDemand)).toBe(true);

    // 2. A chat where the lead agent attaches on-demand skill:root-cause-debug delivers it straight to Claude!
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
});

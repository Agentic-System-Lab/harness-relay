import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import type { Provider } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { acceptNextDialog, finishedReply, openTeamChat, proposedTeam, replies, send, settled, startChat } from '../support/app';
import type { RelayServer } from '../support/relay';
import { withClis } from '../support/clis';

// Codex and Grok besides Claude Code, the one CLI a test server has by default: tests here use them.
withClis('codex', 'grok');

/** A skill the CLI finds by itself: `<dir>/<name>/SKILL.md`, as the real CLIs keep theirs. */
function writeSkill(dir: string, name: string, description: string): string {
  const file = join(dir, name, 'SKILL.md');
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n\nA skill for the end-to-end tests.\n`);
  return file;
}

/** Opens a CLI's "loads by itself" box in Settings (its default account's) and asks the CLI. */
async function askCli(page: Page, provider: Provider) {
  await page.goto(page.url().replace(/#.*$/, `#/settings/${provider}`));
  const box = page.locator(`#settings-${provider} details.native-setup`);
  await box.locator('summary').click();
  await box.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(box.getByRole('button', { name: 'Ask again', exact: true })).toBeVisible();
  return box;
}

/** Asks the CLI again (what is left out changed since its answer). */
async function askAgain(box: ReturnType<Page['locator']>) {
  await expect(box).toContainText('What is left out changed after this answer');
  await box.getByRole('button', { name: 'Ask again', exact: true }).click();
  await expect(box).toContainText('Asked again the way Harness Relay starts this CLI');
}

/** The skills a member's CLI loaded by itself in the turn that got `text`. */
function turnSkills(relay: RelayServer, provider: Provider, text: string): string[] | undefined {
  return relay.fakeLog().find((e) => e.cli === provider && e.prompt?.includes(text))?.skills;
}

/**
 * Makes the working directory a repository of its own. Grok trusts a whole project, the repository's
 * root: without this, a temporary folder inside a repository (a home kept in git, a repository at
 * C:\) would make that repository's root the project.
 */
const ownRepository = (relay: RelayServer) => execFileSync('git', ['init', '-q'], { cwd: relay.workDir, stdio: 'ignore' });

/** Grok's folder-trust store in its home (the default account's). */
const trustStore = (relay: RelayServer) => join(relay.home, '.grok', 'trusted_folders.toml');
/** Whether the store trusts the working directory (`[folders."…work"]`, `trusted = true`). */
const trustsWorkDir = (relay: RelayServer) =>
  existsSync(trustStore(relay)) && /\[folders\."[^"\n]*work"\]\ntrusted = true\n/.test(readFileSync(trustStore(relay), 'utf8'));

test.describe('what each CLI loads by itself', () => {
  test('claude: its own skill is listed, and one left out is not loaded in its next run', async ({ page, relay }) => {
    writeSkill(join(relay.home, '.claude', 'skills'), 'e2e-review', 'Review a change the e2e way');
    // Before: Claude Code loads it.
    const chat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Before leaving it out');
    await finishedReply(page, 'Claude');
    expect(turnSkills(relay, 'claude', 'Before leaving it out')).toEqual(['e2e-review']);

    const box = await askCli(page, 'claude');
    await box.getByRole('tab', { name: 'Mods (1)' }).click();
    await expect(box.locator('.native-list li')).toHaveText('cc-plugin-agents-md@builtin');
    const mod = 'cc-plugin-agents-md@builtin';
    const modPick = box.getByRole('checkbox', { name: `Leave ${mod} out of Harness Relay's runs` });
    expect(relay.fakeLog().find((e) => e.prompt?.includes('Before leaving it out'))?.mods).toEqual([mod]);
    await modPick.check();
    await expect(box.getByRole('tab', { name: /^Mods/ })).toContainText('1 left out');
    await box.getByRole('tab', { name: /^Skills/ }).click();
    await expect(box.getByRole('tab', { name: /^Skills \(1\)/ })).toBeVisible();
    await expect(box.locator('.native-list')).toContainText('e2e-review');
    await expect(box.locator('.native-list')).toContainText('Review a change the e2e way');
    // Left out alone, by its name (Claude Code's skillOverrides).
    await box.getByRole('checkbox', { name: "Leave e2e-review out of Harness Relay's runs" }).check();
    await expect(box.getByRole('tab', { name: /^Skills/ })).toContainText('1 left out');
    await askAgain(box);
    await expect(box.locator('.native-list li', { hasText: 'e2e-review' })).toContainText('left out');

    await box.getByRole('tab', { name: /^Mods/ }).click();
    await expect(modPick).toBeChecked();
    await expect(box.locator('.native-list li', { hasText: mod })).toContainText('left out');
    await page.goto(`${relay.base}/#/c/${chat}`);
    await send(page, 'After leaving it out');
    // Its second reply, finished, so that the turn is in the log.
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await finishedReply(page, 'Claude');
    expect(turnSkills(relay, 'claude', 'After leaving it out')).toEqual([]);
    expect(relay.fakeLog().find((e) => e.prompt?.includes('After leaving it out'))?.mods).toEqual([]);

    const reopened = await askCli(page, 'claude');
    await reopened.getByRole('tab', { name: /^Mods/ }).click();
    await reopened.getByRole('checkbox', { name: `Leave ${mod} out of Harness Relay's runs` }).uncheck();
    await askAgain(reopened);
    await expect(reopened.locator('.native-list li')).toHaveText(mod);
    await page.goto(`${relay.base}/#/c/${chat}`);
    await send(page, 'With the mod restored');
    await expect(replies(page, 'Claude')).toHaveCount(3);
    await finishedReply(page, 'Claude');
    expect(relay.fakeLog().find((e) => e.prompt?.includes('With the mod restored'))?.mods).toEqual([mod]);
  });

  test('codex: its own skill is listed by its file, and one left out is not loaded in its next run', async ({ page, relay }) => {
    const file = writeSkill(join(relay.home, '.codex', 'skills'), 'e2e-notes', 'Take notes the e2e way');
    const box = await askCli(page, 'codex');
    const item = box.locator('.native-list li', { hasText: 'e2e-notes' });
    await expect(item).toContainText('Take notes the e2e way');
    await expect(item).toHaveAttribute('title', file);
    // Left out alone, by its path (Codex's skills.config); Codex is asked again with that override.
    await box.getByRole('checkbox', { name: "Leave e2e-notes out of Harness Relay's runs" }).check();
    await askAgain(box);
    await expect(item).toContainText('left out');

    const id = await openTeamChat(page, relay, [{ name: 'Codex', provider: 'codex' }]);
    await send(page, 'After leaving it out');
    // The run checks that Codex took it out (`skills/list` once the thread started), and answers.
    await expect(await finishedReply(page, 'Codex')).toContainText('You said: “After leaving it out”.');
    await settled(relay, id);
    expect(turnSkills(relay, 'codex', 'After leaving it out')).toEqual([]);
  });

  test("grok: the Grok card shows the folder's trust, trusting it loads the project's skills, and leaving them out reaches its next run", async ({
    page,
    relay,
  }) => {
    ownRepository(relay);
    // A skill Grok takes from Claude Code's folder in the project: only in a folder it trusts.
    writeSkill(join(relay.workDir, '.claude', 'skills'), 'e2e-grok', 'A project skill');
    const box = await askCli(page, 'grok');
    await expect(box.locator('.grok-trust')).toContainText(`Grok does not trust ${relay.workDir}`);
    await expect(box.getByRole('tab', { name: /^Skills \(0\)/ })).toBeVisible();

    acceptNextDialog(page);
    await box.getByRole('button', { name: 'Trust this folder' }).click();
    await expect(box).toContainText("✓ Grok trusts this folder: it loads the project's own instructions, skills and MCP servers.");
    expect(trustsWorkDir(relay)).toBe(true);
    await expect(box.locator('.native-list')).toContainText('e2e-grok');

    // Grok leaves out only all of a kind, and only what it takes from Claude Code and Cursor.
    await box.getByRole('tab', { name: /^Skills/ }).click();
    await box.getByRole('checkbox', { name: 'Leave all out' }).check();
    await askAgain(box);
    await expect(box.locator('.native-list li', { hasText: 'e2e-grok' })).toContainText('left out');

    const id = await openTeamChat(page, relay, [{ name: 'Grok', provider: 'grok' }]);
    await send(page, 'After leaving them out');
    await finishedReply(page, 'Grok');
    await settled(relay, id);
    const turn = relay.fakeLog().find((e) => e.cli === 'grok' && e.prompt?.includes('After leaving them out'));
    expect(turn).toMatchObject({ trusted: true, skills: [] });
  });
});

test.describe('subagents and workflows', () => {
  test("claude: its subagents on and workflows off by default; switched, kept after a reload and in its next run, another CLI's box saying what it has", async ({
    page,
    relay,
  }) => {
    const logged = (text: string) => relay.fakeLog().find((e) => e.cli === 'claude' && e.prompt?.includes(text));
    const chat = await openTeamChat(page, relay, [{ name: 'Claude', provider: 'claude' }]);
    await send(page, 'Before switching them');
    await finishedReply(page, 'Claude');
    expect(logged('Before switching them')).toMatchObject({ subagents: true, workflows: false, ultracode: false });

    await page.goto(page.url().replace(/#.*$/, '#/settings/claude'));
    const box = page.locator('#settings-claude details.cli-features');
    await expect(box.locator('summary')).toContainText('subagents on · workflows off');
    await box.locator('summary').click();
    const subagents = box.getByRole('checkbox', { name: /Let it use its own subagents/ });
    const workflows = box.getByRole('checkbox', { name: /Let it run workflows/ });
    const ultracode = box.getByRole('checkbox', { name: /Ultracode/ });
    await expect(subagents).toBeChecked();
    await expect(workflows).not.toBeChecked();
    // Ultracode needs workflows.
    await expect(ultracode).toBeDisabled();
    await subagents.uncheck();
    await expect(subagents).not.toBeChecked();
    await workflows.check();
    await expect(ultracode).toBeEnabled();
    await ultracode.check();
    await expect(box.locator('summary')).toContainText('subagents off · ultracode on');
    await page.reload();
    await page.locator('#settings-claude details.cli-features summary').click();
    await expect(subagents).not.toBeChecked();
    await expect(workflows).toBeChecked();
    await expect(ultracode).toBeChecked();
    // Switching workflows off takes ultracode with them.
    await workflows.uncheck();
    await expect(ultracode).not.toBeChecked();
    await workflows.check();
    await ultracode.check();
    await expect(ultracode).toBeChecked();

    // Codex: a switch that matters with full access only. Cursor: no switch, and the box says so.
    await page.goto(page.url().replace(/#.*$/, '#/settings/codex'));
    const codex = page.locator('#settings-codex details.cli-features');
    await codex.locator('summary').click();
    await expect(codex.getByRole('checkbox', { name: /Let it use its own subagents/ })).toBeChecked();
    await expect(codex).toContainText('Below full access, Harness Relay always turns its subagents off');
    await expect(codex.getByRole('checkbox', { name: /Let it run workflows/ })).toHaveCount(0);
    await page.goto(page.url().replace(/#.*$/, '#/settings/cursor'));
    const cursor = page.locator('#settings-cursor details.cli-features');
    await expect(cursor.locator('summary')).toContainText("subagents as the CLI's default");
    await cursor.locator('summary').click();
    await expect(cursor.getByRole('checkbox')).toHaveCount(0);
    await expect(cursor).toContainText('Cursor has no switch for its subagents over ACP');

    await page.goto(`${relay.base}/#/c/${chat}`);
    await send(page, 'After switching them');
    await expect(replies(page, 'Claude')).toHaveCount(2);
    await finishedReply(page, 'Claude');
    expect(logged('After switching them')).toMatchObject({ subagents: false, workflows: true, ultracode: true });
  });
});

test.describe("Grok's trust in a folder", () => {
  test('a team with a Grok member says when Grok does not trust the folder, and trusting it there records the trust', async ({
    page,
    relay,
  }) => {
    ownRepository(relay);
    await startChat(page, 'Look at this project e2e:team=grok');
    const card = await proposedTeam(page);
    await expect(card.locator('.grok-trust')).toContainText(`Grok does not trust ${relay.workDir}`);
    acceptNextDialog(page);
    await card.getByRole('button', { name: 'Trust this folder' }).click();
    // Trusted: the card has nothing more to say about it.
    await expect(card.locator('.grok-trust')).toHaveCount(0);
    expect(trustsWorkDir(relay)).toBe(true);

    await card.getByRole('button', { name: 'Confirm team' }).click();
    await finishedReply(page, 'Grok');
    expect(relay.fakeLog().find((e) => e.cli === 'grok' && e.prompt?.includes('Look at this project'))).toMatchObject({ trusted: true });
  });

  test('the team starts without trusting the folder when the user declines, and nothing is recorded', async ({ page, relay }) => {
    ownRepository(relay);
    await startChat(page, 'Look at this project e2e:team=grok');
    const card = await proposedTeam(page);
    await expect(card.locator('.grok-trust')).toContainText('Grok does not trust');
    // The confirmation dismissed: nothing is written, and the note stays.
    page.once('dialog', (d) => void d.dismiss());
    await card.getByRole('button', { name: 'Trust this folder' }).click();
    await expect(card.locator('.grok-trust')).toContainText('Grok does not trust');

    await card.getByRole('button', { name: 'Confirm team' }).click();
    await expect(await finishedReply(page, 'Grok')).toContainText('You said: “Look at this project”.');
    expect(existsSync(trustStore(relay))).toBe(false);
    expect(relay.fakeLog().find((e) => e.cli === 'grok' && e.prompt?.includes('Look at this project'))).toMatchObject({ trusted: false });
  });
});

test.describe('lead member agent config', () => {
  test("the lead member's own agent config leaves a skill out of its runs alone, never a team member's, and fits a 320px screen", async ({
    page,
    relay,
  }) => {
    writeSkill(join(relay.home, '.claude', 'skills'), 'e2e-lead-only', 'Left out of the lead member alone');

    // Settings → Members → Lead member → Agent config, folded like the card's other rows.
    await page.goto(`${relay.base}/#/settings/lead`);
    const leadCard = page.locator('#settings-lead');
    const row = leadCard.locator('#settings-lead-config');
    await row.locator(':scope > summary').click();

    // It inherits the account's choices until the lead member's own are turned on.
    await expect(row).toContainText('Currently inheriting Claude Code’s account settings');
    const own = row.getByRole('checkbox', { name: 'Customize agent config for the lead member only' });
    await own.check();

    // Asked as the lead member's runs would ask it; a skill left out, and asked again to see it marked.
    const box = row.locator('.lead-config-block.native-setup');
    await box.getByRole('button', { name: 'Ask', exact: true }).click();
    await expect(box.getByRole('button', { name: 'Ask again', exact: true })).toBeVisible();
    await box.getByRole('tab', { name: /^Skills/ }).click();
    await expect(box.locator('.native-list')).toContainText('e2e-lead-only');
    await box.getByRole('checkbox', { name: "Leave e2e-lead-only out of Harness Relay's runs" }).check();
    await askAgain(box);
    await expect(box.locator('.native-list li', { hasText: 'e2e-lead-only' })).toContainText('left out');

    // On a 320px screen nothing sticks out sideways.
    await page.setViewportSize({ width: 320, height: 640 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth))
      .toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 800 });

    // The card's one Save keeps it.
    const save = leadCard.getByRole('button', { name: 'Save', exact: true });
    await save.click();
    await expect(save).toBeDisabled();
    await page.reload();
    await page.locator('#settings-lead-config > summary').click();
    await expect(
      page.locator('#settings-lead-config').getByRole('checkbox', { name: 'Customize agent config for the lead member only' }),
    ).toBeChecked();
    await expect(page.locator('#settings-lead-config .native-setup .lead-config-head')).toContainText('1 left out');
    // Claude Code's own member card leaves nothing out.
    await expect(page.locator('#settings-claude details.native-setup > summary')).not.toContainText('left out');

    // In an auto-team chat, the lead member designs the team without the skill; the Claude Code member it picks loads it.
    await startChat(page, 'Lead isolation check e2e:team=claude');
    const card = await proposedTeam(page);
    await card.getByRole('button', { name: 'Confirm team' }).click();
    await finishedReply(page, 'Claude');
    const turns = relay.fakeLog().filter((e) => e.cli === 'claude' && e.prompt?.includes('Lead isolation check') && e.skills);
    const designs = (e: (typeof turns)[number]) => e.briefing?.includes("choose the team for the user's new question") ?? false;
    expect(turns.find(designs)?.skills).toEqual([]);
    expect(turns.find((e) => !designs(e))?.skills).toEqual(['e2e-lead-only']);

    // Unticked and saved, it inherits the account's choices again, also after a reload.
    await page.goto(`${relay.base}/#/settings/lead`);
    const again = page.locator('#settings-lead-config');
    await again.locator(':scope > summary').click();
    await again.getByRole('checkbox', { name: 'Customize agent config for the lead member only' }).uncheck();
    await expect(again).toContainText('Currently inheriting Claude Code’s account settings');
    await page.locator('#settings-lead').getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.locator('#settings-lead').getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
    await page.reload();
    await page.locator('#settings-lead-config > summary').click();
    await expect(
      page.locator('#settings-lead-config').getByRole('checkbox', { name: 'Customize agent config for the lead member only' }),
    ).not.toBeChecked();
    await expect(page.locator('#settings-lead-config')).toContainText('Currently inheriting Claude Code’s account settings');
  });
});

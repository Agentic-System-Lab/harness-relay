import type { Page } from '@playwright/test';
import type { MemoryView } from '../../src/shared/types';
import { expect, test } from '../fixtures';
import { finishedReply, openLeadPart, saveLead, send, settled } from '../support/app';
import { chatOf, chatWith, cli, eachHalf, teamOf } from '../support/clis';
import type { RelayServer } from '../support/relay';

/*
 * Long-term memory, the lead member's (Settings → Members → Lead member), on by default but off on the
 * end-to-end servers (RELAY_LONG_TERM_MEMORY=off, e2e/support/relay.ts), so the tests that use it turn it on
 * first (`on()`), and the one about its default starts a server as a new install has it: a note an agent saves
 * in its reply (a <remember> block, `e2e:remember`) comes out of its text into a card, is listed in the lead
 * member's Long-term memory,
 * and is given to the agents of a later chat (`e2e:recall` says which notes a turn was given). The card
 * and Settings set notes aside, restore and pin them, and Tidy up now has the lead agent tidy them (the
 * fake lead agent pins the first note not pinned yet: `tidyReply` in e2e/fake-cli/lib/plan.cjs).
 */

const NOTE = 'I deploy with the blue-green script';

/** Turns long-term memory on, as its switch in the lead member's card does. */
const on = (relay: RelayServer) => relay.api('/api/memory/settings', { method: 'PUT', body: { enabled: true } });

/** Settings → Members → Lead member → Long-term memory, a folded row, opened. */
const leadMemory = (page: Page) => openLeadPart(page, 'Long-term memory');

eachHalf((half) =>
  test(
    half.title("a note each CLI saves leaves its reply's text for a card, and a later chat's agents are given it"),
    async ({ page, relay }) => {
      const TEAM = teamOf(half.clis);
      await on(relay);
      const first = await chatOf(
        page,
        relay,
        TEAM.map((c) => ({ cli: c })),
      );
      await send(page, `${NOTE} e2e:remember`);
      for (const m of TEAM) {
        const reply = await finishedReply(page, m.name);
        await expect(reply).toContainText(`You said: “${NOTE}”.`);
        await expect(reply.locator('.markdown')).not.toContainText('<remember');
        const card = reply.getByRole('region', { name: 'Long-term memory' });
        await expect(card).toContainText(NOTE);
        // Global (everywhere) agent notes always wait for user approval, even with review off.
        await expect(card).toContainText('Waiting for you');
      }
      await settled(relay, first);
      // Each member saved the same note: it is kept once, pending until the user keeps it.
      let view = await relay.api<MemoryView>('/api/memory');
      expect(view.notes).toHaveLength(1);
      expect(view.notes[0]).toMatchObject({ text: NOTE, basis: 'user', state: 'pending', author: { kind: 'agent' } });

      // Keeping it from the card activates it for later chats.
      const firstCard = (await finishedReply(page, TEAM[0].name)).getByRole('region', { name: 'Long-term memory' });
      await firstCard.getByRole('button', { name: 'Keep' }).click();
      await expect(firstCard).toContainText('In use');
      view = await relay.api<MemoryView>('/api/memory');
      expect(view.notes[0]).toMatchObject({ text: NOTE, basis: 'user', state: 'active', author: { kind: 'agent' } });

      // A later chat's agents are given it with a question it bears on.
      const later = await chatOf(
        page,
        relay,
        TEAM.map((c) => ({ cli: c })),
      );
      await send(page, 'Which script do I deploy with? e2e:recall');
      for (const m of TEAM) await expect(await finishedReply(page, m.name)).toContainText(`My long-term memory: “${NOTE}”.`);
      await settled(relay, later);
    },
  ),
);

test.describe('long-term memory', () => {
  test('a note is set aside and restored from its card, pinned in Settings, and tidied by the lead agent', async ({ page, relay }) => {
    await on(relay);
    await relay.api('/api/memory/notes', { method: 'POST', body: { text: 'Answer in short sentences.' } });
    const claude = cli('claude');
    const id = await chatWith(page, relay, claude);
    await send(page, 'The release day is Friday e2e:remember');
    const card = (await finishedReply(page, claude.name)).getByRole('region', { name: 'Long-term memory' });
    await expect(card).toContainText('The release day is Friday');
    await expect(card).toContainText('Waiting for you');
    await card.getByRole('button', { name: 'Keep' }).click();
    await expect(card).toContainText('In use');
    await card.getByRole('button', { name: 'Set aside' }).click();
    await expect(card).toContainText('Set aside');
    await card.getByRole('button', { name: 'Restore' }).click();
    await expect(card).toContainText('In use');
    await settled(relay, id);

    await page.goto(`${relay.base}/#/settings/lead`);
    const memory = await leadMemory(page);
    const agents = memory.locator('.memory-row', { hasText: 'The release day is Friday' });
    await expect(agents).toContainText('You said it');
    await expect(agents).toContainText(`By @${claude.name} (${claude.label})`);
    const mine = memory.locator('.memory-row', { hasText: 'Answer in short sentences.' });
    await expect(mine).toContainText('By you');
    await mine.getByRole('button', { name: 'Pin', exact: true }).click();
    await expect(mine.getByRole('button', { name: 'Unpin' })).toBeVisible();

    // The fake lead agent proposes pinning the global note; RFC-001 M2 routes global non-user changes through
    // user review (`Accept proposal`) before taking effect.
    await memory.getByRole('button', { name: 'Tidy up now' }).click();
    await expect(memory.getByRole('status')).toContainText('The fake lead agent read 2 notes.');
    await agents.getByRole('button', { name: 'Accept proposal' }).click();
    await expect(agents.getByLabel('Pinned by the lead member')).toBeVisible();
    const view = await relay.api<MemoryView>('/api/memory');
    expect(view.notes.map((n) => n.pinned).sort()).toEqual(['lead', 'user']);
    expect(view.lastTidy).toMatchObject({ changes: 1 });

    // Pinned notes come with every conversation, whatever it is about.
    const later = await chatWith(page, relay, claude);
    await send(page, 'Hello there e2e:recall');
    const reply = await finishedReply(page, claude.name);
    await expect(reply).toContainText('“The release day is Friday”');
    await expect(reply).toContainText('“Answer in short sentences.”');
    await settled(relay, later);
  });

  test('is off where the environment says so: no note saved, no card, and the lead member card shows only its switch', async ({
    page,
    relay,
  }) => {
    const claude = cli('claude');
    const id = await chatWith(page, relay, claude);
    await send(page, 'Plain question e2e:recall');
    let reply = await finishedReply(page, claude.name);
    await expect(reply).toContainText('I have no long-term memory notes.');
    await expect(reply.getByRole('region', { name: 'Long-term memory' })).toHaveCount(0);
    await settled(relay, id);
    // A reply that writes a note while memory is off saves nothing, and shows no card.
    await send(page, 'The release day is Friday e2e:remember');
    reply = await finishedReply(page, claude.name);
    await expect(reply).toContainText('You said: “The release day is Friday”.');
    await expect(reply.getByRole('region', { name: 'Long-term memory' })).toHaveCount(0);
    await settled(relay, id);
    expect((await relay.api<MemoryView>('/api/memory')).notes).toEqual([]);

    // Not in the Tool library nor in Labs any more: in the lead member's card, its explanation and its switch, off.
    await page.goto(`${relay.base}/#/settings/tools`);
    await expect(page.locator('#settings-tools').getByRole('group', { name: 'Long-term memory', exact: true })).toHaveCount(0);
    await page.goto(`${relay.base}/#/settings/labs`);
    await expect(page.locator('#settings-labs').getByRole('heading', { name: "How members use Harness Relay's tools" })).toBeVisible();
    await expect(page.locator('#settings-labs').getByRole('group', { name: 'Long-term memory' })).toHaveCount(0);
    await page.goto(`${relay.base}/#/settings/lead`);
    const memory = await leadMemory(page);
    const enabled = memory.getByRole('checkbox', { name: 'Let members read and save long-term memory' });
    await expect(enabled).not.toBeChecked();
    await expect(memory.getByRole('button', { name: 'Add a note' })).toHaveCount(0);
    await expect(memory.getByRole('button', { name: 'Tidy up now' })).toHaveCount(0);
    // Turned on, the rest shows; it is saved only with the card's Save, then kept.
    await enabled.click();
    await expect(enabled).toBeChecked();
    await expect(memory.getByRole('button', { name: 'Add a note' })).toBeVisible();
    await expect(memory.getByRole('button', { name: 'Tidy up now' })).toBeDisabled();
    expect((await relay.api<MemoryView>('/api/memory')).settings.enabled).toBe(false);
    await saveLead(page);
    await expect(memory.getByRole('button', { name: 'Tidy up now' })).toBeVisible();
    expect((await relay.api<MemoryView>('/api/memory')).settings.enabled).toBe(true);
    await page.reload();
    await leadMemory(page);
    await expect(enabled).toBeChecked();
  });
});

test.describe('long-term memory in a new install', () => {
  // As it is without RELAY_LONG_TERM_MEMORY=off: on until the user turns it off.
  test.use({ serverEnv: { RELAY_LONG_TERM_MEMORY: 'on' } });

  test("is on with nothing turned on, its options as before; turned off in the lead member's card, it stays off", async ({
    page,
    relay,
  }) => {
    const claude = cli('claude');
    const id = await chatWith(page, relay, claude);
    await send(page, 'The release day is Friday e2e:remember');
    const card = (await finishedReply(page, claude.name)).getByRole('region', { name: 'Long-term memory' });
    await expect(card).toContainText('The release day is Friday');
    await expect(card).toContainText('Waiting for you');
    await settled(relay, id);

    // In the lead member's card, a folded row each, with a few words, as the tool library's.
    await page.goto(`${relay.base}/#/settings/lead`);
    const rows = page.locator('#settings-lead .library-category');
    await expect(rows).toHaveCount(6);
    // The lead member's own agent config first, followed by per-task lead routing.
    await expect(rows.nth(0).locator(':scope > summary')).toContainText(
      'MCP servers, skills, hooks, tools, instructions and memory for the lead member alone',
    );
    await expect(rows.nth(1).locator(':scope > summary')).toContainText(
      'Override member or model for memory tidy, review, approval checks, and other lead tasks',
    );
    await expect(rows.nth(2).locator(':scope > summary')).toContainText('Title each new chat from its first message');
    await expect(rows.nth(3).locator(':scope > summary')).toContainText('Keep what members learn for later chats');
    await expect(rows.nth(4).locator(':scope > summary')).toContainText('Find topics in your chats worth exploring');
    await expect(rows.nth(5).locator(':scope > summary')).toContainText('Fold replies to their conclusions and sum up each round');
    for (const row of await rows.all()) expect(await row.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false);
    await expect(page.locator('#settings-lead').getByRole('checkbox')).toHaveCount(0);
    const memory = await leadMemory(page);
    const enabled = memory.getByRole('checkbox', { name: 'Let members read and save long-term memory' });
    await expect(enabled).toBeChecked();
    await expect(memory.getByRole('checkbox', { name: 'Keep notes members save or correct only once I keep them' })).not.toBeChecked();
    await expect(memory.getByRole('checkbox', { name: 'Let the lead member tidy the memory now and then' })).toBeChecked();
    await expect(memory.locator('.memory-row', { hasText: 'The release day is Friday' })).toBeVisible();

    // Off, once saved: kept after a reload, its notes still listed (to look through or delete), and a reply saves none.
    await enabled.click();
    await expect(enabled).not.toBeChecked();
    await saveLead(page);
    expect((await relay.api<MemoryView>('/api/memory')).settings.enabled).toBe(false);
    await page.reload();
    await leadMemory(page);
    await expect(enabled).not.toBeChecked();
    await expect(memory.locator('.memory-row', { hasText: 'The release day is Friday' })).toBeVisible();
    await expect(memory.getByRole('checkbox', { name: 'Let the lead member tidy the memory now and then' })).toBeDisabled();
    const later = await chatWith(page, relay, claude);
    await send(page, 'Deploys go out at noon e2e:remember');
    const reply = await finishedReply(page, claude.name);
    await expect(reply).toContainText('You said: “Deploys go out at noon”.');
    await expect(reply.getByRole('region', { name: 'Long-term memory' })).toHaveCount(0);
    await settled(relay, later);
    expect((await relay.api<MemoryView>('/api/memory')).notes.map((n) => n.text)).toEqual(['The release day is Friday']);

    // On a 320px phone the card holds its parts: the states' tabs scroll sideways rather than push it wider.
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto(`${relay.base}/#/settings/lead`);
    await leadMemory(page);
    await expect(memory.locator('.memory-row')).toHaveCount(1);
    expect(await page.locator('#settings-lead').evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    expect(await memory.getByRole('tablist').evaluate((el) => getComputedStyle(el).overflowX)).toBe('auto');
  });
});

/**
 * What the tests do in the UI, as a person would: start a chat, ask, confirm the lead agent's team,
 * find a member's reply. Locators prefer roles and visible text (English, the tests' default
 * language); CSS classes only where the UI gives nothing else.
 */
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { AgentConfig, Conversation, ConversationSettings, Mode, Permission } from '../../src/shared/types';
import type { RelayServer } from './relay';

export interface NewChatOptions {
  permission?: Permission;
  /** Use the lead agent's teams without asking (here the default asks first, whatever the page starts with). */
  autoConfirm?: boolean;
  /** Have the lead agent review the team's replies (off on the New chat page, and here unless a test asks). */
  leadReview?: boolean;
}

/**
 * Counts the pages the tab loads from now on (a reload is one more), each new page adding one in the
 * tab's sessionStorage as it starts, so that no page goes uncounted however soon it reloads. Returns
 * how many so far (-1 while a page is between two, to be polled).
 */
export async function countPages(page: Page): Promise<() => Promise<number>> {
  await page.addInitScript(() => {
    try {
      sessionStorage.setItem('e2e:pages', String(Number(sessionStorage.getItem('e2e:pages') ?? 0) + 1));
    } catch {
      /* storage unavailable */
    }
  });
  return () => page.evaluate(() => Number(sessionStorage.getItem('e2e:pages') ?? 0)).catch(() => -1);
}

/** The home page (#/), where the app opens: the logo and its tagline. Shows once the browser is signed in. */
export const homePage = (page: Page) => page.getByRole('heading', { name: 'Hand the work to an AI team' });

/** Open the conversation's ⋯ menu, also when the test selected a different UI language. */
export async function openChatActions(page: Page): Promise<Locator> {
  const more = page.locator('.chat-head .more-button');
  if ((await more.getAttribute('aria-expanded')) !== 'true') await more.click();
  return page.locator('.chat-head-actions');
}

export async function chooseChatAction(page: Page, name: string): Promise<void> {
  const actions = await openChatActions(page);
  await actions.getByRole('button', { name, exact: true }).click();
}

/** Opens a category on the Tool library settings card, including after a reload. */
export async function openToolCategory(page: Page, name: string): Promise<Locator> {
  const category = page.locator('#settings-tools .library-category').and(page.getByRole('group', { name, exact: true }));
  await expect(category).toBeVisible();
  if (!(await category.evaluate((element) => (element as HTMLDetailsElement).open))) {
    await category.locator(':scope > summary').click();
  }
  return category;
}

/**
 * Opens one of the lead member's folded rows in Settings → Members (Name new chats, Long-term memory, Suggestions
 * to explore), folded again after each reload, and returns it.
 */
export async function openLeadPart(
  page: Page,
  name:
    'Name new chats' | 'Long-term memory' | 'Experience distillation' | '經驗沈澱（技能整理）' | 'Suggestions to explore' | 'Focus reading',
): Promise<Locator> {
  const part = page.locator('#settings-lead .library-category').and(page.getByRole('group', { name, exact: true }));
  await expect(part).toBeVisible();
  if (!(await part.evaluate((element) => (element as HTMLDetailsElement).open))) await part.locator(':scope > summary').click();
  return part;
}

/**
 * Verifies the lead member's card in Settings → Members has no manual Save button and waits for its
 * immediate auto-save to settle ("Saved").
 */
export async function saveLead(page: Page): Promise<void> {
  const card = page.locator('#settings-lead');
  await expect(card.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  await expect(card.locator('.saved-note')).toHaveText('Saved');
}

/** Shows one of Settings' seven categories (Members, Teams, Tools, Notifications, Appearance, Advanced, Plan & license), from its link on the page. */
export async function openSettingsCategory(
  page: Page,
  name: 'Members' | 'Teams' | 'Tools' | 'Notifications' | 'Appearance' | 'Advanced' | 'Plan & license',
): Promise<void> {
  const link = page.getByRole('navigation', { name: 'Settings categories' }).getByRole('link', { name, exact: true });
  await link.click();
  await expect(link).toHaveAttribute('aria-current', 'page');
}

/** Opens Settings → Teams and waits for the team templates card to show its presets. */
export async function openTeamTemplates(page: Page): Promise<Locator> {
  if (!/#\/settings(\/|$)/.test(page.url())) {
    await page.getByRole('link', { name: 'Settings', exact: true }).click();
  }
  await openSettingsCategory(page, 'Teams');
  const library = page.locator('#settings-templates');
  await expect(library.locator('.preset-row')).toBeVisible();
  return library;
}

/** The guided tour from Settings' top-right header button (the Settings page open). */
export async function replayTour(page: Page): Promise<void> {
  await page.locator('#settings-tour').click();
}

/** Opens the New chat page from the sidebar. */
export async function openNewChat(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'New chat' }).first().click();
  await expect(page.getByRole('heading', { name: 'New chat' })).toBeVisible();
}

/**
 * The menu a sidebar menu button opened (the ▾ beside New chat, a row's ⋯): drawn over the page, outside
 * the sidebar, one at a time. Its name is its button's, or Move to…'s once that list took its place.
 */
export const openMenu = (page: Page) => page.locator('.menu-pop[role="menu"]');

/** Opens the ▾ beside New chat (**More to create**) and returns its menu. */
export async function openCreateMenu(page: Page): Promise<Locator> {
  await page.getByRole('complementary').getByRole('button', { name: 'More to create', exact: true }).click();
  const menu = openMenu(page);
  await expect(menu).toBeVisible();
  return menu;
}

/** What the ▾ beside New chat offers. */
export type CreateItem = 'New automation' | 'New project' | 'New group';

/** Chooses one of the ▾'s items, each named by its label and the line under it on what it is for. */
export async function chooseToCreate(page: Page, item: CreateItem): Promise<void> {
  const menu = await openCreateMenu(page);
  await menu.getByRole('menuitem', { name: new RegExp(`^${escape(item)}`) }).click();
}

/** New project's page (#/new-project): its fields and, at its foot, Create project. */
export const newProjectPage = (page: Page): Locator => page.locator('.new-chat-page');

/** Opens the New automation page from the ▾ beside New chat. */
export async function openNewAutomation(page: Page): Promise<void> {
  await chooseToCreate(page, 'New automation');
  await expect(page.getByRole('heading', { name: 'New automation', exact: true })).toBeVisible();
}

/** Opens New chat or New automation from the sidebar, for a test that goes through both. */
export async function openFromSidebar(page: Page, name: 'New chat' | 'New automation'): Promise<void> {
  if (name === 'New chat') await openNewChat(page);
  else await openNewAutomation(page);
}

/**
 * On a fresh account the scenario tip loads above the input asynchronously, moving the fields and
 * footer. Wait for it before comparing positions across separate measurements.
 */
export async function openCreationForMeasurement(page: Page, name: 'New chat' | 'New automation'): Promise<void> {
  await openFromSidebar(page, name);
  await expect(page.getByRole('complementary', { name: 'Recommended scenario kits' })).toBeVisible();
}

/** Makes a group from the ▾ beside New chat (**New group**), as the user does, and returns its section. */
export async function newGroup(page: Page, name: string): Promise<Locator> {
  await chooseToCreate(page, 'New group');
  const field = page.getByRole('textbox', { name: 'Group name' });
  await field.fill(name);
  await field.press('Enter');
  const group = page.getByRole('region', { name, exact: true });
  await expect(group).toBeVisible();
  return group;
}

/** A conversation's row in the sidebar, or in one of its sections, by its whole title. */
export const sidebarRow = (page: Page, scope: Page | Locator, title: string) =>
  scope.locator('.conv-item').filter({ has: page.locator('.conv-title-text').getByText(title, { exact: true }) });

/**
 * Opens the ⋯ menu of a sidebar row and returns the menu: a conversation's (its `.conv-item`) or a group's or
 * project's (its section). With a mouse the ⋯ shows while the pointer is on the row, so the row is hovered
 * first; by touch it is always there, and tapped.
 */
export async function rowMenu(page: Page, row: Locator): Promise<Locator> {
  const head = row.locator(':scope > .group-head');
  const more = row.locator(':scope > .conv-more, :scope > .group-head > .group-more');
  if (await page.evaluate(() => matchMedia('(hover: none)').matches)) await more.tap();
  else {
    await ((await head.count()) ? head : row).hover();
    await more.click();
  }
  const menu = openMenu(page);
  await expect(menu).toBeVisible();
  return menu;
}

/**
 * Moves a conversation from its ⋯ menu: **Move to…** (in any language, the item that opens a list), then the
 * project, group or Chats (no group) named `to`. A move into or out of a project then asks first.
 */
export async function moveWithMenu(page: Page, row: Locator, to: string): Promise<void> {
  const menu = await rowMenu(page, row);
  await menu.locator('[role="menuitem"][aria-haspopup="menu"]').click();
  await menu.getByRole('menuitem', { name: to, exact: true }).click();
}

/**
 * Shows a project board's tasks as a list, each one's row with its actions (`.task-thread`): the board always opens
 * on their map. `name` is the list's label in the page's language.
 */
export async function showTaskList(page: Page, name: 'List' | '列表' = 'List'): Promise<void> {
  const list = page.locator('.task-views').getByRole('radio', { name, exact: true });
  await list.click();
  await expect(list).toBeChecked();
}

/** The first question's box on the New chat page. */
export const firstQuestion = (page: Page) => page.getByRole('textbox', { name: 'What would you like the team to do?' });

/**
 * Opens New chat's **More settings** (the folder, the file permission, confirming the team,
 * lead review, soft budget limit, and team checks), or New automation's settings, unless open already.
 */
export async function openMoreSettings(page: Page): Promise<void> {
  const details = page.locator('details.chat-options').first();
  if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await details.locator(':scope > summary').click();
}

/** A step flow's Next (New automation, the automation window, a template, team checks). */
export const flowNext = (scope: Page | Locator) => scope.getByRole('button', { name: 'Next', exact: true });

/** When an automation runs, as its second step offers it: three choices, and the other times under More settings. */
export type When = 'Every day' | 'On certain days' | 'When something happens' | 'Once' | 'Every few hours' | 'No set times';

/** Opens a flow step's More settings (or its Detailed settings), unless open already. */
export async function openFlowMore(scope: Page | Locator, name = 'More settings'): Promise<void> {
  const details = scope.locator(`details.flow-more:has(> summary > strong:text-is("${name}"))`).first();
  if (!(await details.evaluate((d) => (d as HTMLDetailsElement).open))) await details.locator(':scope > summary').click();
}

/** Picks when an automation runs, on the flow's second step (the rarer times under its More settings). */
export async function chooseWhen(scope: Page | Locator, when: When): Promise<void> {
  if (!['Every day', 'On certain days', 'When something happens'].includes(when)) await openFlowMore(scope);
  await scope.getByRole('radio', { name: when, exact: true }).click();
}

/** From a flow's summary (an automation, a template, team checks), goes back to the step a row is about. */
export async function changeStep(scope: Page | Locator, row: string): Promise<void> {
  await scope.getByRole('button', { name: `Change ${row}`, exact: true }).click();
}

export async function submitFirstQuestion(page: Page, question: string): Promise<void> {
  await firstQuestion(page).fill(question);
  await page.getByRole('button', { name: 'Send question' }).click();
  await page.waitForURL(/#\/c\//);
}

/** Starts a chat from the New chat page (the lead agent designs each question's team) and waits for it to open. */
export async function startChat(page: Page, question: string, o: NewChatOptions = {}): Promise<string> {
  await openNewChat(page);
  await openMoreSettings(page);
  if (o.permission) await page.getByRole('button', { name: permissionLabel(o.permission), exact: true }).click();
  await page.getByRole('radio', { name: o.autoConfirm ? 'Start answering right away' : 'Wait for my confirmation' }).check();
  await page.getByRole('checkbox', { name: LEAD_REVIEW }).setChecked(o.leadReview ?? false);
  await submitFirstQuestion(page, question);
  return chatId(page);
}

/** The id of the open chat. */
export function chatId(page: Page): string {
  const m = /#\/c\/([^/?]+)/.exec(page.url());
  if (!m) throw new Error(`No chat is open: ${page.url()}`);
  return decodeURIComponent(m[1]!);
}

export const permissionLabel = (p: Permission) => ({ 'read-only': 'Read-only', edit: 'Allow file changes', full: 'Full access' })[p];

/** The composer's text box. */
export const composer = (page: Page) => page.locator('.composer-row textarea');

/** Types a message and sends it with Enter. */
export async function send(page: Page, text: string): Promise<void> {
  const box = composer(page);
  await box.fill(text);
  await box.press('Enter');
  await expect(
    page
      .locator('.msg-user')
      .filter({ hasText: firstLine(text) })
      .last(),
  ).toBeVisible();
}

const firstLine = (text: string) =>
  text
    .split('\n')[0]!
    .replace(/\be2e:\S+/g, '')
    .trim()
    .slice(0, 40) || text.slice(0, 40);

/** The checkbox that has the lead agent review the team's replies (New chat, Team settings). */
export const LEAD_REVIEW = "Have the lead member review the team's replies";

/** The lead agent's review cards (lead review), oldest first. */
export const reviewCards = (page: Page) => page.locator('.review-card');

/** The lead agent's team card that waits for the user. */
export const awaitingPlan = (page: Page) => page.locator('.plan-card.awaiting');

/**
 * How long the lead agent's team design may take: its card is done after the lead's turn and a model
 * check of each member, every one a CLI started anew, all at once; on Windows, slow to start programs, a
 * team of four took 14 s on CI, and so did a team of one in two working directories (the server gives
 * those checks a minute).
 */
export const DESIGN_MS = 30_000;

/**
 * The lead agent's team card once it waits for the user, within a design's time (`DESIGN_MS`) by default:
 * never an expectation's 15 s, which a busy Windows runner can spend before the lead agent's turn even
 * starts (12.5 s once, on a release candidate's run). Wait for a proposed team through this.
 */
export async function proposedTeam(page: Page, timeoutMs = DESIGN_MS): Promise<Locator> {
  const card = awaitingPlan(page).last();
  await expect(card).toBeVisible({ timeout: timeoutMs });
  return card;
}

/** Confirms the team the lead agent proposed, once its card waits (within `timeoutMs`, a design's time by default). */
export async function confirmTeam(page: Page, timeoutMs = DESIGN_MS): Promise<void> {
  const card = await proposedTeam(page, timeoutMs);
  await card.getByRole('button', { name: 'Confirm team' }).click();
  await expect(awaitingPlan(page)).toHaveCount(0);
}

/**
 * Sends a question to the whole team (in an auto-team chat, a new team design). Once the turn is over,
 * the box goes to a member who answered the last question alone by default: **Ask the whole team** first.
 */
export async function sendToTeam(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0, { timeout: TURN_MS });
  const box = composer(page);
  await box.fill(text);
  const whole = page.locator('.composer-context').getByRole('button', { name: 'Ask the whole team' });
  if (await whole.isVisible()) await whole.click();
  await box.press('Enter');
  await expect(
    page
      .locator('.msg-user')
      .filter({ hasText: firstLine(text) })
      .last(),
  ).toBeVisible();
}

/** Asks the whole team in a new or open auto-team chat and confirms the team: the reply comes next. */
export async function askAndConfirm(page: Page, text: string): Promise<void> {
  await sendToTeam(page, text);
  await confirmTeam(page);
}

/** Opens a team design used at once that folded once its team answered (View team). */
export async function unfoldPlan(page: Page, card: Locator = page.locator('.plan-card.plan-folded').last()): Promise<void> {
  await card.getByRole('button', { name: 'View team' }).click();
}

/** A member's replies, by its name in the chat (`Claude`, not `@Claude`). */
export function replies(page: Page, name: string): Locator {
  return page.locator('.msg-agent').filter({ has: page.locator('.msg-head strong', { hasText: new RegExp(`^@${escape(name)}$`) }) });
}

/**
 * Open the app preview panel's source and controls, which fold away while a preview runs or starts
 * (its summary row: the folder and who made it).
 */
export async function previewControls(panel: Locator): Promise<void> {
  const summary = panel.locator('.app-preview-summary');
  await expect(summary).toBeVisible();
  if ((await summary.getAttribute('aria-expanded')) !== 'true') await summary.click();
  await expect(summary).toHaveAttribute('aria-expanded', 'true');
}

/**
 * How long a member's turn may take: one in Harness Relay's own sandbox starts the sandbox first (and
 * the first of a server checks that it works), and on a busy Windows runner a turn first waits seconds
 * for its snapshot's git processes. Also for what a turn shows while it runs (an outbox card, say).
 */
export const TURN_MS = 45_000;

/**
 * A member's latest reply, once it has finished streaming (within `timeoutMs`, a turn's time by default).
 * It shows only once its turn starts, after what comes first (the lead agent's team design, the turn's
 * snapshot), which takes seconds on a busy Windows runner: within the same time.
 */
export async function finishedReply(page: Page, name: string, timeoutMs = TURN_MS): Promise<Locator> {
  const reply = replies(page, name).last();
  await expect(reply).toBeVisible({ timeout: timeoutMs });
  await expect(reply.locator('.live-tag')).toHaveCount(0, { timeout: timeoutMs });
  return reply;
}

/** Waits until no member is replying and the lead agent is not designing a team. */
export async function settled(relay: RelayServer, id: string, timeoutMs = 30_000): Promise<Conversation> {
  let last: Conversation | undefined;
  await expect
    .poll(
      async () => {
        last = await relay.api<Conversation>(`/api/conversations/${id}`);
        const summary = (await relay.api<{ id: string; running?: boolean }[]>('/api/conversations')).find((c) => c.id === id);
        return !summary?.running && last.messages.every((m) => m.status !== 'streaming');
      },
      { timeout: timeoutMs },
    )
    .toBe(true);
  return last!;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface Member {
  name: string;
  provider: AgentConfig['provider'];
  role?: string;
  /** Its model (an open agent's: `<backend>/<model>`, `e2e/e2e-model` say), else its CLI's default. */
  model?: string;
  effort?: string;
  /** The account of its CLI it runs as (`ProviderAccountView.id`), else the default one. */
  account?: string;
}

/**
 * A chat with a team of its own (no lead agent), made through the API, opened in the page: for tests
 * about what happens in a chat rather than how one is started.
 */
export async function openTeamChat(
  page: Page,
  relay: RelayServer,
  members: Member[],
  settings: Partial<ConversationSettings> & { mode?: Mode } = {},
  title = 'Team chat',
): Promise<string> {
  const conv = await relay.api<Conversation>('/api/conversations', {
    body: {
      title,
      agents: members.map((m, i) => ({
        id: `m${i + 1}`,
        name: m.name,
        provider: m.provider,
        role: m.role ?? `You are ${m.name}.`,
        ...(m.model ? { model: m.model } : {}),
        ...(m.effort ? { effort: m.effort } : {}),
        ...(m.account ? { account: m.account } : {}),
      })),
      settings: { mode: 'roundtable', rounds: 1, maxHops: 8, permission: 'read-only', cwd: relay.workDir, ...settings },
    },
  });
  await page.goto(`${relay.base}/#/c/${conv.id}`);
  await expect(composer(page)).toBeVisible();
  return conv.id;
}

/**
 * Where the fold under a user's message (`.event-block`: what a webhook, a fixed command… gave it) has
 * its words, from the message's right edge, and how much room is left of them in the line that opens it
 * (its arrow's, when the arrow is beside them), with how far the page scrolls sideways.
 */
export function eventBlockLine(message: Locator): Promise<{ fromRight: number; beforeWords: number; overflow: number }> {
  return message.evaluate((el) => {
    const summary = el.querySelector('.event-block > summary')!;
    const range = document.createRange();
    range.selectNodeContents(summary);
    const words = range.getBoundingClientRect();
    return {
      fromRight: el.getBoundingClientRect().right - words.right,
      beforeWords: words.left - summary.getBoundingClientRect().left,
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
}

/**
 * A team editor card's height, and its height with the add card hidden. They are the same when the
 * add card takes its row's height rather than setting it: comparing the add card with the member
 * beside it proves nothing, as the cards of a grid row are always as tall as each other.
 */
export async function heightWithoutAddCard(page: Page, card: Locator): Promise<{ shown: number; hidden: number }> {
  // Once the tool library has loaded, the card's Tools say more than their label: before that it is
  // shorter, and an answer landing between the two measurements would change its height.
  await expect(card.locator('.agent-tools > :nth-child(2)')).toBeAttached();
  const shown = (await card.boundingBox())!.height;
  const style = await page.addStyleTag({ content: '.add-card { display: none !important; }' });
  const hidden = (await card.boundingBox())!.height;
  await style.evaluate((el) => (el as Element).remove());
  return { shown, hidden };
}

/** Accepts the next `confirm()` / `alert()` the page shows (Playwright dismisses them by default). */
export function acceptNextDialog(page: Page, answer?: string): void {
  page.once('dialog', (d) => void d.accept(answer));
}

/**
 * How far, in pixels, the message box's line of text (its placeholder or what is typed, one line) is from
 * the middle of the buttons on its row, at most (the design language's vertical centring: within 1px).
 * A button's middle is its text's, where it has some, else its box's (an icon).
 */
export async function composerRowOffset(page: Page, row = '.composer-row'): Promise<number> {
  return page.evaluate((rowSel) => {
    const box = document.querySelector<HTMLTextAreaElement>(`${rowSel} textarea`)!;
    const style = getComputedStyle(box);
    const rect = box.getBoundingClientRect();
    const textMid = rect.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop) + parseFloat(style.lineHeight) / 2;
    const mids = [...document.querySelectorAll<HTMLElement>(`${rowSel} button`)]
      .map((b) => ({ b, r: b.getBoundingClientRect() }))
      .filter(({ b, r }) => b.offsetParent && r.width > 0 && r.top < rect.bottom && r.bottom > rect.top)
      .map(({ b, r }) => {
        if (!b.innerText.trim()) return r.top + r.height / 2;
        const range = document.createRange();
        range.selectNodeContents(b);
        const t = range.getBoundingClientRect();
        return t.top + t.height / 2;
      });
    return mids.length ? Math.max(...mids.map((m) => Math.abs(m - textMid))) : Infinity;
  }, row);
}

/**
 * The room over and under the words of a box (a line of text and its padding), as the eye sees them: read
 * from a screenshot of the box's pixels, decoded by the page itself, as `linesOverBoxRoom()` reads them.
 */
export async function wordsRoom(box: Locator): Promise<{ above: number; below: number }> {
  const clip = (await box.boundingBox())!;
  const shot = await box.page().screenshot({ clip });
  const ink = await box.page().evaluate(
    async ({ data, width }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const px = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const scale = image.width / width;
      const rows: number[] = [];
      for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          if (Math.abs(px[i]! - px[0]!) + Math.abs(px[i + 1]! - px[1]!) + Math.abs(px[i + 2]! - px[2]!) > 150) {
            rows.push(y / scale);
            break;
          }
        }
      return { rows, pixel: 1 / scale };
    },
    { data: shot.toString('base64'), width: clip.width },
  );
  return { above: Math.min(...ink.rows), below: clip.height - (Math.max(...ink.rows) + ink.pixel) };
}

/**
 * How far the room over a line's words may be from the room under them (`linesOverBoxRoom()`'s `inLine`),
 * in pixels: 2, the words within 1px of the line's middle. WebKit draws glyphs and underlines about 1.5px
 * lower than Chromium (4), and Windows' Segoe UI sits about 1px lower in its line than macOS's and Linux's
 * fonts (3), for the same styles.
 */
export function inLineTolerance(): number {
  if (test.info().project.name === 'webkit') return 4;
  return process.platform === 'win32' ? 3 : 2;
}

/**
 * Where the words of the last line over the message box (who works now, still working, who answers next, a
 * decision waiting) sit between its top edge and the box, as the eye sees them: read from a screenshot's
 * pixels, decoded by the page itself (a canvas), so no image library is needed. `gap` is the room between
 * the line's bottom edge and the box; `inLine` the room over and under its words.
 */
export async function linesOverBoxRoom(page: Page): Promise<{ gap: number; inLine: { above: number; below: number } }> {
  // Messages enough to fill the list, scrolled to their end: else the room above is the screen's.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const list = document.querySelector('.messages')!;
        return list.scrollHeight > list.clientHeight && list.scrollHeight - list.scrollTop - list.clientHeight < 1;
      }),
    )
    .toBe(true);
  const { lines, box } = await page.evaluate(() => ({
    lines: [...document.querySelectorAll('.composer-dock > :is(.team-status, .still-working), .composer-context')]
      .filter((line) => (line as HTMLElement).offsetParent)
      .map((line) => line.getBoundingClientRect())
      .map((r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom })),
    box: document.querySelector('.composer')!.getBoundingClientRect().top,
  }));
  const last = lines[lines.length - 1]!;
  const left = Math.floor(last.left);
  const width = Math.ceil(last.right) - left;
  const top = Math.floor(last.top);
  const end = Math.ceil(last.bottom);
  const shot = await page.screenshot({ clip: { x: left, y: top, width, height: end - top } });
  // The rows with ink (text or an icon: far enough from the background's colour), in CSS pixels.
  const ink = await page.evaluate(
    async ({ data, top, width }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${data}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      const px = context.getImageData(0, 0, canvas.width, canvas.height).data;
      const scale = image.width / width;
      const rows: number[] = [];
      for (let y = 0; y < canvas.height; y++)
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          if (Math.abs(px[i]! - px[0]!) + Math.abs(px[i + 1]! - px[1]!) + Math.abs(px[i + 2]! - px[2]!) > 150) {
            rows.push(top + y / scale);
            break;
          }
        }
      return { rows, pixel: 1 / scale };
    },
    { data: shot.toString('base64'), top, width },
  );
  // Not the box's own edge and shadow, which reach a few pixels over its top.
  const rows = ink.rows.filter((y) => y < box - 5);
  const words = rows.filter((y) => y >= last.top && y < last.bottom);
  return {
    gap: box - last.bottom,
    inLine: { above: Math.min(...words) - last.top, below: last.bottom - (Math.max(...words) + ink.pixel) },
  };
}

/**
 * A finger's swipe from (x, y) by dx as the browser's own touches (Chromium's DevTools protocol, which
 * hit-tests them and scrolls with them, as with a real finger), in `steps` moves `ms` apart on the
 * events' clock, so that their speed does not depend on how fast this computer sends them.
 */
export async function browserSwipe(page: Page, x: number, y: number, dx: number, { steps = 6, ms = 8 } = {}): Promise<void> {
  const cdp = await page.context().newCDPSession(page);
  const start = Date.now() / 1000;
  const at = (i: number) => ({ timestamp: start + (i * ms) / 1000 });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }], ...at(0) });
  for (let i = 1; i <= steps; i++)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / steps, y }], ...at(i) });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [], ...at(steps + 1) });
  await cdp.detach();
}

/** A point in a locator's box (its middle by default), for the browser's own touches. */
export async function middle(on: Locator, fx = 0.5, fy = 0.5): Promise<[number, number]> {
  const box = (await on.boundingBox())!;
  return [box.x + box.width * fx, box.y + box.height * fy];
}

/**
 * Verifies that a clickable text link renders an always-visible underline (`text-underline-offset: 3px`)
 * on its text span and a right-side decorative icon (`aria-hidden="true"`, non-zero SVG) inside the link
 * bounds without underlining the icon itself.
 */
export async function expectLinkAffordance(
  link: Locator,
  textSelector: string,
  iconSelector = '.task-link-icon, .inline-link-icon',
): Promise<void> {
  const res = await link.evaluate(
    (el, { textSel, iconSel }) => {
      const text = el.querySelector<HTMLElement>(textSel);
      const icon = el.querySelector<HTMLElement>(iconSel);
      const svg = icon?.querySelector('svg');
      if (!text || !icon || !svg) return { ok: false as const, missing: { text: !text, icon: !icon, svg: !svg } };
      const linkRect = el.getBoundingClientRect();
      const textRect = text.getBoundingClientRect();
      const iconRect = icon.getBoundingClientRect();
      const svgRect = svg.getBoundingClientRect();
      const textStyle = getComputedStyle(text);
      const iconStyle = getComputedStyle(icon);
      const lineHeight = parseFloat(textStyle.lineHeight);
      const firstLineMid = Number.isFinite(lineHeight) ? textRect.top + lineHeight / 2 : textRect.top + textRect.height / 2;
      const iconMid = iconRect.top + iconRect.height / 2;
      const alignToBox = Math.abs(iconMid - (textRect.top + textRect.height / 2));
      const alignToFirstLine = Math.abs(iconMid - firstLineMid);
      return {
        ok: true as const,
        underline: textStyle.textDecorationLine.includes('underline'),
        underlineOffset: textStyle.textUnderlineOffset,
        iconUnderlined: iconStyle.textDecorationLine.includes('underline'),
        iconHidden: icon.getAttribute('aria-hidden') === 'true',
        svgWidth: svgRect.width,
        svgHeight: svgRect.height,
        rightOfText: iconRect.left >= textRect.right - 1,
        insideLink: iconRect.right <= linkRect.right + 1 && iconRect.left >= linkRect.left - 1,
        alignDelta: Math.min(alignToBox, alignToFirstLine),
      };
    },
    { textSel: textSelector, iconSel: iconSelector },
  );
  expect(res.ok, JSON.stringify(res)).toBe(true);
  if (!res.ok) return;
  expect(res.underline, 'text should be underlined without hovering').toBe(true);
  expect(res.underlineOffset).toBe('3px');
  expect(res.iconUnderlined, 'icon itself should not be underlined').toBe(false);
  expect(res.iconHidden, 'decorative icon should be aria-hidden').toBe(true);
  expect(res.svgWidth).toBeGreaterThan(0);
  expect(res.svgHeight).toBeGreaterThan(0);
  expect(res.rightOfText, 'icon should sit to the right of text').toBe(true);
  expect(res.insideLink, 'icon should stay within link bounds').toBe(true);
  expect(res.alignDelta, 'icon and text should share the vertical midline').toBeLessThanOrEqual(1);
}

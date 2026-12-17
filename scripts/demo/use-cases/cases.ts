/**
 * The twelve use cases the website shows (`site/use-cases/`), covering all eleven curated scenario tool
 * kits (plus the self-hosted model contract review), each recorded by `npm run use-cases` with the real
 * CLIs: what each one sets up, types and clicks, in both languages, and the chapters of its rail. Every
 * recording starts on a fresh server and in a fresh working directory (`workspaces.ts`).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium, type Locator } from 'playwright-core';
import type {
  ChatMessage,
  Conversation,
  ConversationSummary,
  Permission,
  Provider,
  ScenarioKitId,
  TaskBoard,
  TeamPlan,
} from '../../../src/shared/types';
import { PROVIDER_LABEL } from '../../../src/shared/types';
import { FLOW_STEPS } from '../../../src/web/flows';
import type { ChapterSpec } from '../chapters';
import type { DemoLang } from '../common';
import { UI, api, firstRound, sleep, type ApprovalPolicy, type Session } from '../recorder';
import {
  COMPETITORS,
  ME,
  SCREEN,
  bakeryBooks,
  bakeryNotes,
  candidatePackets,
  competitorPage,
  earningsAttachments,
  earningsNotes,
  funnelAnalytics,
  hiringRole,
  invoices,
  launchBrief,
  prototypeBrief,
  releaseProject,
  researchBrief,
  sensorBoard,
  signupScreens,
  starlightGame,
  studioLaterMail,
  studioMailbox,
  vendorContract,
  writeAll,
  type Competitor,
} from './workspaces';

export { UI };

/** What a use case's recording is given: its working directory, and what its setup started. */
export interface Prepared {
  cwd: string;
  /** Files to attach to the question. */
  attach?: string[];
  /** Run once the recording is over (the stand-in servers stopped). */
  close?: () => Promise<void>;
  /** What the stand-in servers saw, for the review notes. */
  notes?: () => string[];
  /** What happens between two runs of an automation (new mail comes in). */
  later?: () => void;
}

export interface UseCase {
  slug: string;
  /** The curated scenario tool kit this recording showcases (`SCENARIO_KITS` in src/shared/recommendedTools.ts). */
  kit: ScenarioKitId;
  /** The CLIs its question names or its team needs. */
  providers: readonly Provider[];
  approvals: ApprovalPolicy;
  /** Start with Auto-confirm enabled so recommended tools pause on their standalone decision card. */
  autoConfirm?: boolean;
  /** Seconds the cut video aims for. */
  length: number;
  /** The poster's frame: this mark's time in the video plus `offset` seconds (`fallback`'s when the mark never came). */
  poster: { at: string; offset: number; fallback: string };
  /** Makes the working directory (and anything else the run needs) under `root`. */
  prepare(lang: DemoLang, root: string): Promise<Prepared>;
  /** Run against the server before the browser opens: accounts and tools the recording does not show being set up. */
  setup?(base: string, prepared: Prepared, lang: DemoLang): Promise<void>;
  /** Where the recording starts, and what to wait for there. */
  start: { hash: string; ready: string };
  /** What is typed, per language: `question` (or an automation's `message`) is what the page quotes. */
  text: Record<DemoLang, Record<string, string>>;
  drive(s: Session, p: Prepared): Promise<string>;
  /** The chapter rail, per language. */
  rail: Record<DemoLang, ChapterSpec[]>;
  /**
   * Why it records on its own, after the others and one language at a time, when it must: a run of its
   * that shares something of the user's with any other recording's.
   */
  alone?: string;
}

const M = (s: Session) => UI[s.lang];
const NEW_CHAT = { hash: '#/new', ready: '.new-chat-page .first-question' };
const SETTINGS_TOOLS = { hash: '#/settings/apps', ready: '#recommended-tools' };
const re = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A working directory made anew: the last recording's left nothing behind. */
function fresh(dir: string): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}
const idFromUrl = (url: string) => decodeURIComponent(/#\/c\/([^/?]+)/.exec(url)?.[1] ?? '');

/** Files to attach, written to an uploads folder of the use case's own beside its working directory: their paths. */
function uploads(cwd: string, files: Record<string, string | Buffer>): string[] {
  const dir = fresh(`${cwd}-uploads`);
  return Object.entries(files).map(([name, data]) => {
    const file = join(dir, name);
    writeFileSync(file, data);
    return file;
  });
}

/** Opens a folded part (More settings, Custom endpoints), unless open already. */
async function unfold(s: Session, more: Locator): Promise<void> {
  if (await more.evaluate((d) => (d as HTMLDetailsElement).open)) return;
  const summary = more.locator(':scope > summary');
  const title = summary.locator('strong').first();
  await s.moveClick((await title.count()) ? title : summary, { after: 500 });
  if (!(await more.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await summary.click();
    await sleep(400);
  }
}

/**
 * Picks a scenario tool kit in Settings → Tools (`#recommended-tools`), optionally previews a bundled
 * skill (and its Sandboxed script tab, or saves it as a SHA-256 pinned Fixed command), then clicks
 * Apply kit (on-demand) and returns to the chosen destination.
 */
async function applyScenarioKit(
  s: Session,
  kitId: ScenarioKitId,
  o: {
    /** Preview this skill slug before applying the kit. */
    previewSkill?: string;
    /** Switch the skill preview dialog to its Sandboxed script tab. */
    showScriptTab?: boolean;
    /** Save the sandboxed script as a pinned Fixed command in this folder. */
    saveFixedCommandIn?: string;
    /** Where to go after applying: a return-to-draft link, New chat, or stay (for custom navigation). */
    after?: 'new-chat' | 'return-project' | 'stay';
  } = {},
): Promise<void> {
  const { page, moveClick, mark } = s;
  const T = M(s);
  const r = T.tools.recommendations;
  const section = page.locator('#recommended-tools');
  await section.waitFor({ timeout: 30_000 });
  // Wait for RecommendedTools' async catalog fetch to render the <select> and run its auto-expand effect
  // before deciding whether the <details> still needs to be opened (avoids clicking right as it auto-expands).
  const select = section.locator('select.kit-select');
  await select.waitFor({ state: 'attached', timeout: 30_000 });
  await sleep(400);
  if (!(await section.evaluate((d) => (d as HTMLDetailsElement).open))) {
    await unfold(s, section);
  }
  await select.waitFor({ state: 'visible', timeout: 30_000 });
  await sleep(900);
  if ((await select.inputValue()) !== kitId) {
    await moveClick(select, { after: 300 });
    await select.selectOption(kitId);
    await sleep(1100);
  }
  mark('kit-picked', { kit: kitId });
  await s.dryShot('kit-picked');
  await sleep(900);

  if (o.previewSkill) {
    const row = section.locator('.rec-row', { hasText: o.previewSkill }).first();
    await row.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(500);
    await moveClick(row.getByRole('button', { name: r.actions.preview, exact: true }), { after: 900 });
    const dialog = page.getByRole('dialog');
    await dialog.waitFor({ timeout: 15_000 });
    await sleep(1400);
    if (o.showScriptTab || o.saveFixedCommandIn) {
      await moveClick(dialog.getByRole('button', { name: T.tools.skillPreview.scriptTab, exact: true }), { after: 900 });
      await sleep(1200);
      if (o.saveFixedCommandIn) {
        const folderInput = dialog.locator('#skill-script-folder-input');
        await folderInput.waitFor({ timeout: 10_000 });
        await moveClick(folderInput, { after: 200 });
        await folderInput.fill(o.saveFixedCommandIn);
        await sleep(500);
        const saveBtn = dialog.getByRole('button', { name: T.tools.skillPreview.saveFixedCommand, exact: true });
        await moveClick(saveBtn, { after: 1200 });
        await dialog
          .locator('.saved-note')
          .waitFor({ timeout: 15_000 })
          .catch(() => {});
        mark('fixed-command', { skill: o.previewSkill });
        await s.dryShot('fixed-command');
        await sleep(2200);
      } else {
        await s.dryShot('script-preview');
        await sleep(1400);
      }
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => {});
    await sleep(700);
  }

  const applyBtn = section.getByRole('button', { name: r.applyKitOnDemand, exact: true });
  await applyBtn.scrollIntoViewIfNeeded().catch(() => {});
  await moveClick(applyBtn, { after: 1200 });
  await section
    .locator('.recommended-notice')
    .waitFor({ timeout: 15_000 })
    .catch(() => {});
  mark('kit-applied', { kit: kitId });
  await s.dryShot('kit-applied');
  await sleep(1800);

  if (o.after === 'new-chat') {
    await moveClick(page.getByRole('button', { name: T.sidebar.newChat, exact: true }), { after: 900 });
    await page.waitForSelector('.new-chat-page .first-question');
  } else if (o.after === 'return-project') {
    await moveClick(page.getByRole('link', { name: T.taskGroup.returnToDraft, exact: true }).first(), { after: 900 });
    await page.waitForSelector('.new-project-fields');
  }
}

/** Sends the first question and any files from the New chat page. Returns the chat id. */
async function startChat(
  s: Session,
  question: string,
  o: { permission?: Permission; leadReview: boolean; files?: string[] },
): Promise<string> {
  const { page, moveClick, mark } = s;
  const T = M(s);
  await s.moveTo(700, 420, 300);
  await sleep(1200);
  if (o.permission || o.leadReview) {
    const more = page.locator('.new-chat-page details.chat-options');
    await unfold(s, more);
    if (o.permission) {
      await moveClick(more.getByRole('button', { name: T.permissions[o.permission].label, exact: true }), { after: 900 });
      mark('permission', { permission: o.permission });
    }
    if (o.leadReview) {
      await moveClick(more.getByRole('checkbox', { name: T.team.leadReview, exact: true }), { after: 900 });
      mark('lead-review');
    }
    await s.dryShot('more-settings');
    await moveClick(more.locator(':scope > summary'), { after: 700 });
  }
  if (o.files?.length) await attach(s, o.files);
  mark('chat-open');
  await moveClick('#first-question');
  await s.typeSlow(question);
  await s.dryStop();
  await moveClick('.start-bar .primary', { after: 900 });
  mark('asked', { question });
  await page.waitForURL(/#\/c\//);
  const id = idFromUrl(page.url());
  s.log('conversation', id);
  await sleep(1000);
  return id;
}

/** Attaches files with the message box's 📎 button and its Files… item, as a person would pick them. */
async function attach(s: Session, files: string[]): Promise<void> {
  await s.moveClick(s.page.getByRole('button', { name: M(s).composer.attachFilesOrFolder }), { after: 400 });
  const chooser = s.page.waitForEvent('filechooser');
  await s.moveClick(s.page.getByRole('menuitem', { name: M(s).composer.attachFiles }), { after: 200 });
  await (await chooser).setFiles(files);
  await s.page
    .locator('.attach-tray li')
    .nth(files.length - 1)
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await sleep(1200);
  s.mark('attached', { files: files.length });
}

/** Replies a team gives before the run is over: everyone in relay mode, as each takes the file from the last. */
const allOf = (plan: TeamPlan | undefined) => plan?.agents?.length ?? 1;

/** Confirms the lead agent's team (and any recommended tools) and waits for its answers. */
async function confirmAndWait(
  s: Session,
  id: string,
  o: {
    replies?: (plan: TeamPlan | undefined) => number;
    answer?: string;
    previewSkill?: boolean;
    adjust?: (plan: TeamPlan) => Promise<boolean>;
  } = {},
): Promise<TeamPlan | undefined> {
  const plan = await s.designAndConfirm(id, 'q1', { previewSkill: o.previewSkill, adjust: o.adjust });
  await s.waitAnswered(id, 'q1', (o.replies ?? firstRound)(plan), { answer: o.answer });
  await sleep(800);
  return plan;
}

/** Reads back over the replies: up, then down to the end. */
async function readBack(s: Session, up = 1400): Promise<void> {
  await s.scrollMessages(-up, 2600);
  await sleep(1600);
  await s.scrollMessages(up / 2, 2000);
  await sleep(1400);
  await s.scrollMessages(4000, 1500);
  await sleep(900);
}

/** Use the same ⋯ menu the viewer sees in the recording. */
async function chatAction(s: Session, name: string): Promise<void> {
  const head = s.page.locator('.chat-head');
  await s.moveClick(head.getByRole('button', { name: M(s).chat.more, exact: true }));
  await s.moveClick(head.getByRole('button', { name, exact: true }), { after: 900 });
}

/** Opens a file in the Files panel by the folders on its path, and holds on its preview. */
async function openFile(s: Session, path: string[], hold = 3500): Promise<void> {
  const { page, moveClick } = s;
  await chatAction(s, M(s).chat.files);
  await page.waitForSelector('.file-browser');
  for (const name of path) {
    await moveClick(page.locator('.file-list .file-name', { hasText: new RegExp(`^${re(name)}$`) }), { after: 800 });
  }
  await sleep(hold);
}

/** Scrolls the Files panel's rendered Markdown down slowly, as a person reads it. */
async function readMarkdown(s: Session, steps = 60): Promise<void> {
  await s.page.evaluate(async (n) => {
    const box = document.querySelector('.file-browser .preview-markdown');
    for (let i = 0; i < n && box; i++) {
      box.scrollTop += 5;
      await new Promise((r) => setTimeout(r, 16));
    }
  }, steps);
}

/** The replies that changed files, each with how many lines it changed. */
function changeCards(c: Conversation): { m: ChatMessage; lines: number }[] {
  return c.messages.flatMap((m) =>
    m.changes?.length
      ? [{ m, lines: m.changes.reduce((n, ch) => n + ch.files.reduce((k, f) => k + (f.added ?? 0) + (f.deleted ?? 0), 0), 0) }]
      : [],
  );
}

/** The first file an agent saved with this extension (its path in its repository, as the changed-files card lists it). */
function changedFile(c: Conversation, ext: RegExp): string | undefined {
  for (const m of c.messages) {
    for (const ch of m.changes ?? []) {
      const f = ch.files.find((x) => ext.test(x.path) && x.status !== 'D');
      if (f) return f.path;
    }
  }
  return undefined;
}

/** The first reply that changed this file. */
const changedBy = (c: Conversation, file: RegExp) =>
  c.messages.find((m) => m.changes?.some((ch) => ch.files.some((f) => file.test(f.path))));

/** The lead agent's review of the answers, at the end of the chat: scrolled to and read. */
async function showReview(s: Session): Promise<Locator | undefined> {
  const review = s.page.locator('.review-card').last();
  if (!(await review.count())) return undefined;
  await s.scrollToElement(review, 1600, 80);
  s.mark('review');
  await sleep(4500);
  await s.scrollMessages(500, 1600);
  await sleep(2500);
  return review;
}

/**
 * On the New automation page, its three steps: what the team is sent (a goal under the step's More
 * settings), when it runs (every day at 09:00 to begin with; the rarer times under More settings), and the
 * summary, with the chat's settings and how it runs under its More settings; then Create. Returns its chat.
 */
async function newAutomation(
  s: Session,
  o: {
    message: string;
    goal?: string;
    weekdaysAt?: string;
    permission?: Permission;
  },
): Promise<string> {
  const { page, moveClick, mark, typeSlow } = s;
  const T = M(s);
  const f = T.schedule.flow;
  await moveClick('.sidebar .new-more', { after: 300 });
  await moveClick(page.getByRole('menuitem', { name: T.sidebar.newSchedule }), { after: 900 });
  const form = page.locator('.new-chat-page .schedule-form');
  await form.waitFor();
  await sleep(1200);
  const next = async (step: number) => {
    await moveClick(page.locator('.start-bar .primary'), { after: 900 });
    await form.locator('.flow-counter', { hasText: T.flow.counter(step, FLOW_STEPS) }).waitFor();
    await sleep(600);
  };
  const choice = (label: string) =>
    form.locator('label.flow-choice').filter({ has: page.locator('strong', { hasText: new RegExp(`^${re(label)}$`) }) });

  await moveClick(form.locator('textarea').first(), { after: 250 });
  await typeSlow(o.message, 22);
  await sleep(700);
  if (o.goal) {
    await unfold(s, form.locator('details.flow-more').first());
    await moveClick(form.getByRole('textbox', { name: T.schedule.goal, exact: true }), { after: 250 });
    await typeSlow(o.goal, 26);
    await sleep(900);
    mark('goal');
  }
  await s.dryShot('what');
  await next(2);

  if (o.weekdaysAt) {
    await moveClick(choice(f.choices.weekly.label), { after: 600 });
    const weekdays = new Set([1, 2, 3, 4, 5].map((d) => T.schedule.weekdayNames[d]));
    const days = form.locator('.day-picker button');
    for (let i = 0; i < (await days.count()); i++) {
      const day = days.nth(i);
      const want = weekdays.has((await day.getAttribute('aria-label')) ?? '');
      const on = (await day.getAttribute('aria-pressed')) === 'true';
      if (want !== on) await moveClick(day, { after: 250, ms: 300 });
    }
    const time = form.locator('.schedule-when input[type="time"]');
    await moveClick(time, { after: 200 });
    await time.fill(o.weekdaysAt);
    await sleep(1200);
    mark('when', { repeat: 'weekly' });
  }
  await s.dryShot('when');
  await next(3);

  await sleep(1200);
  const more = form.locator('details.chat-options');
  if (o.permission) {
    await unfold(s, more);
    await moveClick(more.getByRole('button', { name: T.permissions[o.permission].label, exact: true }), { after: 900 });
    mark('permission', { permission: o.permission });
  }
  await s.dryStop();
  await moveClick(page.locator('.start-bar .primary'), { after: 900 });
  await page.waitForURL(/#\/c\//);
  const id = idFromUrl(page.url());
  s.log('conversation', id);
  mark('created');
  return id;
}

/** Opens the automation's drawer and clicks Run once now. */
async function runNow(s: Session, mark: string): Promise<void> {
  const { page, moveClick } = s;
  const T = M(s);
  s.mark(mark);
  await chatAction(s, T.schedule.button);
  await page.waitForSelector('.schedule-drawer');
  await sleep(1200);
  await moveClick(page.locator('.schedule-drawer').getByRole('button', { name: T.schedule.runNow }), { after: 1200 });
  await page.keyboard.press('Escape');
  await sleep(500);
}

/** The first reply that changed this file, scrolled to: its diff opened and read, then closed. */
async function showDiff(s: Session, id: string, file: RegExp, mark: string): Promise<boolean> {
  const { page, moveClick } = s;
  const by = changedBy(await s.conversation(id), file);
  if (!by) {
    s.log(`WARNING: no reply changed ${file}`);
    return false;
  }
  const card = page.locator(`[id="msg-${by.id}"] .changes-card`).last();
  await s.scrollToElement(card, 1600, 160);
  await sleep(1000);
  s.mark(mark, { agent: by.agentName, provider: by.provider });
  await moveClick(card.getByRole('button', { name: M(s).changes.turnDiff }), { after: 1200 });
  await openDiffFiles(s, file);
  await sleep(5000);
  await page.keyboard.press('Escape');
  await sleep(900);
  return true;
}

/**
 * In the diff dialog just opened, which lists each file folded, opens the file `file` names (every
 * file without one, or when it is not there), so that its lines are read on camera.
 */
async function openDiffFiles(s: Session, file?: RegExp): Promise<void> {
  const dialog = s.page.getByRole('dialog');
  const heads = dialog.locator('.diff-file-head');
  await heads.first().waitFor();
  const named = file ? heads.filter({ hasText: file }).first() : null;
  if (named && (await named.count())) await s.moveClick(named, { after: 800 });
  else if ((await heads.count()) > 1) await s.moveClick(dialog.getByRole('button', { name: M(s).changes.expandAll }), { after: 800 });
  else await s.moveClick(heads.first(), { after: 800 });
}

/** Sends what waits in the outbox, each card as it is shown; how many went. */
async function sendOutbox(s: Session, max: number): Promise<number> {
  const { page, moveClick, mark } = s;
  const pending = page.locator('.outbox-card.outbox-pending');
  const count = await pending.count();
  if (!count) return 0;
  await s.scrollToElement(pending.first(), 1600, 120);
  mark('outbox', { items: count });
  await sleep(3500);
  let sent = 0;
  for (; sent < Math.min(max, count); sent++) {
    const card = page.locator('.outbox-card.outbox-pending').first();
    if (!(await card.count())) break;
    await card.scrollIntoViewIfNeeded().catch(() => {});
    await moveClick(card.getByRole('button', { name: M(s).outbox.send, exact: true }), { after: 1500 });
  }
  mark('sent', { sent });
  await sleep(2500);
  return sent;
}

/** Expands the Question usage breakdown under the first question and holds on the table. */
async function expandQuestionUsage(s: Session): Promise<boolean> {
  const usage = s.page.locator('details.question-usage > summary').first();
  if (!(await usage.count())) return false;
  await s.scrollToElement(usage, 1400, 120);
  await sleep(600);
  await s.moveClick(usage, { after: 1000 });
  s.mark('usage');
  await sleep(3200);
  return true;
}

/** Opens the private side follow-up panel on one reply, asks a question, waits for the answer, then closes it. */
async function askSideFollowUp(
  s: Session,
  id: string,
  preferred: Provider | undefined,
  question: string,
  markName: string,
): Promise<boolean> {
  const { page, moveClick, mark } = s;
  const T = M(s);
  const c = await s.conversation(id);
  const done = c.messages.filter((m) => m.author.kind === 'agent' && m.status === 'done' && !m.passed);
  const target = (preferred ? [...done].reverse().find((m) => m.provider === preferred) : undefined) ?? done.at(-1);
  if (!target?.agentName) return false;
  const reply = page.locator(`[id="msg-${target.id}"]`);
  const btn = reply.getByRole('button', { name: T.message.followUp(target.agentName, false), exact: true });
  if (!(await btn.count())) return false;
  await s.scrollToElement(btn, 1400, 220);
  await sleep(800);
  await moveClick(btn, { after: 800 });
  const panel = page.locator('.side-follow-up-panel');
  await panel.waitFor({ timeout: 15_000 });
  const box = panel.locator('textarea').first();
  await moveClick(box, { after: 250 });
  await s.typeSlow(question, 26);
  await sleep(500);
  await page.keyboard.press('Enter');
  s.setFast(true);
  const until = Date.now() + 4 * 60_000;
  while (Date.now() < until) {
    const count = await panel.locator('.side-follow-up-msg.agent').count();
    const typing = await panel.locator('.side-follow-up-msg.agent .typing').count();
    if (count >= 1 && typing === 0) break;
    await sleep(600);
  }
  s.setFast(false);
  mark(markName, { agent: target.agentName, provider: target.provider });
  await sleep(3800);
  await moveClick(panel.getByRole('button', { name: T.common.close, exact: true }), { after: 900 });
  await sleep(1400);
  return true;
}

/** Highlights a phrase inside a finished reply to start a text-selection private side follow-up. */
async function askSelectionSideFollowUp(s: Session, id: string, question: string, markName: string): Promise<boolean> {
  const { page, moveClick, mark } = s;
  const T = M(s);
  const c = await s.conversation(id);
  const done = c.messages.filter((m) => m.author.kind === 'agent' && m.status === 'done' && !m.passed);
  const target = done.at(-1);
  if (!target?.agentName) return false;
  const reply = page.locator(`[id="msg-${target.id}"]`);
  const md = reply.locator('.markdown').first();
  if (!(await md.count())) return false;
  await s.scrollToElement(md, 1400, 140);
  await sleep(900);
  const picked = await md.evaluate((el) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const parent = n.parentElement;
      if (!parent || parent.closest('a, code, pre, button, mark')) continue;
      const text = (n as Text).data;
      const clean = text.trim();
      if (clean.length < 18) continue;
      const start = text.indexOf(clean);
      let end = Math.min(text.length, start + 30);
      if (/[a-zA-Z]/.test(clean)) {
        const space = text.indexOf(' ', start + 18);
        if (space > start + 12 && space <= start + 42) end = space;
      }
      const range = document.createRange();
      range.setStart(n, start);
      range.setEnd(n, end);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event('selectionchange'));
      return text.slice(start, end).trim();
    }
    return '';
  });
  if (!picked) return false;
  const trigger = page.locator('.selection-follow-up-trigger');
  await trigger.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
  if (!(await trigger.isVisible())) return false;
  await sleep(1100);
  await moveClick(trigger, { after: 800 });
  const panel = page.locator('.side-follow-up-panel');
  await panel.waitFor({ timeout: 15_000 });
  const box = panel.locator('textarea').first();
  await moveClick(box, { after: 250 });
  await s.typeSlow(question, 26);
  await sleep(500);
  await page.keyboard.press('Enter');
  s.setFast(true);
  const until = Date.now() + 4 * 60_000;
  while (Date.now() < until) {
    const count = await panel.locator('.side-follow-up-msg.agent').count();
    const typing = await panel.locator('.side-follow-up-msg.agent .typing').count();
    if (count >= 1 && typing === 0) break;
    await sleep(600);
  }
  s.setFast(false);
  mark(markName, { agent: target.agentName, provider: target.provider, quote: picked });
  await sleep(3800);
  await moveClick(panel.getByRole('button', { name: T.common.close, exact: true }), { after: 900 });
  await sleep(1800);
  return true;
}

// --- 1. Engineering & Shipping: split a release into a multi-task project -------------------------

const PROJECT_NAME: Record<DemoLang, string> = {
  en: 'Pulse v2 launch',
  'zh-TW': 'Pulse v2 上線準備',
};

const shipAProject: UseCase = {
  slug: 'ship-a-project',
  kit: 'engineering',
  providers: ['cursor', 'codex', 'grok'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'map', offset: 1.5, fallback: 'started' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'pulse-v2'));
    releaseProject(cwd, lang);
    return { cwd };
  },
  start: NEW_CHAT,
  text: {
    en: {
      message:
        'Prepare the Pulse v2 launch in this folder based on SPEC.md. Split this into three tasks with dependencies: (1) "Build changelog and notes" writes RELEASE-NOTES.md from SPEC.md and sends the key highlights to the launch page task; (2) "Draft customer FAQ" writes FAQ.md covering pricing, migration and limits and sends the top 3 questions to the launch page task; (3) "Assemble launch page" (depends on both) builds launch.html combining the highlights and FAQ into a clean one-page announcement. Use Cursor, Codex and Grok across the tasks.',
    },
    'zh-TW': {
      message:
        '依這個資料夾的 SPEC.md 準備 Pulse v2 上線。請拆成三個有相依關係的任務：（1）「撰寫更新說明」依 SPEC.md 寫出 RELEASE-NOTES.md，並把重點傳給上線頁任務；（2）「撰寫客戶 FAQ」寫出涵蓋方案、升級與上限的 FAQ.md，並把前三個常見問題傳給上線頁任務；（3）「組裝上線頁」（相依前兩項）整合重點與 FAQ 寫出單頁公告 launch.html。任務成員請用 Cursor、Codex 與 Grok。',
    },
  },
  async drive(s, p) {
    const { page, moveClick, mark, typeSlow } = s;
    const T = M(s);
    const k = T.taskGroup;
    await s.moveTo(700, 420, 300);
    await sleep(900);
    await moveClick('.sidebar .new-more', { after: 300 });
    await moveClick(page.getByRole('menuitem', { name: T.sidebar.newProject }), { after: 900 });
    await page.waitForSelector('.new-project-fields');
    // Wait for the async creation-page scenario-kit nudge to settle so layout does not shift under moveClick.
    await page
      .locator('.creation-kits-nudge')
      .waitFor({ state: 'visible', timeout: 5_000 })
      .catch(() => {});
    await sleep(600);

    const nameInput = page.getByRole('textbox', { name: k.nameLabel });
    await moveClick(nameInput, { after: 200 });
    await nameInput.focus();
    await typeSlow(PROJECT_NAME[s.lang], 45);
    if ((await nameInput.inputValue()).trim() !== PROJECT_NAME[s.lang]) {
      await nameInput.fill(PROJECT_NAME[s.lang]);
    }
    await sleep(400);
    const goalInput = page.getByRole('textbox', { name: k.goalLabel });
    await moveClick(goalInput, { after: 200 });
    await goalInput.focus();
    await typeSlow(this.text[s.lang]!.message!, 18);
    await sleep(500);

    const rootInput = page.locator('#project-root');
    await moveClick(rootInput, { after: 200 });
    await rootInput.fill(p.cwd);
    await page.keyboard.press('Escape');
    await sleep(500);

    // Follow the creation-page scenario kit shortcut to apply Engineering & Shipping on-demand, then return with the draft intact.
    const nudgeLink = page.locator('.creation-kits-nudge a.creation-kits-nudge-link');
    await nudgeLink.scrollIntoViewIfNeeded().catch(() => {});
    if (await nudgeLink.isVisible().catch(() => false)) {
      await moveClick(nudgeLink, { after: 900 });
      await applyScenarioKit(s, 'engineering', { after: 'return-project' });
    }

    const more = page.locator('details.chat-options.more-settings');
    await unfold(s, more);
    const autoReview = more.locator('.task-review-choice input[type="radio"][value="auto"]');
    await autoReview.scrollIntoViewIfNeeded();
    await moveClick(autoReview, { after: 700 });
    await s.dryShot('project-options');
    await s.dryStop();

    await moveClick('.start-bar .primary', { after: 900 });
    await page.waitForURL(/#\/task\//, { timeout: 30_000 });
    const projectId = decodeURIComponent(/#\/task\/([^/?]+)/.exec(page.url())?.[1] ?? '');
    s.log('project', projectId);
    mark('created', { project: PROJECT_NAME[s.lang] });

    s.setFast(true);
    await page.locator('.task-plan:not(.working) .task-plan-threads').waitFor({ timeout: 5 * 60_000 });
    s.setFast(false);
    const planEl = page.locator('.task-plan').first();
    await planEl.scrollIntoViewIfNeeded().catch(() => {});
    mark('plan');
    await sleep(3200);

    const startBtn = planEl.locator('.task-plan-actions .primary');
    await moveClick(startBtn, { after: 1200 });
    mark('started');
    await page
      .locator('.task-map-node')
      .first()
      .waitFor({ timeout: 30_000 })
      .catch(() => {});
    await sleep(1600);

    s.setFast(true);
    const until = Date.now() + 20 * 60_000;
    let quiet = 0;
    let taskConvs: ConversationSummary[] = [];
    while (Date.now() < until) {
      const all = await api<ConversationSummary[]>(s.base, '/api/conversations');
      taskConvs = all.filter((c) => c.groupId === projectId);
      let anyBusy = false;
      let anyDone = false;
      for (const tc of taskConvs) {
        if (tc.waiting) {
          const full = await s.conversation(tc.id);
          for (const m of full.messages) {
            for (const part of m.parts) {
              if (part.type === 'approval' && part.status === 'pending') {
                s.log('project task approval allowed', tc.title, part.tool);
                await api(s.base, `/api/conversations/${tc.id}/approvals/${part.id}`, { decision: 'allow-session' }, 'POST').catch(
                  () => {},
                );
              }
            }
          }
          anyBusy = true;
        }
        if (tc.confirmTools && !tc.running) {
          const full = await s.conversation(tc.id);
          const pendingPlan = [...full.messages].reverse().find((m) => m.plan?.status === 'ready' && m.plan.awaitingTools);
          if (pendingPlan) {
            const ids = (pendingPlan.plan?.recommendedTools ?? []).filter((r) => r.auth === 'none').map((r) => r.id);
            s.log('project task recommended tools resolved', tc.title, ids.join(', ') || '(skip)');
            await api(
              s.base,
              `/api/conversations/${tc.id}/messages/${pendingPlan.id}/recommendations/resolve`,
              ids.length ? { applyRecommendations: ids } : {},
              'POST',
            );
          }
          anyBusy = true;
        }
        if (tc.asking && !tc.running) {
          await api(
            s.base,
            `/api/conversations/${tc.id}/messages`,
            { text: s.lang === 'en' ? 'Proceed with your best judgment based on SPEC.md.' : '請依 SPEC.md 自行判斷並繼續完成。' },
            'POST',
          ).catch(() => {});
          anyBusy = true;
        }
        if (tc.running || tc.confirmTeam || tc.confirmTools) anyBusy = true;
        if (tc.lastStatus === 'done') anyDone = true;
      }
      const board = await api<TaskBoard>(s.base, `/api/groups/${projectId}/task`).catch(() => undefined);
      if (board?.threads.some((th) => th.held)) anyBusy = true;
      if (taskConvs.length > 0 && !anyBusy && anyDone) {
        quiet++;
        if (quiet >= 4) break;
      } else {
        quiet = 0;
      }
      await sleep(1200);
    }
    const finalBoard = await api<TaskBoard>(s.base, `/api/groups/${projectId}/task`).catch(() => undefined);
    for (const th of finalBoard?.threads ?? []) {
      if (th.folder && th.unshared) {
        await api(s.base, `/api/conversations/${th.id}/task-share`, {}, 'POST').catch(() => {});
      }
    }
    s.setFast(false);

    const seen = new Map<string, Provider>();
    const fullConvs: Conversation[] = [];
    for (const tc of taskConvs) {
      const full = await s.conversation(tc.id);
      fullConvs.push(full);
      for (const a of full.agents) {
        if (!seen.has(a.name)) seen.set(a.name, a.provider);
      }
    }
    const agents: [string, Provider][] = seen.size
      ? [...seen.entries()].slice(0, 4)
      : [
          ['Claude', 'claude'],
          ['Codex', 'codex'],
          ['Grok', 'grok'],
        ];
    mark('q1-confirmed', {
      source: 'custom',
      team: PROJECT_NAME[s.lang],
      lead: 'codex',
      mode: 'parallel',
      rounds: 1,
      agents,
    });

    const mapSection = page.locator('.task-map-view').first();
    if (await mapSection.count()) {
      await mapSection.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(900);
      mark('map', { tasks: taskConvs.length });
      await sleep(3600);
    }
    const messagesSection = page.locator('.project-messages').first();
    if (await messagesSection.count()) {
      await messagesSection.scrollIntoViewIfNeeded().catch(() => {});
      mark('messages');
      await sleep(2800);
    }
    const filesBtn = page.locator('button.task-files').first();
    if (await filesBtn.count()) {
      await filesBtn.scrollIntoViewIfNeeded().catch(() => {});
      await moveClick(filesBtn, { after: 1000 });
      await page.waitForSelector('.file-browser').catch(() => {});
      mark('files');
      await sleep(2800);
      await page.keyboard.press('Escape');
      await sleep(700);
    }

    const finalConv =
      fullConvs.find((c) => /launch|上線頁|組裝/i.test(c.title)) ??
      fullConvs.find((c) => c.messages.some((m) => m.author.kind === 'agent' && m.status === 'done')) ??
      fullConvs[0];
    if (!finalConv) throw new Error('No task conversation created in the project');
    const finalLink = page.locator(`.task-map-node a[href="#/c/${finalConv.id}"], .conv-item a[href="#/c/${finalConv.id}"]`).first();
    if (await finalLink.count()) {
      await moveClick(finalLink, { after: 1200 });
    } else {
      await page.evaluate((cid) => (window.location.hash = `#/c/${cid}`), finalConv.id);
      await sleep(1200);
    }
    await page.waitForSelector('.messages', { timeout: 15_000 }).catch(() => {});
    mark('q1-answered');
    await sleep(2800);
    return finalConv.id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Open New project and enter the release name, goal and folder.' },
      {
        at: 'kit-applied',
        kind: 'you',
        say: 'Follow the scenario kit banner to Settings → Tools, apply Engineering & Shipping on-demand, and return to the saved draft.',
      },
      { at: 'created', kind: 'you', say: 'Create the project: its page opens while the lead member splits the goal into tasks.' },
      {
        at: 'plan',
        kind: 'lead',
        team: 'q1',
        say: 'Proposes three tasks with dependencies: changelog and FAQ in parallel, then the launch page.',
      },
      { at: 'started', kind: 'you', say: 'Start the tasks: each opens its own chat and isolated worktree.' },
      { at: 'map', kind: 'team', team: 'q1', say: 'The Task Map shows every task done, with dependencies feeding into the launch page.' },
      { at: 'messages', kind: 'team', team: 'q1', say: 'Project messages record the highlights and FAQ sent from the first two tasks.' },
      { at: 'files', kind: 'you', say: 'Open Files on the project: RELEASE-NOTES.md, FAQ.md and launch.html are shared into the folder.' },
      { at: 'q1-answered', kind: 'you', say: 'Open the final launch-page task to read the combined handoff.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '打開「新專案」，填上發佈名稱、目標和資料夾。' },
      {
        at: 'kit-applied',
        kind: 'you',
        say: '點草稿上方的情境工具包入口，到「設定 → 工具」一鍵按需套用「軟體開發與發佈」，再帶回原本草稿。',
      },
      { at: 'created', kind: 'you', say: '建立專案後進入專案頁，首席成員開始把目標拆成子任務。' },
      { at: 'plan', kind: 'lead', team: 'q1', say: '規劃出三個有相依關係的任務：更新說明與 FAQ 平行，完成後再組裝上線頁。' },
      { at: 'started', kind: 'you', say: '開始任務：每個任務各自開一段對話與獨立 worktree。' },
      { at: 'map', kind: 'team', team: 'q1', say: '關聯圖顯示三個子任務皆已產出，前兩項的相依箭頭都指向最後的上線頁。' },
      { at: 'messages', kind: 'team', team: 'q1', say: '專案訊息保留前兩個任務傳給上線頁的重點與常見問題。' },
      { at: 'files', kind: 'you', say: '打開專案的「檔案」：RELEASE-NOTES.md、FAQ.md 與 launch.html 已一起分享進專案資料夾。' },
      { at: 'q1-answered', kind: 'you', say: '點進最後的上線頁任務，查看整合後的成果。' },
    ],
  },
};

// --- 2. Product Specs & Prototyping: live App Preview + Point & ask + recommended skills ----------

const prototypeAScreen: UseCase = {
  slug: 'prototype-a-screen',
  kit: 'product-design',
  providers: ['codex', 'cursor', 'antigravity'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'refreshed', offset: 0.5, fallback: 'preview' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'fernway'));
    writeAll(cwd, prototypeBrief(lang));
    const browser = await chromium.launch({ executablePath: process.env.DEMO_CHROME || undefined });
    const shots: Record<string, Buffer> = {};
    try {
      const page = await browser.newPage({ viewport: SCREEN, deviceScaleFactor: 2 });
      for (const [name, html] of Object.entries(signupScreens(lang))) {
        await page.setContent(html);
        shots[name] = await page.screenshot({ type: 'png' });
      }
    } finally {
      await browser.close();
    }
    return { cwd, attach: uploads(cwd, shots) };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Attached are our three current sign-up screens before Thursday’s usability test; BRIEF.md has our brand goals. As a relay: Codex runs a UX and accessibility critique of the screens and hands off to Cursor; Cursor builds a single self-contained interactive HTML prototype in prototype/index.html fixing every issue and hands off to Antigravity; Antigravity verifies the layout, WCAG contrast and inline form validation.',
      tweak: 'Add a short "No credit card required" reassuring note right below this primary button and strengthen its hover contrast.',
    },
    'zh-TW': {
      question:
        '附件是星期四易用性測試前目前的註冊畫面，BRIEF.md 有品牌與設計目標。請用接力的方式：Codex 先做畫面與無障礙檢視後交棒給 Cursor；Cursor 在 prototype/index.html 做出單檔可互動的改良原型後交棒給 Antigravity；Antigravity 檢查版面、WCAG 對比與即時表單驗證。',
      tweak: '在這顆主要按鈕正下方補上一行「不需要綁定信用卡」的安心提示，並加強滑鼠移上去時的按鈕對比度。',
    },
  },
  async drive(s, p) {
    const { page, moveClick, mark } = s;
    const T = M(s);
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false, files: p.attach });
    await page
      .locator('.msg-attachments img')
      .first()
      .waitFor({ timeout: 10_000 })
      .catch(() => {});
    await sleep(2000);
    await confirmAndWait(s, id, { replies: allOf, previewSkill: true });
    await readBack(s, 1400);
    mark('q1-read');

    const panel = page.locator('.app-preview').first();
    if (!(await panel.isVisible().catch(() => false))) {
      await chatAction(s, T.chat.files);
      await page.waitForSelector('.file-browser');
      const protoDir = page.locator('.file-list .file-name', { hasText: /^prototype$/ });
      if (await protoDir.count()) await moveClick(protoDir, { after: 800 });
      const openBtn = page.getByRole('button', { name: T.appPreview.openFolder, exact: true }).first();
      await moveClick(openBtn, { after: 1200 });
    }
    await panel.locator('iframe').waitFor({ timeout: 25_000 });
    await sleep(2400);
    mark('preview');

    const selectBtn = panel.locator('button.ui-annotate-toggle').first();
    if (await selectBtn.isEnabled().catch(() => false)) {
      await moveClick(selectBtn, { after: 800 });
      const frame = panel.frameLocator('iframe');
      const primaryTarget = frame
        .locator('button.btn-primary, button.primary, button[type="submit"], button[id*="start"], button[id*="create"]')
        .first();
      const target = (await primaryTarget.count()) ? primaryTarget : frame.locator('button, h1').first();
      const box = await target.boundingBox().catch(() => null);
      if (box) {
        await s.moveTo(box.x + box.width / 2, box.y + box.height / 2, 650);
        await sleep(250);
      }
      await target.click({ timeout: 10_000 }).catch(() => {});
      const annotBar = panel.locator('.ui-annotate-bar');
      if (
        await annotBar.waitFor({ timeout: 10_000 }).then(
          () => true,
          () => false,
        )
      ) {
        await sleep(900);
        const anyOn = annotBar.locator('.ui-member-chip[aria-pressed="true"]');
        if (!(await anyOn.count())) {
          const memberBtn = annotBar.locator('.ui-member-chip', { hasText: /Cursor|Codex/i }).first();
          const fallbackBtn = annotBar.locator('.ui-member-chip').first();
          const pick = (await memberBtn.count()) ? memberBtn : fallbackBtn;
          if (await pick.count()) await moveClick(pick, { after: 500 });
        }
        const input = annotBar.locator('input.ui-input');
        await moveClick(input, { after: 250 });
        await s.typeSlow(this.text[s.lang]!.tweak!, 24);
        await sleep(900);
        mark('point-ask');
        const before = s.agentReplies(await s.conversation(id));
        await moveClick(annotBar.locator('button.primary'), { after: 900 });
        await s.waitAnswered(id, 'q2', before + 1);
        await sleep(3000);
        mark('refreshed');
      }
    }
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation with Allow file changes, so the team can build the prototype.' },
      { at: 'attached', kind: 'you', say: 'Attach the three sign-up screenshots and ask for an improved interactive prototype.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, in relay, and says why.' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: 'Inspect the recommended Product Specs & Prototyping skills, preview a SKILL.md, and confirm to install them on-demand.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Codex audits the screens, Cursor builds prototype/index.html, and Antigravity verifies contrast and validation.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: 'The accessibility audit and the new self-contained prototype are ready.' },
      { at: 'preview', kind: 'you', say: 'Open the live prototype right beside the chat in App Preview.' },
      {
        at: 'point-ask',
        kind: 'you',
        say: 'Click Point & ask, pick the primary button on the preview, tag a member, and ask for a tweak.',
      },
      {
        at: 'refreshed',
        kind: 'team',
        team: 'q1',
        say: 'The tagged member updates prototype/index.html and App Preview refreshes automatically.',
      },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '開新對話，權限選「允許修改檔案」，讓團隊能做出原型。' },
      { at: 'attached', kind: 'you', say: '附上三張目前的註冊截圖，請團隊做出改良後的可互動原型。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行，並說明原因。' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: '檢視自動推薦的「產品規格與原型設計」離線技能、預覽 SKILL.md，確認團隊時一併按需套用。',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Codex 先找出問題，Cursor 做出 prototype/index.html，Antigravity 檢查對比與驗證邏輯。',
      },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '無障礙檢視與改良後的單檔互動原型都已完成。' },
      { at: 'preview', kind: 'you', say: '在對話右側的「應用程式預覽」直接操作新的原型畫面。' },
      { at: 'point-ask', kind: 'you', say: '點「圈選請成員調整」，直接點畫面上的主要按鈕並標註成員提出修改。' },
      { at: 'refreshed', kind: 'team', team: 'q1', say: '被標註的成員更新 prototype/index.html，右側預覽隨即自動重新整理。' },
    ],
  },
};

// --- 3. Data Engineering, BI & AI: diagnose a checkout funnel drop and fix the SQL ----------------

const diagnoseMetrics: UseCase = {
  slug: 'diagnose-metrics',
  kit: 'data-analytics',
  providers: ['cursor', 'codex', 'grok'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'kit-applied', offset: 1.0, fallback: 'interactive' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'cart-funnel'));
    funnelAnalytics(cwd, lang);
    return { cwd };
  },
  start: SETTINGS_TOOLS,
  text: {
    en: {
      question:
        'Read METRICS.md. Our W46 checkout conversion dipped on the BI dashboard while web numbers look inflated. As a relay: Cursor profiles events.csv and orders.csv for duplicates, nulls and platform/version slices; Codex audits and fixes the join fan-out and status bugs right in queries/weekly_funnel.sql; Grok diagnoses the root cause and builds a native interactive summary card (relay-ui) with key funnel KPIs, a weekly platform chart and a sortable breakdown table.',
    },
    'zh-TW': {
      question:
        '先讀 METRICS.md。W46 結帳轉換率在 BI 儀表板下滑，而且網頁數字看起來偏高。請用接力的方式：Cursor 先檢查 events.csv 與 orders.csv 的重複列、缺值與各平台/版本切分；Codex 直接在 queries/weekly_funnel.sql 找出並修正 join 重複計算與訂單狀態錯誤；Grok 診斷真正根因並附上一張互動式摘要卡片（relay-ui），呈現關鍵指標、各平台每週走勢圖與可排序明細表。',
    },
  },
  async drive(s) {
    await applyScenarioKit(s, 'data-analytics', {
      previewSkill: 'data-exploration',
      showScriptTab: true,
      after: 'new-chat',
    });
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false });
    await confirmAndWait(s, id, { replies: allOf });
    await readBack(s, 1800);
    s.mark('q1-read');

    const card = s.page.locator('.ui-card').first();
    if (await card.count()) {
      await s.scrollToElement(card, 1600, 80);
      await sleep(900);
      s.mark('interactive');
      const sortBtn = card.locator('th button').first();
      if (await sortBtn.count()) await s.moveClick(sortBtn, { after: 1000 });
      await sleep(2400);
    }
    await showDiff(s, id, /weekly_funnel\.sql$/i, 'diff');
    await expandQuestionUsage(s);
    return id;
  },
  rail: {
    en: [
      {
        at: 'start',
        kind: 'you',
        say: 'Open Settings → Tools → Recommended scenario kits and pick Data Engineering, BI & AI.',
      },
      {
        at: 'kit-applied',
        kind: 'you',
        say: 'Inspect the data-exploration skill and its offline profile-csv script, then apply the kit on-demand.',
      },
      {
        at: 'chat-open',
        kind: 'you',
        say: 'In cart-funnel with Allow file changes, ask the team to audit the SQL and diagnose the W46 drop.',
      },
      {
        at: 'q1-plan',
        kind: 'lead',
        team: 'q1',
        say: '{Plan}: {names}, in relay, automatically attaching the on-demand data skills.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor profiles the CSVs, Codex fixes queries/weekly_funnel.sql, and Grok isolates the iOS 4.2 regression.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Both the SQL join fan-out bug and the real W46 iOS 4.2 checkout drop are separated and quantified.',
      },
      { at: 'interactive', kind: 'you', say: 'Inspect the interactive funnel summary card right in the chat.' },
      { at: 'diff', kind: 'you', say: 'Open @{diff:agent}’s diff of queries/weekly_funnel.sql to verify the fix.' },
      { at: 'usage', kind: 'you', say: 'Expand Question usage to compare tokens and cost across planning and each member.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '打開「設定 → 工具 → 推薦情境工具包」，選擇「資料工程、分析與 AI 建模」。' },
      { at: 'kit-applied', kind: 'you', say: '預覽 data-exploration 技能與離線沙盒腳本 profile-csv，一鍵按需套用整套工具包。' },
      { at: 'chat-open', kind: 'you', say: '在 cart-funnel 開新對話並允許修改檔案，請團隊稽核 SQL 並找出 W46 下滑根因。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行，並自動按需掛載資料分析技能。' },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor 先做 CSV 品質健檢，Codex 修正 queries/weekly_funnel.sql，Grok 定位 iOS 4.2 退步。',
      },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '清楚拆開 SQL 扇出膨脹與真正的 W46 iOS 4.2 結帳衰退，並量化影響。' },
      { at: 'interactive', kind: 'you', say: '直接在對話中查看互動式漏斗摘要卡片與可排序明細表。' },
      { at: 'diff', kind: 'you', say: '打開 @{diff:agent} 修正 queries/weekly_funnel.sql 的差異。' },
      { at: 'usage', kind: 'you', say: '展開「問題用量明細」，比較組隊與每位成員的 token 和費用。' },
    ],
  },
};

// --- 4. Investing & Market Research: earnings teardown & bull/bear memo (autoConfirm decision card)

const investmentMemo: UseCase = {
  slug: 'investment-memo',
  kit: 'investing-research',
  providers: ['cursor', 'codex', 'grok'],
  approvals: 'allow',
  autoConfirm: true,
  length: 85,
  poster: { at: 'rec-tools', offset: 1.4, fallback: 'side-followup' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'northwind-research'));
    writeAll(cwd, earningsNotes(lang));
    return { cwd, attach: uploads(cwd, earningsAttachments(lang)) };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Attached are Northwind Cloud Corp.’s Q3 2026 earnings release, 6-quarter financials CSV and call notes; THESIS-BRIEF.md has our committee mandate. Run a structured earnings filing breakdown and write an investment committee memo in MEMO.md as a relay: Cursor reconciles subscription vs. services revenue, gross margin, SBC, FCF and DSO; Codex builds the bull case and valuation scenarios; Grok writes the bear case, flags earnings-quality red flags and compiles the final MEMO.md with falsification triggers.',
      sideQuestion: 'Privately, which single accounting or cash-flow signal here is most likely to force a Q4 or FY27 guidance cut?',
    },
    'zh-TW': {
      question:
        '附件是北風雲端（NWCL）2026 Q3 財報新聞稿、六季財務數據 CSV 與法說會摘錄，THESIS-BRIEF.md 有投資委員會要求。請做結構化財報拆解並用接力寫成 MEMO.md：Cursor 核對訂閱與一次性服務營收、毛利、SBC、自由現金流與 DSO；Codex 建立多頭論述與估值情境；Grok 寫出空頭反駁、揪出盈餘品質警訊並整合成含推翻條件的 MEMO.md。',
      sideQuestion: '私下請教一下：你剛剛點出的這些財務與現金流訊號裡，哪一個最有可能導致公司下修 Q4 或 2027 財測？',
    },
  },
  async drive(s, p) {
    const { mark } = s;
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false, files: p.attach });
    await confirmAndWait(s, id, { replies: allOf, previewSkill: true });
    await readBack(s, 1800);
    mark('q1-read');
    await askSideFollowUp(s, id, 'grok', this.text[s.lang]!.sideQuestion!, 'side-followup');
    const memo = changedFile(await s.conversation(id), /MEMO\.md$/i) ?? 'MEMO.md';
    mark('files', { file: memo });
    await openFile(s, memo.split('/'), 2800);
    await readMarkdown(s, 75);
    await sleep(2200);
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation with Allow file changes and Auto-confirm on.' },
      {
        at: 'attached',
        kind: 'you',
        say: 'Attach Northwind Cloud’s Q3 release, 6-quarter CSV and call notes, and ask for an earnings breakdown and MEMO.md.',
      },
      {
        at: 'rec-tools',
        kind: 'lead',
        team: 'q1',
        say: 'Folds the team design and pauses on a standalone Recommended tools decision card for earnings-filing-breakdown and investment-memo.',
      },
      {
        at: 'rec-preview',
        kind: 'you',
        say: 'Preview the recommended SKILL.md right from the decision card, then click Apply selected & start.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor reconciles the filings, Codex builds the bull case, and Grok challenges earnings quality and writes MEMO.md.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Flags the Net-90 DSO jump, one-time services boost, sliding NRR and SBC dilution in a balanced committee memo.',
      },
      {
        at: 'side-followup',
        kind: 'you',
        say: 'Open a private side follow-up on @{side-followup:agent}’s bear case without cluttering the main chat.',
      },
      { at: 'files', kind: 'you', say: 'Open MEMO.md in Files, rendered with tables and falsification triggers.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '開新對話，權限選「允許修改檔案」，並開啟自動確認組隊。' },
      { at: 'attached', kind: 'you', say: '附上北風雲端 Q3 財報、六季數據 CSV 與法說會摘錄，請團隊拆解財報並寫出 MEMO.md。' },
      {
        at: 'rec-tools',
        kind: 'lead',
        team: 'q1',
        say: '團隊設計自動收合，並以獨立的「建議搭配這個情境的工具」決策卡片暫停，建議套用財報拆解與投資備忘錄技能。',
      },
      {
        at: 'rec-preview',
        kind: 'you',
        say: '直接在決策卡片上預覽推薦技能的 SKILL.md，確認無誤後按「套用勾選工具並開始」。',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor 核對財報數字，Codex 建立多頭估值情境，Grok 揪出盈餘品質警訊並完成 MEMO.md。',
      },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: '完整揭露 Net-90 導致的 DSO 跳增、一次性服務營收、NRR 下滑與 SBC 稀釋，並列出推翻條件。',
      },
      {
        at: 'side-followup',
        kind: 'you',
        say: '在右側面板私下追問 @{side-followup:agent} 最可能引發下修財測的警訊，不干擾主對話。',
      },
      { at: 'files', kind: 'you', say: '在「檔案」打開 MEMO.md，檢視排版後的投資備忘錄。' },
    ],
  },
};

// --- 5. Finance & Legal Review: bank reconciliation with interactive card & lead review -----------

const reconcile: UseCase = {
  slug: 'reconcile-accounts',
  kit: 'finance-legal',
  providers: ['antigravity', 'codex', 'grok'],
  approvals: 'allow',
  length: 80,
  poster: { at: 'review', offset: 1, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'harbor-bakery'));
    writeAll(cwd, bakeryNotes(lang));
    return { cwd, attach: uploads(cwd, bakeryBooks(lang)) };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Close October for Harbor Bakery: reconcile the attached bank statement against the cash ledger. Have Antigravity, Codex and Grok each reconcile it on their own, list every difference with its amount, whether it is a timing difference or an error, and the adjusting entry, and include an interactive summary card (relay-ui) with key metrics, a balance comparison chart and a sortable table of differences.',
    },
    'zh-TW': {
      question:
        '幫港邊烘焙坊做 10 月的月結：把附件的銀行對帳單和現金帳對起來。請 Antigravity、Codex 和 Grok 各自獨立對帳，列出每一筆差異（金額、是時間差還是錯誤，以及調整分錄），並附上一張互動式摘要卡片（relay-ui），呈現關鍵指標、餘額對照圖表與可排序的差異表。',
    },
  },
  async drive(s, p) {
    const id = await startChat(s, this.text[s.lang]!.question!, { leadReview: true, files: p.attach });
    await confirmAndWait(s, id);
    await readBack(s, 2200);
    s.mark('q1-read');
    const card = s.page.locator('.ui-card').first();
    if (await card.count()) {
      await s.scrollToElement(card, 1600, 80);
      await sleep(900);
      s.mark('interactive');
      const sortBtn = card.locator('th button').first();
      if (await sortBtn.count()) await s.moveClick(sortBtn, { after: 1200 });
      await sleep(2800);
    }
    await showReview(s);
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation and turn on the lead member’s review under More settings.' },
      { at: 'attached', kind: 'you', say: 'Attach the bank statement and the cash ledger, and ask for October’s reconciliation.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, each on its own, and says why.' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: 'Review the recommended ledger-reconciliation skill card and confirm to apply it on-demand.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Each matches the two files line by line with scripts of its own, without seeing the others.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Three reconciliations: each difference, timing or error, and its adjusting entry.',
      },
      {
        at: 'interactive',
        kind: 'you',
        say: 'Inspect the interactive summary card right in the chat: key metrics, comparison chart and sortable discrepancy table.',
      },
      {
        at: 'review',
        kind: 'lead',
        team: 'q1',
        say: 'Compares all three reconciliations and flags anything to verify before you post the entries.',
      },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '開新對話，在「更多設定」打開首席成員審閱。' },
      { at: 'attached', kind: 'you', say: '附上銀行對帳單和現金帳，請他們做 10 月的銀行調節。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，各自處理，並說明原因。' },
      { at: 'rec-tools', kind: 'you', say: '檢視團隊計畫下方建議的銀行對帳技能，確認團隊時一併按需套用。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '每位自己寫程式逐筆比對兩份檔案，看不到其他人的結果。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '三份調節表：每筆差異、是時間差還是錯誤，以及調整分錄。' },
      { at: 'interactive', kind: 'you', say: '直接在對話中查看互動式摘要卡片：關鍵指標、餘額對照圖與可排序差異表。' },
      { at: 'review', kind: 'lead', team: 'q1', say: '首席成員比對三份結果，標出過帳前還要再確認的項目。' },
    ],
  },
};

// --- 6. Client Comms & Operations: chase overdue invoices with kit + automation goal --------------

const mailServers = new Map<string, { imap: number; smtp: number }>();

const collectPayments: UseCase = {
  slug: 'collect-payments',
  kit: 'client-ops',
  providers: ['codex', 'cursor'],
  approvals: 'allow',
  length: 90,
  poster: { at: 'progress', offset: 1.5, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'studio'));
    writeAll(cwd, invoices(lang));
    const { fakeImap, fakeSmtp } = await import('../../../test/fake-mail-servers');
    const login = { user: ME.user, pass: ME.pass };
    const messages = studioMailbox(lang);
    const imap = await fakeImap(messages, login);
    const smtp = await fakeSmtp(login);
    mailServers.set(cwd, { imap: imap.port, smtp: smtp.port });
    return {
      cwd,
      later: () => messages.push(...studioLaterMail(lang)),
      close: async () => {
        await Promise.all([imap.close(), smtp.close()]);
      },
      notes: () =>
        smtp.sent.map(
          (m) =>
            `Sent through the stand-in SMTP server to ${m.to.join(', ')}: ${
              m.data
                .split(/\r?\n\r?\n/)[0]
                ?.split(/\r?\n/)
                .find((l) => l.startsWith('Subject:')) ?? ''
            }`,
        ),
    };
  },
  async setup(base, p, lang) {
    const at = mailServers.get(p.cwd)!;
    await api(
      base,
      '/api/connectors/mail/work',
      {
        name: lang === 'en' ? 'Studio' : '工作室',
        address: `${ME.name} <${ME.address}>`,
        username: ME.user,
        password: ME.pass,
        imap: { host: '127.0.0.1', port: at.imap, security: 'none' },
        smtp: { host: '127.0.0.1', port: at.smtp, security: 'none' },
      },
      'PUT',
    );
    await api(base, '/api/tools', { relayTools: { mail: ['codex'] } }, 'PUT');
  },
  start: SETTINGS_TOOLS,
  text: {
    en: {
      message:
        'Every weekday at 09:00, with Harness Relay’s mail tools: Codex checks the mail since the last run for payments and replies about the overdue invoices in INVOICES.md, updates the tally, writes each unpaid client with no agreed date a short friendly reminder with mail_send, and replies agreeing to any reasonable payment plan (each mail waits in my outbox until I press Send). Then Cursor audits INVOICES.md and Codex’s summary against our payment-followup checklist so no paid invoice is ever chased.',
      goal: 'Each overdue invoice in INVOICES.md is paid in full, or its client agreed in writing to a date to pay it.',
    },
    'zh-TW': {
      message:
        '每個工作日 09:00，用 Harness Relay 的郵件工具：先由 Codex 查上次執行以來的入帳通知與客戶回覆、對照 INVOICES.md 更新帳本，對還沒付款且未約好日期的客戶用 mail_send 寫一封簡短友善的提醒、並回信同意合理的付款方案（每封信都在我的待送出匣等我按「送出」）；接著由 Cursor 對照 INVOICES.md 與付款追蹤清單覆核餘額與催款對象，確保絕不誤催已付款發票。',
      goal: 'INVOICES.md 裡的每張逾期發票都已經付清，或是客戶已經用書面同意了付款的日期。',
    },
  },
  async drive(s, p) {
    const { page, mark } = s;
    const T = M(s);
    await applyScenarioKit(s, 'client-ops', { after: 'stay' });
    const id = await newAutomation(s, { message: this.text[s.lang]!.message!, goal: this.text[s.lang]!.goal!, weekdaysAt: '09:00' });
    const plan = await s.designAndConfirm(id, 'q1');
    await sleep(800);
    await runNow(s, 'run-now');
    await s.waitAnswered(id, 'q1', firstRound(plan));
    await sleep(800);
    await readBack(s, 1600);
    mark('q1-read');
    await sendOutbox(s, 3);

    p.later?.();
    mark('next-day');
    const before = s.agentReplies(await s.conversation(id));
    await runNow(s, 'run-again');
    await s.waitAnswered(id, 'q2', before + firstRound(plan));
    await sleep(800);
    await s.scrollMessages(-1200, 2400);
    await sleep(1400);
    await s.scrollMessages(4000, 1500);
    mark('q2-read');

    await chatAction(s, T.schedule.button);
    const progress = page.locator('.schedule-drawer .schedule-progress');
    if (await progress.count()) {
      await progress.scrollIntoViewIfNeeded().catch(() => {});
      mark('progress');
      await sleep(5000);
    }
    await page.keyboard.press('Escape');
    await sleep(800);
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'In Settings → Tools, apply the Client Comms & Operations scenario kit on-demand.' },
      { at: 'goal', kind: 'you', say: 'Create a weekday 09:00 automation with a goal: every overdue invoice paid or scheduled.' },
      { at: 'created', kind: 'you', say: 'Create it: a conversation opens for it, and nothing runs yet.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: 'Designs the team for the message: {names}, attaching payment-followup on-demand.' },
      { at: 'run-now', kind: 'you', say: 'Run once now, to try it before its first morning.' },
      {
        at: 'q1-answering',
        kind: 'team',
        team: 'q1',
        say: 'They read the mail with Harness Relay’s mail tools and tally it against the invoices.',
      },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'One invoice paid, one client asking to pay in two parts, one with no word yet.',
      },
      { at: 'outbox', kind: 'you', say: 'Their mails wait in the outbox: you read each one, then Confirm and send it from your account.' },
      { at: 'next-day', kind: 'you', say: 'The next morning a payment and a promised date have come in. Run it again.' },
      {
        at: 'q2-answered',
        kind: 'team',
        team: 'q1',
        say: 'Bayside pays the first half, and Paper Lantern promises a date in writing: the goal is met.',
      },
      { at: 'progress', kind: 'you', say: 'The automation’s progress, run by run: the goal is reached, so the automation pauses.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '先在「設定 → 工具」一鍵按需套用「客戶溝通與營運」情境工具包。' },
      { at: 'goal', kind: 'you', say: '建立每個工作日 09:00 的自動任務，加上追蹤目標：每張逾期發票付清或約好付款日。' },
      { at: 'created', kind: 'you', say: '建立後會開一段它的對話，這時還不會執行。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '為這則訊息設計團隊：{names}，並按需掛載逾期帳款跟進技能。' },
      { at: 'run-now', kind: 'you', say: '按「立即執行一次」，在第一個早上之前先試跑。' },
      { at: 'q1-answering', kind: 'team', team: 'q1', say: '他們用 Harness Relay 的郵件工具讀信，對照發票記帳。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '一張已付款，一位客戶想分兩期，一位還沒消息。' },
      { at: 'outbox', kind: 'you', say: '他們寫的信都在待送出匣：你一封封看過，按「確認寄出」用自己的帳號寄出。' },
      { at: 'next-day', kind: 'you', say: '隔天早上，來了一筆款項和一個約好的付款日。再執行一次。' },
      { at: 'q2-answered', kind: 'team', team: 'q1', say: '海灣牙醫付了第一期，紙燈籠書店也書面約好付款日：目標達成。' },
      { at: 'progress', kind: 'you', say: '自動任務每次執行的進度：目標已達成，自動任務隨之暫停。' },
    ],
  },
};

// --- 7. Marketing, Copy & Video: browser competitor teardown + branch -----------------------------

const launchCopy: UseCase = {
  slug: 'launch-copy',
  kit: 'marketing-research',
  providers: ['cursor', 'codex'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'sidebar', offset: 0.5, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'plotline'));
    const seen: string[] = [];
    const server = createServer((req, res) => {
      const host = (req.headers.host ?? '').split(':')[0]!.replace(/\.localhost$/, '') as Competitor;
      seen.push(`${host}${req.url}`);
      if (!COMPETITORS.includes(host) || !/^\/(pricing\/?)?(\?.*)?$/.test(req.url ?? '')) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(competitorPage(lang, host));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    writeAll(cwd, launchBrief(lang, port));
    return {
      cwd,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
      notes: () => [`The stand-in web server served: ${[...new Set(seen)].join(', ') || 'nothing'}`],
    };
  },
  async setup(base) {
    await api(base, '/api/tools', { relayTools: { browser: ['cursor', 'codex'] } }, 'PUT');
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Our Studio plan launches on 1 December; LAUNCH.md says what it does and costs. With Harness Relay’s browser, Cursor and Codex read the three competitors’ pricing pages listed there, then take turns on three taglines and a 100-word launch post that say what we do that they don’t.',
      followUp: 'Now the Instagram version of the launch post: playful, under 60 words, three hashtags, for podcasters just starting out.',
    },
    'zh-TW': {
      question:
        '我們的 Studio 方案 12 月 1 日上市，LAUNCH.md 寫了它的功能和價格。請 Cursor 和 Codex 用 Harness Relay 的瀏覽器讀完裡面列的三個競品價格頁，再輪流寫出三句標語和一篇 150 字的上市貼文，說出我們有、他們沒有的地方。',
      followUp: '再寫一版 Instagram 用的上市貼文：輕鬆有趣、80 字以內、三個 hashtag，給剛開始做 podcast 的人看。',
    },
  },
  async drive(s) {
    const { page, moveClick, mark } = s;
    const T = M(s);
    const id = await startChat(s, this.text[s.lang]!.question!, { leadReview: false });
    await confirmAndWait(s, id);
    await readBack(s, 1800);
    mark('q1-read');

    const c = await s.conversation(id);
    const last = [...c.messages].reverse().find((m) => m.author.kind === 'agent' && m.status === 'done');
    if (!last) {
      s.log('WARNING: no finished reply to branch from');
      return id;
    }
    const reply = page.locator(`[id="msg-${last.id}"]`);
    await s.scrollToElement(reply, 1400, 60);
    await sleep(800);
    mark('branch');
    await moveClick(reply.getByRole('button', { name: T.message.branch, exact: true }).last(), { after: 600 });
    const dialog = page.getByRole('dialog', { name: T.branchDialog.title });
    await moveClick(dialog.locator('label.choice-card', { hasText: T.branchDialog.child }), { after: 700 });
    await moveClick(dialog.getByRole('button', { name: T.branchDialog.create, exact: true }));
    await page.waitForURL((u) => /#\/c\//.test(u.hash) && idFromUrl(u.href) !== id, { timeout: 30_000 });
    const branch = idFromUrl(page.url());
    s.log('branch', branch);
    await sleep(1800);
    mark('branched');
    const before = s.agentReplies(await s.conversation(branch));
    await s.ask(this.text[s.lang]!.followUp!, { team: true });
    mark('asked-2');
    const plan = await s.designAndConfirm(branch, 'q2', { poster: false });
    await s.waitAnswered(branch, 'q2', before + firstRound(plan));
    await sleep(800);
    await s.scrollMessages(-900, 2200);
    await sleep(1400);
    await s.scrollMessages(4000, 1500);
    mark('q2-read');
    await s.moveTo(150, 260, 900);
    mark('sidebar');
    await sleep(3000);
    return branch;
  },
  rail: {
    en: [
      {
        at: 'start',
        kind: 'you',
        say: 'Start a new conversation in plotline: the members read the brief and competitors’ pages without editing files.',
      },
      { at: 'chat-open', kind: 'you', say: 'Ask for three taglines and a launch post, from the competitors’ pricing pages.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, {rounds}, and says why.' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: 'Confirm the recommended competitor-teardown and copywriting skills on-demand alongside the team.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'They open each pricing page in Harness Relay’s own browser and read it, then write in turn.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before the browser opens a site it has not opened before: you allow it.' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: 'Three taglines and a launch post, each claim set against a competitor’s plan.' },
      { at: 'branch', kind: 'you', say: 'Branch off from the last reply: a new conversation to try another voice, this one kept.' },
      { at: 'asked-2', kind: 'you', say: 'Ask the branch for a playful Instagram version.' },
      { at: 'q2-answered', kind: 'team', team: 'q2', say: 'The Instagram post, written from what the first conversation found.' },
      { at: 'sidebar', kind: 'you', say: 'In the sidebar the branch sits under the conversation it came from.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '在 plotline 開新對話：成員只讀簡報與網頁，不修改檔案。' },
      { at: 'chat-open', kind: 'you', say: '請他們根據競品的價格頁，寫三句標語和一篇上市貼文。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，{rounds}，並說明原因。' },
      { at: 'rec-tools', kind: 'you', say: '確認團隊時一併按需套用推薦的競品拆解與文案撰寫技能。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '他們用 Harness Relay 自己的瀏覽器打開每個價格頁讀完，再輪流寫。' },
      { at: 'approval', kind: 'agent', say: '瀏覽器要開沒開過的網站之前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '三句標語和一篇上市貼文，每個賣點都對照了競品的方案。' },
      { at: 'branch', kind: 'you', say: '從最後一則回覆分出去：開一段新對話試另一種語氣，原本的保留不動。' },
      { at: 'asked-2', kind: 'you', say: '在分支裡要一版輕鬆的 Instagram 貼文。' },
      { at: 'q2-answered', kind: 'team', team: 'q2', say: 'Instagram 貼文，根據第一段對話查到的內容寫成。' },
      { at: 'sidebar', kind: 'you', say: '側邊欄裡，分支就列在它分出來的對話底下。' },
    ],
  },
};

// --- 8. Deep Research & Learning: literature review + lead review + quote jump + side follow-up ---

const literatureReview: UseCase = {
  slug: 'literature-review',
  kit: 'deep-research',
  providers: ['cursor', 'codex', 'grok'],
  approvals: 'allow',
  length: 80,
  poster: { at: 'review', offset: 2, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'four-day-week'));
    writeAll(cwd, researchBrief(lang));
    return { cwd };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Read BRIEF.md. What does the research say about four-day weeks: output, burnout and teams that serve customers every day? Have Cursor, Codex and Grok each find the trials and studies themselves, debate how strong the evidence is, and give leadership a one-page summary with a link to every source.',
      sideQuestion: 'Privately: what is the biggest methodological weakness or sample-size caveat behind this specific point?',
    },
    'zh-TW': {
      question:
        '先讀 BRIEF.md。關於四天工作週的產出、過勞，以及每天服務客戶的團隊，研究怎麼說？請 Cursor、Codex 和 Grok 各自找試行計畫和研究，辯論證據有多可靠，再給主管一頁摘要，每個來源都附上連結。',
      sideQuestion: '私下請教：關於這一段論點，背後最主要的研究方法限制或樣本數盲點是什麼？請簡短整理給我。',
    },
  },
  async drive(s) {
    const { moveClick, mark } = s;
    const id = await startChat(s, this.text[s.lang]!.question!, { leadReview: true });
    await confirmAndWait(s, id);
    await readBack(s, 2200);
    mark('q1-read');
    const review = await showReview(s);
    const link = review?.locator('.review-reply-link').first();
    if (link && (await link.count())) {
      await link.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(600);
      mark('jump');
      await moveClick(link, { after: 1200 });
      await sleep(2600);
    }
    await askSelectionSideFollowUp(s, id, this.text[s.lang]!.sideQuestion!, 'side-selection');
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation and turn on the lead member’s review under More settings.' },
      { at: 'chat-open', kind: 'you', say: 'Ask what the research says about four-day weeks, with a link to every source.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, {rounds}, and says why.' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: 'Confirm the recommended evidence-synthesis and decision-brief skills on-demand.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Each searches the web and reads the studies, then answers the others’ points.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command read-only does not cover by itself: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'A one-page executive summary weighing the trial evidence across output, burnout and support teams, with source links.',
      },
      {
        at: 'review',
        kind: 'lead',
        team: 'q1',
        say: 'Reviews the replies and flags claims, numbers or disagreements to double-check before sharing.',
      },
      { at: 'jump', kind: 'you', say: 'Click a point of the review: the reply opens at the words it quotes, marked.' },
      {
        at: 'side-selection',
        kind: 'you',
        say: 'Highlight a passage to ask @{side-selection:agent} privately in a side panel; the passage stays highlighted.',
      },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '開新對話，在「更多設定」打開首席成員審閱。' },
      { at: 'chat-open', kind: 'you', say: '提問：四天工作週的研究怎麼說？每個來源都要附連結。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，{rounds}，並說明原因。' },
      { at: 'rec-tools', kind: 'you', say: '確認團隊時一併按需套用推薦的文獻綜整與引用方法審查技能。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '每位上網搜尋、讀研究，再回應其他人的論點。' },
      { at: 'approval', kind: 'agent', say: '要執行唯讀權限本身不涵蓋的指令前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: '交出附來源連結的一頁主管摘要，權衡產出、倦怠與客服團隊的研究證據。',
      },
      { at: 'review', kind: 'lead', team: 'q1', say: '首席成員審閱回覆，標出分享前要再核實的數字或分歧。' },
      { at: 'jump', kind: 'you', say: '點審閱裡的一點：回覆隨即捲到它引用的文字，並標示出來。' },
      { at: 'side-selection', kind: 'you', say: '選取一段文字私下追問 @{side-selection:agent}，追問結束後該段文字會留有標記。' },
    ],
  },
};

// --- 9. HR & Recruiting: structured hiring rubric & candidate calibration (asks user) -------------

const hiringRubric: UseCase = {
  slug: 'hiring-rubric',
  kit: 'hr-recruiting',
  providers: ['cursor', 'codex', 'antigravity'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'asked-user', offset: 1.5, fallback: 'files' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'loomwork-hiring'));
    writeAll(cwd, hiringRole(lang));
    return { cwd, attach: uploads(cwd, candidatePackets(lang)) };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Attached are anonymized panel notes for three Staff Product Engineer finalists; ROLE-SPEC.md lists the role bar and our two competing Q1–Q2 priorities. Build a structured 1–4 hiring rubric and write a calibrated DECISION-PACKET.md as a relay: Cursor extracts observable evidence per candidate without pedigree bias; Codex scores and calibrates trade-offs against ROLE-SPEC.md; Antigravity checks for bias or missing signals and writes DECISION-PACKET.md with targeted reference questions. Before anyone scores the candidates, ask me which Q1–Q2 priority matters most.',
      answer:
        'Enterprise readiness first: four signed pilots worth $420K ARR are blocked on multi-tenant RBAC and SOC 2 audit logs by June.',
    },
    'zh-TW': {
      question:
        '附件是三位資深主任產品工程師決選候選人的匿名面試紀錄，ROLE-SPEC.md 列了職缺標準與兩個互相競爭的 Q1–Q2 優先目標。請用接力建立 1–4 分結構化面試評分表並寫成 DECISION-PACKET.md：Cursor 整理每位候選人的可觀察證據、排除印象偏誤；Codex 依 ROLE-SPEC.md 評分並校準取捨；Antigravity 檢查偏誤或遺漏訊號，並寫出含背景查核追問題的 DECISION-PACKET.md。開始評分前，先問我哪一個 Q1–Q2 目標最優先。',
      answer: '企業客戶就緒優先：我們有 4 家總計 42 萬美元 ARR 的試用客戶，都在等 6 月前完成多租戶 RBAC 與 SOC 2 稽核日誌才能正式簽約。',
    },
  },
  async drive(s, p) {
    const { mark } = s;
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false, files: p.attach });
    await confirmAndWait(s, id, { replies: allOf, answer: this.text[s.lang]!.answer, previewSkill: true });
    await readBack(s, 1800);
    mark('q1-read');
    const packet = changedFile(await s.conversation(id), /DECISION-PACKET\.md$/i) ?? 'DECISION-PACKET.md';
    mark('files', { file: packet });
    await openFile(s, packet.split('/'), 2800);
    await readMarkdown(s, 75);
    await sleep(2200);
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation with Allow file changes, so the team can write the decision packet.' },
      {
        at: 'attached',
        kind: 'you',
        say: 'Attach the three anonymized candidate packets and ask for a calibrated rubric and DECISION-PACKET.md.',
      },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, in relay, and says why.' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: 'Preview the recommended interview-rubric skill right from the card and confirm to install it on-demand.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor extracts observable evidence from each panel packet before scoring begins.',
      },
      { at: 'asked-user', kind: 'agent', say: 'Stops to ask which Q1–Q2 priority comes first, as you requested.' },
      { at: 'answered-user', kind: 'you', say: 'Answer in the message box: enterprise readiness first, with the $420K ARR deadline.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Scores all three finalists against your priority, flags risks and drafts targeted reference checks.',
      },
      { at: 'files', kind: 'you', say: 'Open DECISION-PACKET.md in Files, rendered as the hiring panel will read it.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '開新對話，權限選「允許修改檔案」，讓團隊寫出評核報告。' },
      { at: 'attached', kind: 'you', say: '附上三份匿名候選人面試紀錄，請團隊建立結構化評分表與 DECISION-PACKET.md。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行，並說明原因。' },
      { at: 'rec-tools', kind: 'you', say: '在團隊計畫的推薦工具區塊預覽「面試評分表」技能的 SKILL.md，確認時按需套用。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: 'Cursor 讀取職缺規格與技能後，評分前先釐清兩個互相競爭的季度目標。' },
      { at: 'asked-user', kind: 'agent', say: '依你的要求在評分前停下來問你：哪一個季度目標最優先。' },
      { at: 'answered-user', kind: 'you', say: '在訊息框回答：企業客戶就緒優先，4 筆共 42 萬美元 ARR 訂單等著簽約。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '依你的優先順序校準三位候選人分數、點出風險，並列出背景查核追問題。' },
      { at: 'files', kind: 'you', say: '在「檔案」打開 DECISION-PACKET.md，檢視面試官會議可直接使用的評核包。' },
    ],
  },
};

// --- 10. Game Dev & 3D Modeling: 3-way parallel worktrees + diff + apply + live App Preview -------

const tuneAGame: UseCase = {
  slug: 'tune-a-game',
  kit: 'game-dev',
  providers: ['antigravity', 'codex', 'cursor'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'preview', offset: 1.5, fallback: 'diff' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'starlight-runner'));
    starlightGame(cwd, lang);
    return { cwd };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Read DESIGN.md. index.html is our single-file HTML5 Canvas arcade game with three bugs: frame-rate dependent physics, particle GC/shadowBlur frame drops, and an oversized asteroid hitbox. Have Antigravity, Codex and Cursor each fix and optimize index.html in parallel, each in the git worktree Harness Relay gives it, adding a live FPS and frame-time HUD while keeping it zero-dependency.',
    },
    'zh-TW': {
      question:
        '先讀 DESIGN.md。index.html 是我們的單檔 HTML5 Canvas 太空閃避小遊戲，目前有三個問題：幀率綁定物理、粒子 GC 與 shadowBlur 掉幀，以及過大的隕石判定框。請 Antigravity、Codex 和 Cursor 平行修正並優化 index.html，每位在 Harness Relay 給它的 git worktree 裡實作，加上即時 FPS 與單幀耗時 HUD 並維持零外部依賴。',
    },
  },
  async drive(s) {
    const { page, moveClick, mark } = s;
    const T = M(s);
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false });
    await confirmAndWait(s, id);
    await readBack(s, 1600);
    mark('q1-read');

    const c = await s.conversation(id);
    const cards = changeCards(c);
    const best = [...cards].sort((a, b) => a.lines - b.lines)[0];
    if (best) {
      const card: Locator = page.locator(`[id="msg-${best.m.id}"] .changes-card`).last();
      const target = (await card.count()) ? card : page.locator('.changes-card').nth(cards.indexOf(best));
      await s.scrollToElement(target, 1600, 160);
      await sleep(1000);
      mark('diff', { agent: best.m.agentName, provider: best.m.provider, lines: best.lines });
      await moveClick(target.getByRole('button', { name: T.changes.turnDiff }), { after: 1200 });
      await openDiffFiles(s, /index\.html$/i);
      await sleep(2800);
      await page.keyboard.press('Escape');
      await sleep(800);
      mark('apply', { agent: best.m.agentName, provider: best.m.provider });
      await moveClick(target.getByRole('button', { name: T.changes.apply }), { after: 1400 });
      await page
        .locator('.changes-card')
        .filter({ hasText: T.changes.stale })
        .first()
        .waitFor({ timeout: 20_000 })
        .catch(() => {});
      await sleep(1400);
    }

    await expandQuestionUsage(s);

    // Open the applied index.html in App Preview so the viewer sees the optimized game running live!
    const panel = page.locator('.app-preview').first();
    if (!(await panel.isVisible().catch(() => false))) {
      await chatAction(s, T.chat.files);
      await page.waitForSelector('.file-browser');
      const openBtn = page.getByRole('button', { name: T.appPreview.openFolder, exact: true }).first();
      if (await openBtn.count()) await moveClick(openBtn, { after: 1200 });
    }
    if (
      await panel
        .locator('iframe')
        .waitFor({ timeout: 20_000 })
        .then(
          () => true,
          () => false,
        )
    ) {
      mark('preview');
      await sleep(3200);
    }
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation in starlight-runner with Allow file changes.' },
      {
        at: 'chat-open',
        kind: 'you',
        say: 'Ask all three members to fix the physics, particle lag and hitboxes in parallel worktrees.',
      },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, each on its own, and says why.' },
      {
        at: 'rec-tools',
        kind: 'you',
        say: 'Confirm the recommended Game Dev & 3D Modeling performance-profiling skills on-demand.',
      },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Each optimizes index.html in its own git worktree without colliding with the others.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: 'Three independent fixes side by side, each listing its changed lines.' },
      { at: 'diff', kind: 'you', say: 'Open the cleanest fix’s diff, @{diff:agent}’s.' },
      { at: 'apply', kind: 'you', say: 'Apply it to the folder, uncommitted; the other cards mark themselves stale.' },
      { at: 'usage', kind: 'you', say: 'Expand Question usage to compare input and output tokens across team planning and each member.' },
      { at: 'preview', kind: 'you', say: 'Open the applied game in App Preview to watch the smooth HUD and physics live.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '在 starlight-runner 開新對話，權限選「允許修改檔案」。' },
      { at: 'chat-open', kind: 'you', say: '請三位在各自的 git worktree 平行修正物理、粒子掉幀與判定框問題。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，各自處理，並說明原因。' },
      { at: 'rec-tools', kind: 'you', say: '確認團隊時一併按需套用推薦的「遊戲開發與 3D 建模」效能分析技能。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '每位在獨立的 git worktree 裡重寫 index.html，彼此互不覆蓋。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '三種優化實作並排呈現，各自列出改動行數。' },
      { at: 'diff', kind: 'you', say: '打開改動最精簡的修法：@{diff:agent} 的差異。' },
      { at: 'apply', kind: 'you', say: '套用到資料夾，不會自動 commit；其餘結果隨即標記已套用其中一份。' },
      { at: 'usage', kind: 'you', say: '展開「問題用量明細」，比較組隊規劃與每位成員的輸入與輸出 token 用量。' },
      { at: 'preview', kind: 'you', say: '在「應用程式預覽」直接開啟套用後的遊戲，即時檢視流暢度與 HUD。' },
    ],
  },
};

// --- 11. Hardware Design & Embedded: PCB/BOM/Gerber audit + SHA-256 pinned sandboxed script -------

const reviewPcbBom: UseCase = {
  slug: 'review-pcb-bom',
  kit: 'hardware-design',
  providers: ['cursor', 'codex', 'grok'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'fixed-command', offset: 1.0, fallback: 'files' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'sensor-node-rev2'));
    sensorBoard(cwd, lang);
    return { cwd };
  },
  start: SETTINGS_TOOLS,
  text: {
    en: {
      question:
        'Read README.md before we send 20 FieldSense Rev 2 boards to fab. As a relay: Cursor audits schematic-netlist.md for USB-C, power-tree, ESP32-S3 reset/strapping and I2C electrical blockers; Codex inspects bom.csv and fab/ (you can inspect .relay-scripts/check-bom-gerber.mjs or verify directly) to catch duplicate designators, missing MPNs, quantity mismatches and missing Gerber/Excellon drill layers; Grok reviews firmware-bringup.md and compiles a severity-ranked REV2-REVIEW.md pre-fab sign-off checklist.',
    },
    'zh-TW': {
      question:
        '送 20 片 FieldSense Rev 2 原型板打樣貼片前，請先讀 README.md 並用接力做量產前審查：Cursor 審查 schematic-netlist.md 的 USB-C、電源樹、ESP32-S3 重置/啟動腳位與 I2C 電氣阻斷問題；Codex 檢查 bom.csv 與 fab/（可對照 .relay-scripts/check-bom-gerber.mjs 或直接驗證）揪出重複位號、缺漏 MPN、數量不符與缺少的鑽孔層；Grok 檢視 firmware-bringup.md 並整理成依嚴重度排序的 REV2-REVIEW.md 打樣簽核清單。',
    },
  },
  async drive(s, p) {
    const { mark } = s;
    await applyScenarioKit(s, 'hardware-design', {
      previewSkill: 'bom-gerber-fab-check',
      showScriptTab: true,
      saveFixedCommandIn: p.cwd,
      after: 'new-chat',
    });
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false });
    await confirmAndWait(s, id, { replies: allOf });
    await readBack(s, 1800);
    mark('q1-read');
    const reviewDoc = changedFile(await s.conversation(id), /REV2-REVIEW\.md$/i) ?? 'REV2-REVIEW.md';
    mark('files', { file: reviewDoc });
    await openFile(s, reviewDoc.split('/'), 2800);
    await readMarkdown(s, 75);
    await sleep(2200);
    return id;
  },
  rail: {
    en: [
      {
        at: 'start',
        kind: 'you',
        say: 'Open Settings → Tools → Recommended scenario kits and pick Hardware Design & Embedded.',
      },
      {
        at: 'fixed-command',
        kind: 'you',
        say: 'Open bom-gerber-fab-check → Sandboxed script and save check-bom-gerber as a SHA-256 locked fixed command.',
      },
      { at: 'kit-applied', kind: 'you', say: 'Apply Hardware Design & Embedded on-demand, then start a new chat in sensor-node-rev2.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, in relay, attaching the hardware review skills on-demand.' },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor audits the schematic, Codex checks bom.csv and fab/, and Grok compiles REV2-REVIEW.md.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Catches shorted USB-C CC pins, missing EN/I2C pull-ups, duplicate C4, TBD MPN, Qty mismatch and missing drill file.',
      },
      { at: 'files', kind: 'you', say: 'Open REV2-REVIEW.md in Files: every pre-fab blocker ranked by severity.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '打開「設定 → 工具 → 推薦情境工具包」，選擇「硬體設計與嵌入式系統」。' },
      {
        at: 'fixed-command',
        kind: 'you',
        say: '打開 bom-gerber-fab-check 的「沙盒驗證腳本」分頁，將 check-bom-gerber 存為 SHA-256 鎖定的固定指令。',
      },
      { at: 'kit-applied', kind: 'you', say: '一鍵按需套用整套硬體設計工具包，再回到 sensor-node-rev2 開新對話。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行，自動按需掛載硬體與嵌入式技能。' },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Cursor 審查線路與電源樹，Codex 稽核 bom.csv 與 fab/，Grok 整合 REV2-REVIEW.md。',
      },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: '一次抓出 USB-C CC 短接、缺少 EN/I2C 上拉電阻、重複位號 C4、TBD 料號、數量不符與漏附鑽孔檔。',
      },
      { at: 'files', kind: 'you', say: '在「檔案」打開 REV2-REVIEW.md，逐項檢視依嚴重度排序的打樣前阻斷問題。' },
    ],
  },
};

// --- 12. Finance & Legal Review (local model): redline a contract on your own model server --------

export const ENDPOINT = {
  id: 'homelab',
  model: () => process.env.USE_CASES_ENDPOINT_MODEL || 'qwen4-35b-a3b-nvfp4',
  member: () => `homelab/${ENDPOINT.model()}`,
};

const contractReview: UseCase = {
  slug: 'contract-review',
  kit: 'finance-legal',
  providers: ['claude', 'codex', 'grok'],
  alone: 'Grok’s own config.toml holds the endpoint’s model while it runs',
  approvals: 'allow',
  length: 85,
  poster: { at: 'redline', offset: 4.5, fallback: 'q1-answered' },
  async prepare(lang, root) {
    if (!process.env.USE_CASES_ENDPOINT_URL)
      throw new Error('contract-review runs on your own model server: set USE_CASES_ENDPOINT_URL (and _MODEL, _KEY)');
    const cwd = fresh(join(root, 'vendor-contract'));
    vendorContract(cwd, lang);
    return { cwd };
  },
  async setup(base, _p, lang) {
    await api(
      base,
      `/api/backends/endpoints/${ENDPOINT.id}`,
      {
        name: lang === 'en' ? 'Homelab vLLM' : '自家 vLLM',
        baseUrl: process.env.USE_CASES_ENDPOINT_URL,
        models: [ENDPOINT.model()],
        ...(process.env.USE_CASES_ENDPOINT_KEY ? { apiKey: process.env.USE_CASES_ENDPOINT_KEY } : {}),
      },
      'PUT',
    );
    for (const p of this.providers)
      await api(base, `/api/settings/providers/${p}/accounts/default`, { defaultModel: ENDPOINT.member() }, 'PUT');
    await api(base, '/api/settings', { lead: { provider: 'claude', model: ENDPOINT.member() } }, 'PUT');
  },
  start: { hash: '#/settings/backends', ready: '#settings-lead' },
  text: {
    en: {
      question: `Redline contract.md against our playbook.md, as a relay: Claude Code edits each clause that departs from the playbook, right in contract.md; Codex checks every edit against the playbook and the original wording; Grok writes REDLINE-MEMO.md: each change, the rule behind it, and what to tell the vendor. The contract is confidential: every member runs on ${ENDPOINT.member()}, our own vLLM server.`,
    },
    'zh-TW': {
      question: `依我們的 playbook.md 修訂 contract.md，用接力的方式：Claude Code 直接在 contract.md 裡改掉每一條偏離準則的條款；Codex 對照準則和原文檢查每一處修改；Grok 寫 REDLINE-MEMO.md：每處修改、依據的準則，以及要怎麼跟廠商說。合約是機密：每位成員都用我們自己的 vLLM 伺服器上的 ${ENDPOINT.member()}。`,
    },
  },
  async drive(s) {
    const { page, moveClick, mark } = s;
    const T = M(s);
    await page.locator('#settings-backends').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await s.moveTo(700, 420, 300);
    await sleep(1200);
    const endpoints = page.locator('#settings-backends details.backend-endpoints');
    await unfold(s, endpoints);
    await endpoints.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await sleep(2500);
    const lead = page.locator('#settings-lead');
    if (await lead.count()) {
      await lead.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      mark('lead-model');
      await sleep(2400);
    }
    const toolsTab = page.locator('.settings-categories a[href="#/settings/apps"]').first();
    await toolsTab.scrollIntoViewIfNeeded().catch(() => {});
    await moveClick(toolsTab, { after: 900 });
    await applyScenarioKit(s, 'finance-legal', { previewSkill: 'contract-redline', after: 'new-chat' });
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false });
    const expected = this.providers;
    await confirmAndWait(s, id, {
      replies: allOf,
      async adjust(plan) {
        const members = plan.agents ?? [];
        if (members.length !== expected.length || members.some((a) => a.model && a.model !== ENDPOINT.member()))
          throw new Error('The contract needs three members on the configured private endpoint');
        if (members.every((a, i) => a.provider === expected[i])) return false;
        await moveClick(page.locator('.plan-confirm').getByRole('button', { name: T.plan.adjust }));
        const drawer = page.getByRole('dialog', { name: T.chat.teamSettings });
        for (const [i, provider] of expected.entries()) {
          if (members[i]!.provider !== provider)
            await moveClick(drawer.locator('.agent-card').nth(i).getByRole('radio', { name: PROVIDER_LABEL[provider], exact: true }));
        }
        await moveClick(drawer.getByRole('button', { name: T.common.save, exact: true }));
        await drawer.waitFor({ state: 'hidden' });
        return true;
      },
    });
    await readBack(s, 1800);
    mark('q1-read');
    await showDiff(s, id, /contract\.md$/i, 'redline');
    const memo = changedFile(await s.conversation(id), /REDLINE-MEMO\.md$/i);
    if (memo) {
      mark('files', { file: memo });
      await openFile(s, memo.split('/'), 3000);
      await readMarkdown(s, 70);
      await sleep(2000);
    }
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Settings → Model connections: your own vLLM server, serving Qwen4 35B-A3B.' },
      { at: 'lead-model', kind: 'you', say: 'The lead member runs on it too, as every member’s default model does.' },
      {
        at: 'kit-applied',
        kind: 'you',
        say: 'Open Settings → Tools, preview contract-redline, and apply Finance & Legal Review on-demand.',
      },
      {
        at: 'chat-open',
        kind: 'you',
        say: 'In vendor-contract, with Allow file changes: ask for a redline of the vendor’s draft against your playbook.',
      },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, in relay, each on your server, and says why.' },
      {
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'One edits the clauses, one checks each edit, one writes the memo for the vendor.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Every clause departure from the playbook is redlined in contract.md, verified, and documented in REDLINE-MEMO.md.',
      },
      {
        at: 'redline',
        kind: 'you',
        say: 'Open @{redline:agent}’s diff of contract.md to compare the original and revised wording clause by clause.',
      },
      { at: 'files', kind: 'you', say: 'Open REDLINE-MEMO.md in Files: each change, its rule, and what to tell the vendor.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '設定 → 模型連線：你自己的 vLLM 伺服器，跑的是 Qwen4 35B-A3B。' },
      { at: 'lead-model', kind: 'you', say: '首席成員也用它，每位成員的預設模型也是它。' },
      {
        at: 'kit-applied',
        kind: 'you',
        say: '切換到「設定 → 工具」，預覽 contract-redline 技能並按需套用「財務對帳與法務審閱」工具包。',
      },
      { at: 'chat-open', kind: 'you', say: '在 vendor-contract 開新對話、權限選「允許修改檔案」：請他們依你的審閱準則修訂廠商的草稿。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行、都用你的伺服器，並說明原因。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '一位改條款、一位檢查每處修改、一位寫給廠商的說明。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: '所有偏離準則的條款都在 contract.md 逐條修訂並通過核對，備忘錄完整記錄依據與對廠商說明。',
      },
      { at: 'redline', kind: 'you', say: '打開 @{redline:agent} 改 contract.md 的差異：逐條的修訂紀錄。' },
      { at: 'files', kind: 'you', say: '在「檔案」打開 REDLINE-MEMO.md：每處修改、依據的準則，以及要跟廠商說什麼。' },
    ],
  },
};

export const USE_CASES: readonly UseCase[] = [
  shipAProject,
  prototypeAScreen,
  diagnoseMetrics,
  investmentMemo,
  reconcile,
  collectPayments,
  launchCopy,
  literatureReview,
  hiringRubric,
  tuneAGame,
  reviewPcbBom,
  contractReview,
];

export function useCase(slug: string): UseCase {
  const found = USE_CASES.find((u) => u.slug === slug);
  if (!found) throw new Error(`No use case ${slug}: one of ${USE_CASES.map((u) => u.slug).join(', ')}`);
  return found;
}

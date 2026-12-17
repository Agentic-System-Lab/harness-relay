/**
 * The twelve use cases the website shows (`site/use-cases/`), one for each kind of work, each recorded by
 * `npm run use-cases` with the real CLIs: what each one sets up, types and clicks, in both languages, and
 * the chapters of its rail. Every recording starts on a fresh server and in a fresh working directory
 * (`workspaces.ts`).
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { chromium, type Locator } from 'playwright-core';
import type { ChatMessage, Conversation, ConversationSummary, Permission, Provider, TaskBoard, TeamPlan } from '../../../src/shared/types';
import { PROVIDER_LABEL } from '../../../src/shared/types';
import { FLOW_STEPS } from '../../../src/web/flows';
import type { ChapterSpec } from '../chapters';
import type { DemoLang } from '../common';
import { UI, api, firstRound, scrollCodeTo, sleep, type ApprovalPolicy, type Session } from '../recorder';
import {
  CALL_TITLE,
  COMPETITORS,
  ME,
  NEW_STRINGS,
  REP,
  SCREEN,
  addReminderStrings,
  bakeryBooks,
  bakeryNotes,
  billSplit,
  checkoutAlert,
  checkoutService,
  competitorPage,
  fernwayStrings,
  interviews,
  invoices,
  launchBrief,
  productNotes,
  prototypeBrief,
  releaseProject,
  renewalCalendar,
  renewalCall,
  renewalMailbox,
  renewals,
  researchBrief,
  signupScreens,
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
  /** The CLIs its question names or its team needs. */
  providers: readonly Provider[];
  approvals: ApprovalPolicy;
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
  // The file permission (Approve for me by default; omit `permission` to keep it) and lead review are
  // under More settings, folded: opened when changing either, then folded again, its line saying what is
  // set. The team waits to be confirmed (the recorder's browser keeps that choice), and lead review is
  // off in every new chat.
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

/** Confirms the lead agent's team and waits for its answers (`replies` from its plan). */
async function confirmAndWait(
  s: Session,
  id: string,
  o: { replies?: (plan: TeamPlan | undefined) => number; answer?: string; adjust?: (plan: TeamPlan) => Promise<boolean> } = {},
): Promise<TeamPlan | undefined> {
  const plan = await s.designAndConfirm(id, 'q1', { adjust: o.adjust });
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
    /** When something happens: an event about to begin (this many minutes before, its title with these words), or a file changing. */
    calendar?: { minutes: number; title: string };
    file?: string;
    /** No set times: only Run once now and its webhook start it. */
    noSetTimes?: boolean;
    webhook?: boolean;
    newChat?: boolean;
    /** Ask, rather than refuse, what an agent wants beyond its permission in the runs it starts (someone is watching this one). */
    askUnwatched?: boolean;
    permission?: Permission;
  },
): Promise<string> {
  const { page, moveClick, mark, typeSlow } = s;
  const T = M(s);
  const f = T.schedule.flow;
  await s.moveTo(700, 420, 300);
  await sleep(1000);
  // New automation, under the ▾ menu beside New chat. Its team waits to be confirmed (the recorder's browser keeps that
  // choice), without lead review (off in every new one: the automations' runs are read when they come).
  await moveClick('.sidebar .new-more', { after: 300 });
  await moveClick(page.getByRole('menuitem', { name: T.sidebar.newSchedule }), { after: 900 });
  const form = page.locator('.new-chat-page .schedule-form');
  await form.waitFor();
  await sleep(1200);
  // The page's main button: Next, then Create on the last step.
  const next = async (step: number) => {
    await moveClick(page.locator('.start-bar .primary'), { after: 900 });
    await form.locator('.flow-counter', { hasText: T.flow.counter(step, FLOW_STEPS) }).waitFor();
    await sleep(600);
  };
  /** One of the step's choices (When it runs), by its title. */
  const choice = (label: string) =>
    form.locator('label.flow-choice').filter({ has: page.locator('strong', { hasText: new RegExp(`^${re(label)}$`) }) });

  // 1. What the team is sent, and the goal to track under the step's More settings.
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

  // 2. When it runs.
  if (o.weekdaysAt) {
    await moveClick(choice(f.choices.weekly.label), { after: 600 });
    // Monday to Friday, by each day's name (the picker starts on Monday, and may start with some days on).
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
  if (o.calendar || o.file) {
    const w = T.schedule.watch;
    await moveClick(choice(f.choices.event.label), { after: 600 });
    const trigger = form.locator('.schedule-trigger').first();
    const source = trigger.locator('.schedule-trigger-head select');
    await moveClick(source, { after: 300 });
    await source.selectOption(o.calendar ? 'calendar' : 'file');
    await sleep(900);
    const field = (label: string) => trigger.locator('label.field', { has: page.getByText(label, { exact: true }) }).locator('input');
    if (o.calendar) {
      // The calendar from Settings is picked by itself, the only one there.
      const minutes = field(w.minutes);
      await moveClick(minutes, { after: 200 });
      await minutes.fill(String(o.calendar.minutes));
      await sleep(600);
      await moveClick(field(w.title), { after: 200 });
      await typeSlow(o.calendar.title, 60);
    } else {
      await moveClick(field(w.pattern), { after: 200 });
      await typeSlow(o.file!, 60);
    }
    await sleep(1500);
    mark('when', { repeat: 'event', source: o.calendar ? 'calendar' : 'file' });
  }
  if (o.noSetTimes) {
    await unfold(s, form.locator('details.flow-more').first());
    await moveClick(form.getByRole('radio', { name: T.schedule.kinds.manual, exact: true }), { after: 1200 });
    mark('when', { repeat: 'manual' });
  }
  await s.dryShot('when');
  await next(3);

  // 3. The summary to confirm; the chat's settings and how it runs under its More settings.
  await sleep(1200);
  const more = form.locator('details.chat-options');
  if (o.permission || o.webhook || o.newChat || o.askUnwatched) await unfold(s, more);
  if (o.permission) {
    await moveClick(more.getByRole('button', { name: T.permissions[o.permission].label, exact: true }), { after: 900 });
    mark('permission', { permission: o.permission });
  }
  if (o.webhook) {
    await moveClick(more.locator('label.check-row', { hasText: T.newSchedule.withHook }).locator('input'), { after: 700 });
    mark('webhook-on');
  }
  if (o.newChat) {
    await moveClick(more.locator('label.check-row', { hasText: T.schedule.newChat }).locator('input'), { after: 900 });
    mark('new-chat-each');
  }
  if (o.askUnwatched) {
    // The automation's own, after the team's (in Chinese both are named alike).
    const approvals = more.getByRole('radiogroup', { name: T.schedule.approvals, exact: true }).last();
    await moveClick(approvals.getByRole('radio', { name: T.schedule.approvalsAsk, exact: true }), { after: 900 });
    mark('ask-unwatched');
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

/** Opens the automation's drawer and clicks Check now (an automation that waits for something), then closes it once checked. */
async function checkNow(s: Session, mark: string): Promise<void> {
  const { page, moveClick } = s;
  const T = M(s);
  await chatAction(s, T.schedule.button);
  await page.waitForSelector('.schedule-drawer');
  await sleep(1200);
  s.mark(mark);
  const button = page.locator('.schedule-drawer').getByRole('button', { name: T.schedule.watch.checkNow, exact: true });
  await moveClick(button, { after: 600 });
  // Checked once the button takes a click again.
  for (let i = 0; i < 60 && !(await button.isEnabled().catch(() => true)); i++) await sleep(500);
  await sleep(2500);
  await page.keyboard.press('Escape');
  await sleep(600);
}

/** Waits until the conversation's team is at work (an automation's run, started by a check). */
async function waitRunning(s: Session, id: string, limitMs = 120_000): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    if ((await s.summary(id))?.running) return true;
    await sleep(500);
  }
  s.log(`WARNING: ${id} did not start in ${limitMs / 1000} s`);
  return false;
}

/** Waits for a conversation that was not there before (one an automation's run opened); its id. */
async function waitNewChat(s: Session, before: Set<string>, limitMs = 60_000): Promise<string> {
  const until = Date.now() + limitMs;
  while (Date.now() < until) {
    const fresh = (await api<ConversationSummary[]>(s.base, '/api/conversations')).find((c) => !before.has(c.id));
    if (fresh) return fresh.id;
    await sleep(500);
  }
  throw new Error(`No new chat opened in ${limitMs / 1000} s`);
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
      // Pick a tidy phrase inside this paragraph (about 20–36 characters, ending on a word boundary for Latin text).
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
  // Keep the highlighted passage visible for a moment after closing the panel.
  await sleep(1800);
  return true;
}

// --- 1. Software engineer: fix a bug three ways ---------------------------------------------------

const fixABug: UseCase = {
  slug: 'fix-a-bug',
  providers: ['claude', 'codex', 'grok'],
  approvals: 'allow',
  length: 80,
  poster: { at: 'diff', offset: 2.4, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'bill-split'));
    billSplit(cwd);
    return { cwd };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'The tests fail: splitBill gains or loses a cent when the bill doesn’t divide evenly. Have Claude Code, Codex and Grok each fix it in parallel, each in the git worktree Harness Relay gives it, and run npm test there.',
    },
    'zh-TW': {
      question:
        '測試沒過：帳單無法整除時，splitBill 會多算或少算一分錢。請 Claude Code、Codex 和 Grok 平行修好它，每位在 Harness Relay 給它的 git worktree 裡修，並在那裡跑 npm test。',
    },
  },
  async drive(s) {
    const { page, moveClick, mark } = s;
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false });
    await confirmAndWait(s, id);
    await readBack(s, 1600);
    mark('q1-read');

    // The smallest change that the team made: its diff, then into the working directory.
    const c = await s.conversation(id);
    const cards = changeCards(c);
    const best = [...cards].sort((a, b) => a.lines - b.lines)[0];
    if (!best) {
      s.log('WARNING: no reply changed a file');
      return id;
    }
    const card: Locator = page.locator(`[id="msg-${best.m.id}"] .changes-card`).last();
    const target = (await card.count()) ? card : page.locator('.changes-card').nth(cards.indexOf(best));
    await s.scrollToElement(target, 1600, 160);
    await sleep(1200);
    mark('diff', { agent: best.m.agentName, provider: best.m.provider, lines: best.lines });
    await moveClick(target.getByRole('button', { name: M(s).changes.turnDiff }), { after: 1200 });
    await openDiffFiles(s);
    await sleep(3200);
    await page.keyboard.press('Escape');
    await sleep(900);
    mark('apply', { agent: best.m.agentName, provider: best.m.provider });
    await moveClick(target.getByRole('button', { name: M(s).changes.apply }), { after: 1500 });
    await page
      .locator('.changes-card')
      .filter({ hasText: M(s).changes.stale })
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => {});
    await sleep(1800);
    await expandQuestionUsage(s);
    return id;
  },
  rail: {
    en: [
      {
        at: 'start',
        kind: 'you',
        say: 'Start a new conversation in bill-split with Allow file changes, so the members may change files and run its tests.',
      },
      {
        at: 'chat-open',
        kind: 'you',
        say: 'Ask: the tests fail, splitBill gains or loses a cent. Have all three fix it in parallel, each in its own worktree.',
      },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, each on its own, and says why.' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: 'Each fixes it in a git worktree of its own, then runs npm test there.' },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: 'Three fixes side by side, each with the files it changed.' },
      { at: 'diff', kind: 'you', say: 'Open the smallest fix’s diff, @{diff:agent}’s.' },
      {
        at: 'apply',
        kind: 'you',
        say: 'Apply it to the folder, uncommitted; the other results’ cards then say one of them was applied.',
      },
      { at: 'usage', kind: 'you', say: 'Expand Question usage to compare tokens and cost across planning and each member.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '在 bill-split 開新對話，權限選「允許修改檔案」，成員才能改檔案、跑測試。' },
      { at: 'chat-open', kind: 'you', say: '提問：測試沒過，splitBill 會多算或少算一分錢。請三位平行修好，每位在自己的 worktree 裡。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，各自處理，並說明原因。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '每位在自己的 git worktree 裡修正，再在那裡跑 npm test。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '三種修法並排，各自列出改了哪些檔案。' },
      { at: 'diff', kind: 'you', say: '打開改動最小的修法：@{diff:agent} 的差異。' },
      { at: 'apply', kind: 'you', say: '套用到資料夾，不會自動 commit；其他結果的卡片隨即註明已套用其中一份。' },
      { at: 'usage', kind: 'you', say: '展開「問題用量明細」，比較組隊與每位成員的 token 和費用。' },
    ],
  },
};

// --- 2. Product & engineering leads: split a release into a multi-task project --------------------

const PROJECT_NAME: Record<DemoLang, string> = {
  en: 'Pulse v2 launch',
  'zh-TW': 'Pulse v2 上線準備',
};

const shipAProject: UseCase = {
  slug: 'ship-a-project',
  providers: ['claude', 'codex', 'grok'],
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
        'Prepare the Pulse v2 launch in this folder based on SPEC.md. Split this into three tasks with dependencies: (1) "Build changelog and notes" writes RELEASE-NOTES.md from SPEC.md and sends the key highlights to the launch page task; (2) "Draft customer FAQ" writes FAQ.md covering pricing, migration and limits and sends the top 3 questions to the launch page task; (3) "Assemble launch page" (depends on both) builds launch.html combining the highlights and FAQ into a clean one-page announcement. Use Claude Code, Codex and Grok across the tasks.',
    },
    'zh-TW': {
      message:
        '依這個資料夾的 SPEC.md 準備 Pulse v2 上線。請拆成三個有相依關係的任務：（1）「撰寫更新說明」依 SPEC.md 寫出 RELEASE-NOTES.md，並把重點傳給上線頁任務；（2）「撰寫客戶 FAQ」寫出涵蓋方案、升級與上限的 FAQ.md，並把前三個常見問題傳給上線頁任務；（3）「組裝上線頁」（相依前兩項）整合重點與 FAQ 寫出單頁公告 launch.html。任務成員請用 Claude Code、Codex 與 Grok。',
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
    await sleep(900);

    await moveClick(page.getByRole('textbox', { name: k.nameLabel }), { after: 200 });
    await typeSlow(PROJECT_NAME[s.lang], 45);
    await sleep(500);
    await moveClick(page.getByRole('textbox', { name: k.goalLabel }), { after: 200 });
    await typeSlow(this.text[s.lang]!.message!, 20);
    await sleep(600);

    // Point the project folder at the prepared workspace, then close CwdInput's autocomplete popup.
    const rootInput = page.locator('#project-root');
    await moveClick(rootInput, { after: 200 });
    await rootInput.fill(p.cwd);
    await page.keyboard.press('Escape');
    await sleep(500);

    // More settings: keep Approve for me (default) and let tasks flow automatically once done.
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

    // Wait for the lead member's project plan to arrive on the project board.
    s.setFast(true);
    await page.locator('.task-plan:not(.working) .task-plan-threads').waitFor({ timeout: 5 * 60_000 });
    s.setFast(false);
    const planEl = page.locator('.task-plan').first();
    await planEl.scrollIntoViewIfNeeded().catch(() => {});
    mark('plan');
    await sleep(3800);

    // Start all planned tasks.
    const startBtn = planEl.locator('.task-plan-actions .primary');
    await moveClick(startBtn, { after: 1200 });
    mark('started');
    await page
      .locator('.task-map-node')
      .first()
      .waitFor({ timeout: 30_000 })
      .catch(() => {});
    await sleep(1600);

    // Watch the Task Map while all project tasks run, approving any beyond-permission command automatically.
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
        if (tc.asking && !tc.running) {
          await api(
            s.base,
            `/api/conversations/${tc.id}/messages`,
            { text: s.lang === 'en' ? 'Proceed with your best judgment based on SPEC.md.' : '請依 SPEC.md 自行判斷並繼續完成。' },
            'POST',
          ).catch(() => {});
          anyBusy = true;
        }
        if (tc.running || tc.confirmTeam) anyBusy = true;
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
    // If any finished task kept unshared changes in its worktree, share them into the project folder so Project Files shows everything.
    const finalBoard = await api<TaskBoard>(s.base, `/api/groups/${projectId}/task`).catch(() => undefined);
    for (const th of finalBoard?.threads ?? []) {
      if (th.folder && th.unshared) {
        await api(s.base, `/api/conversations/${th.id}/task-share`, {}, 'POST').catch(() => {});
      }
    }
    s.setFast(false);

    // Collect the agents that worked across the project's tasks so chapter pills reflect the real run.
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

    // Show the completed Task Map (poster frame!), Project messages, and shared Project Files.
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
      await sleep(3000);
    }
    const filesBtn = page.locator('button.task-files').first();
    if (await filesBtn.count()) {
      await filesBtn.scrollIntoViewIfNeeded().catch(() => {});
      await moveClick(filesBtn, { after: 1000 });
      await page.waitForSelector('.file-browser').catch(() => {});
      mark('files');
      await sleep(3000);
      await page.keyboard.press('Escape');
      await sleep(700);
    }

    // Open the final (dependent) task chat so viewers see the finished deliverable and Share shares it cleanly.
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
    await sleep(3000);
    return finalConv.id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Open New project, give it a name, goal and folder, with Approve for me.' },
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
      { at: 'start', kind: 'you', say: '打開「新專案」，填上名稱、目標和資料夾，權限維持「替我核准」。' },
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

// --- 3. Designer & builder: live App Preview + Point & ask region tagging -------------------------

const prototypeAScreen: UseCase = {
  slug: 'prototype-a-screen',
  providers: ['cursor', 'codex', 'antigravity'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'point-ask', offset: 1.5, fallback: 'preview' },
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
        'Attached are our three current sign-up screens before Thursday’s usability test; BRIEF.md has our brand goals. As a relay: Antigravity lists the top accessibility, hierarchy and copy issues; Cursor builds a single self-contained interactive HTML prototype in prototype/index.html fixing them; Codex verifies the layout and inline form validation.',
      tweak: 'Add a short "No credit card required" reassuring note right below this primary button and strengthen its hover contrast.',
    },
    'zh-TW': {
      question:
        '附件是星期四易用性測試前目前的註冊畫面，BRIEF.md 有品牌與設計目標。請用接力的方式：Antigravity 先列出最主要的無障礙、視覺層次與文案問題；Cursor 在 prototype/index.html 做出單檔可互動的改良原型；Codex 檢查版面與即時表單驗證。',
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
    await sleep(2200);
    await confirmAndWait(s, id, { replies: allOf });
    await readBack(s, 1400);
    mark('q1-read');

    // Open App Preview for prototype/index.html if Harness Relay did not auto-open it already.
    const panel = page.locator('.app-preview').first();
    if (!(await panel.isVisible().catch(() => false))) {
      await chatAction(s, T.chat.files);
      await page.waitForSelector('.file-browser');
      const protoDir = page.locator('.file-list .file-name', { hasText: /^prototype$/ });
      if (await protoDir.count()) {
        await moveClick(protoDir, { after: 800 });
      }
      const openBtn = page.getByRole('button', { name: T.appPreview.openFolder, exact: true }).first();
      await moveClick(openBtn, { after: 1200 });
    }
    await panel.locator('iframe').waitFor({ timeout: 25_000 });
    await sleep(2600);
    mark('preview');

    // Point & ask: turn on region annotation, click the primary CTA button inside the iframe, tag a member, and send.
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
        // Ensure a member chip is selected (App Preview pre-selects the page's author if auto-opened: don't toggle it off!).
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
        await sleep(3200);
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
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Antigravity audits the screens, Cursor builds prototype/index.html, and Codex verifies validation.',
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
        at: 'q1-confirmed',
        kind: 'team',
        team: 'q1',
        say: 'Antigravity 先找出問題，Cursor 做出 prototype/index.html，Codex 檢查驗證邏輯。',
      },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '無障礙檢視與改良後的單檔互動原型都已完成。' },
      { at: 'preview', kind: 'you', say: '在對話右側的「應用程式預覽」直接操作新的原型畫面。' },
      { at: 'point-ask', kind: 'you', say: '點「圈選請成員調整」，直接點畫面上的主要按鈕並標註成員提出修改。' },
      { at: 'refreshed', kind: 'team', team: 'q1', say: '被標註的成員更新 prototype/index.html，右側預覽隨即自動重新整理。' },
    ],
  },
};

// --- 4. Product manager: from interviews to a spec ------------------------------------------------

const productSpec: UseCase = {
  slug: 'product-spec',
  providers: ['claude', 'codex', 'grok'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'side-followup', offset: 1.5, fallback: 'files' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'shiftbell'));
    writeAll(cwd, productNotes(lang));
    return { cwd, attach: uploads(cwd, interviews(lang)) };
  },
  start: NEW_CHAT,
  text: {
    en: {
      question:
        'Attached are five customer interviews; PRODUCT.md says who our customers are. Write a one-page PRD for next quarter’s feature in PRD.md, as a relay: Claude Code pulls out the pain points with quotes, Codex writes the PRD, Grok challenges its assumptions. Before anyone writes the PRD, ask me which customers to build for first.',
      answer: 'Restaurants and cafés first: they are 141 of our 182 customers, and they leave four times as often as clinics.',
      sideQuestion: 'Privately, which single assumption you challenged is riskiest if we only have six weeks to ship?',
    },
    'zh-TW': {
      question:
        '附件是五份客戶訪談，PRODUCT.md 寫了我們的客戶是誰。請用接力的方式，為下一季的功能寫一頁 PRD，存成 PRD.md：Claude Code 整理痛點並附上原話，Codex 寫 PRD，Grok 挑戰其中的假設。寫 PRD 之前，先問我要先為哪一群客戶做。',
      answer: '先做餐廳和咖啡店：182 家客戶裡有 141 家是他們，而且他們流失的比例是診所的四倍。',
      sideQuestion: '私下請教一下：如果我們只有六週能上線，你剛才挑戰的這些假設裡，哪一個風險最高、最需要先驗證？',
    },
  },
  async drive(s, p) {
    const { mark } = s;
    const id = await startChat(s, this.text[s.lang]!.question!, { permission: 'edit', leadReview: false, files: p.attach });
    await confirmAndWait(s, id, { replies: allOf, answer: this.text[s.lang]!.answer });
    await readBack(s, 1800);
    mark('q1-read');
    await askSideFollowUp(s, id, 'grok', this.text[s.lang]!.sideQuestion!, 'side-followup');
    const prd = changedFile(await s.conversation(id), /PRD\.md$/i) ?? 'PRD.md';
    mark('files', { file: prd });
    await openFile(s, prd.split('/'), 3000);
    await readMarkdown(s, 80);
    await sleep(2500);
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'Start a new conversation with Allow file changes, so the members may write the PRD.' },
      { at: 'attached', kind: 'you', say: 'Attach the five customer interviews, and ask for a one-page PRD, as a relay.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{Plan}: {names}, in relay, and says why.' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: 'The first reads the interviews and pulls out each pain point with its quote.' },
      { at: 'asked-user', kind: 'agent', say: 'Stops to ask you which customers to build for first, as you said it should.' },
      { at: 'answered-user', kind: 'you', say: 'Answer in the message box: restaurants and cafés first, and why.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'The PRD is written for your answer, challenged assumption by assumption, then revised.',
      },
      {
        at: 'side-followup',
        kind: 'you',
        say: 'Open a private side follow-up on @{side-followup:agent}’s critique without cluttering the main chat.',
      },
      { at: 'files', kind: 'you', say: 'Open PRD.md in Files, rendered as it will read.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '開新對話，權限選「允許修改檔案」，成員才能寫 PRD。' },
      { at: 'attached', kind: 'you', say: '附上五份客戶訪談，請他們用接力的方式寫一頁 PRD。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行，並說明原因。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '第一位讀完訪談，整理出每個痛點和客戶的原話。' },
      { at: 'asked-user', kind: 'agent', say: '依你的要求停下來問你：要先為哪一群客戶做。' },
      { at: 'answered-user', kind: 'you', say: '在訊息框回答：先做餐廳和咖啡店，並說明原因。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '依你的回答寫出 PRD，逐一挑戰其中的假設，再修訂一版。' },
      { at: 'side-followup', kind: 'you', say: '在右側面板私下追問 @{side-followup:agent} 哪個風險最高，不影響主對話與其他隊友。' },
      { at: 'files', kind: 'you', say: '在「檔案」打開 PRD.md，看排版後的樣子。' },
    ],
  },
};

// --- 3. Marketer: read the competitors' pages, write the launch copy ------------------------------

const launchCopy: UseCase = {
  slug: 'launch-copy',
  providers: ['cursor', 'codex'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'q1-answered', offset: 2, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'plotline'));
    // The competitors' pricing pages, each under a name of its own on this computer (name.localhost).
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

    // Branch from the last reply, to try another voice without losing this one.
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
    // The dialog takes the history up to this reply: as a branch off here, then Create conversation.
    const dialog = page.getByRole('dialog', { name: T.branchDialog.title });
    await moveClick(dialog.locator('label.choice-card', { hasText: T.branchDialog.child }), { after: 700 });
    await moveClick(dialog.getByRole('button', { name: T.branchDialog.create, exact: true }));
    await page.waitForURL((u) => /#\/c\//.test(u.hash) && idFromUrl(u.href) !== id, { timeout: 30_000 });
    const branch = idFromUrl(page.url());
    s.log('branch', branch);
    await sleep(1800);
    mark('branched');
    const before = s.agentReplies(await s.conversation(branch));
    // A new question for the team (a new team of its own), not only the member who answered last.
    await s.ask(this.text[s.lang]!.followUp!, { team: true });
    mark('asked-2');
    const plan = await s.designAndConfirm(branch, 'q2', { poster: false });
    await s.waitAnswered(branch, 'q2', before + firstRound(plan));
    await sleep(800);
    await s.scrollMessages(-900, 2200);
    await sleep(1400);
    await s.scrollMessages(4000, 1500);
    mark('q2-read');
    // The branch sits under the conversation it came from, in the sidebar.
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

// --- 4. Accountant: close the month, two pairs of eyes --------------------------------------------

const reconcile: UseCase = {
  slug: 'reconcile-accounts',
  providers: ['antigravity', 'codex', 'grok'],
  approvals: 'allow',
  length: 80,
  poster: { at: 'interactive', offset: 1.5, fallback: 'review' },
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
    // Scroll to the first native interactive card (relay-ui) and click a sortable table header if present.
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
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '每位自己寫程式逐筆比對兩份檔案，看不到其他人的結果。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '三份調節表：每筆差異、是時間差還是錯誤，以及調整分錄。' },
      { at: 'interactive', kind: 'you', say: '直接在對話中查看互動式摘要卡片：關鍵指標、餘額對照圖與可排序差異表。' },
      { at: 'review', kind: 'lead', team: 'q1', say: '首席成員比對三份結果，標出過帳前還要再確認的項目。' },
    ],
  },
};

// --- 6. Business owner: follow up on overdue invoices until they are settled ----------------------

/** Where each run's stand-in mail servers listen, by its working directory. */
const mailServers = new Map<string, { imap: number; smtp: number }>();

const collectPayments: UseCase = {
  slug: 'collect-payments',
  providers: ['claude', 'codex'],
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
      // The mail that comes in before the next run: the stand-in server serves the same list.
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
    await api(base, '/api/tools', { relayTools: { mail: ['claude', 'codex'] } }, 'PUT');
  },
  start: NEW_CHAT,
  text: {
    en: {
      message:
        'Every weekday at 09:00, with Harness Relay’s mail tools: check the mail since the last run for payments and replies about the overdue invoices in INVOICES.md. Write each client whose invoice is still unpaid, with no date agreed, a short and friendly reminder with mail_send; answer any client who proposed a plan, agreeing to it. Each mail waits in my outbox until I press Send. Claude Code reads the mail, Codex keeps the tally against INVOICES.md.',
      goal: 'Each overdue invoice in INVOICES.md is paid in full, or its client agreed in writing to a date to pay it.',
    },
    'zh-TW': {
      message:
        '每個工作日 09:00，用 Harness Relay 的郵件工具：從上次執行以來的信裡，找 INVOICES.md 裡逾期發票的入帳通知和客戶回覆。還沒付款、也還沒約好日期的客戶，用 mail_send 寫一封簡短友善的提醒；有客戶提出付款方式的，回信同意。每封信都在我的待送出匣等我按「送出」。Claude Code 讀信，Codex 對照 INVOICES.md 記帳。',
      goal: 'INVOICES.md 裡的每張逾期發票都已經付清，或是客戶已經用書面同意了付款的日期。',
    },
  },
  async drive(s, p) {
    const { page, moveClick, mark } = s;
    const T = M(s);
    const id = await newAutomation(s, { message: this.text[s.lang]!.message!, goal: this.text[s.lang]!.goal!, weekdaysAt: '09:00' });
    // The lead agent designs the team for the message; nothing runs until it is due, or run now.
    const plan = await s.designAndConfirm(id, 'q1');
    await sleep(800);
    await runNow(s, 'run-now');
    await s.waitAnswered(id, 'q1', firstRound(plan));
    await sleep(800);
    await readBack(s, 1600);
    mark('q1-read');
    await sendOutbox(s, 3);

    // The next morning: a payment and a promise came in. The second run reads them.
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

    // What the automation keeps of the goal, run by run.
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
      { at: 'start', kind: 'you', say: 'New automation: what to send the team every weekday at 09:00.' },
      { at: 'goal', kind: 'you', say: 'And the goal to track: every overdue invoice paid, or a date agreed in writing.' },
      { at: 'created', kind: 'you', say: 'Create it: a conversation opens for it, and nothing runs yet.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: 'Designs the team for the message: {names}, and says why.' },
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
        say: 'Bayside pays the first half, and Paper Lantern promises a date in writing: nothing left to chase, so no new mail.',
      },
      { at: 'progress', kind: 'you', say: 'The automation’s progress, run by run: the goal is reached, so the automation pauses.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '新自動任務：每個工作日 09:00 要交給團隊的事。' },
      { at: 'goal', kind: 'you', say: '再寫上要追蹤的目標：每張逾期發票都付清，或已書面約好日期。' },
      { at: 'created', kind: 'you', say: '建立後會開一段它的對話，這時還不會執行。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '為這則訊息設計團隊：{names}，並說明原因。' },
      { at: 'run-now', kind: 'you', say: '按「立即執行一次」，在第一個早上之前先試跑。' },
      { at: 'q1-answering', kind: 'team', team: 'q1', say: '他們用 Harness Relay 的郵件工具讀信，對照發票記帳。' },
      { at: 'q1-answered', kind: 'team', team: 'q1', say: '一張已付款，一位客戶想分兩期，一位還沒消息。' },
      { at: 'outbox', kind: 'you', say: '他們寫的信都在待送出匣：你一封封看過，按「確認寄出」用自己的帳號寄出。' },
      { at: 'next-day', kind: 'you', say: '隔天早上，來了一筆款項和一個約好的付款日。再執行一次。' },
      {
        at: 'q2-answered',
        kind: 'team',
        team: 'q1',
        say: '海灣牙醫付了第一期，紙燈籠書店也書面約好付款日：目標達成，僅留一封確認信在待送出匣。',
      },
      { at: 'progress', kind: 'you', say: '自動任務每次執行的進度：目標已達成，自動任務隨之暫停。' },
    ],
  },
};

// --- 6. Account manager: a brief before each customer call ----------------------------------------

/** Where each run's stand-in mail servers and calendar are, by its working directory. */
const renewalServers = new Map<string, { imap: number; smtp: number; calendar: string }>();

const callBrief: UseCase = {
  slug: 'call-brief',
  providers: ['antigravity', 'codex', 'grok'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'q1-answered', offset: 2, fallback: 'opened' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'renewals'));
    writeAll(cwd, renewals(lang));
    const { fakeCalDav, fakeImap, fakeSmtp } = await import('../../../test/fake-mail-servers');
    const login = { user: REP.user, pass: REP.pass };
    const events = renewalCalendar(lang);
    const [imap, smtp, calendar] = await Promise.all([fakeImap(renewalMailbox(lang), login), fakeSmtp(login), fakeCalDav(events, login)]);
    renewalServers.set(cwd, { imap: imap.port, smtp: smtp.port, calendar: calendar.url });
    return {
      cwd,
      // The renewal call comes within half an hour: the stand-in calendar serves the same list.
      later: () => events.push(renewalCall(lang)),
      close: async () => {
        await Promise.all([imap.close(), smtp.close(), calendar.close()]);
      },
      notes: () => [
        `The stand-in calendar answered ${calendar.reports.length} report(s); events written: ${calendar.puts.length}`,
        ...smtp.sent.map((m) => `Sent through the stand-in SMTP server to ${m.to.join(', ')}`),
      ],
    };
  },
  async setup(base, p, lang) {
    const at = renewalServers.get(p.cwd)!;
    await api(
      base,
      '/api/connectors/mail/work',
      {
        name: 'Brightdesk',
        address: `${REP.name} <${REP.address}>`,
        username: REP.user,
        password: REP.pass,
        imap: { host: '127.0.0.1', port: at.imap, security: 'none' },
        smtp: { host: '127.0.0.1', port: at.smtp, security: 'none' },
      },
      'PUT',
    );
    await api(
      base,
      '/api/connectors/calendar/work',
      { name: lang === 'en' ? 'Work' : '工作', url: at.calendar, username: REP.user, password: REP.pass },
      'PUT',
    );
    // Grok has Harness Relay's tools in full access only: it argues from what the others found.
    await api(base, '/api/tools', { relayTools: { mail: ['antigravity', 'codex'], calendar: ['antigravity', 'codex'] } }, 'PUT');
  },
  start: NEW_CHAT,
  text: {
    en: {
      message:
        'Thirty minutes before each customer call on my calendar: with Harness Relay’s calendar and mail tools, see who is coming, the notes of our last meeting with them and our latest mail with them; then read their notes and weekly usage in accounts/, and PRICING.md. Give me a one-page brief: what they asked for last time, how their usage is trending, the three hardest questions they are likely to ask, each with an answer PRICING.md allows, and the one thing to ask for on this call. Antigravity reads the calendar and the mail, Codex works out the usage numbers, and Grok plays their CFO in the second round and asks the hard questions.',
    },
    'zh-TW': {
      message:
        '行事曆上每場客戶會議開始前 30 分鐘：用 Harness Relay 的行事曆和郵件工具，看這場有誰參加、我們和他們上次開會的紀錄，以及最近和他們往來的信；再讀 accounts/ 裡這家客戶的筆記和每週使用量，以及 PRICING.md。給我一頁會前簡報：他們上次要什麼、使用量怎麼走、他們最可能問的三個難題，每題附上 PRICING.md 允許的回答，以及這場會議我該爭取的一件事。Antigravity 讀行事曆和信，Codex 算使用量，Grok 在第二輪扮演他們的財務長，提出難題。',
    },
  },
  async drive(s, p) {
    const { page, moveClick, mark } = s;
    const id = await newAutomation(s, {
      message: this.text[s.lang]!.message!,
      calendar: { minutes: 30, title: CALL_TITLE[s.lang] },
      newChat: true,
      askUnwatched: true,
    });
    const plan = await s.designAndConfirm(id, 'q1');
    await sleep(1500);
    // The first check only notes the events about to begin then: an internal meeting, no customer call.
    await checkNow(s, 'first-check');
    // Later that day: the renewal call is less than half an hour away.
    p.later?.();
    mark('call-soon');
    const before = new Set((await api<ConversationSummary[]>(s.base, '/api/conversations')).map((c) => c.id));
    await checkNow(s, 'check-now');
    // The check starts a new chat for the call, with the event as data: opened from the sidebar.
    const chat = await waitNewChat(s, before);
    s.log('call chat', chat);
    await sleep(1500);
    await moveClick(page.locator(`.conv-item a.conv-link[href="#/c/${chat}"]`), { after: 1200 });
    await page.waitForURL((u) => idFromUrl(u.href) === chat, { timeout: 15_000 }).catch(() => {});
    mark('opened');
    await sleep(1500);
    // What the check found goes with the message as data: the event, opened.
    const event = page.locator('details.event-block > summary').first();
    if (await event.count()) {
      await moveClick(event, { after: 600 });
      mark('event');
      await sleep(4000);
      await moveClick(event, { after: 600 });
    }
    await s.waitAnswered(chat, 'q1', firstRound(plan));
    await sleep(800);
    await readBack(s, 2000);
    mark('q1-read');
    return chat;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'New automation: what to hand the team before each customer call.' },
      { at: 'when', kind: 'you', say: 'It waits for the calendar: 30 minutes before each event whose title has “Customer call”.' },
      { at: 'new-chat-each', kind: 'you', say: 'A new chat for each call, so that each brief starts afresh.' },
      {
        at: 'q1-plan',
        kind: 'lead',
        team: 'q1',
        say: 'Designs the team for the message: {names}, {rounds}, and says why.',
      },
      { at: 'first-check', kind: 'you', say: 'Check now: the first check only notes what is about to begin, so nothing starts.' },
      { at: 'call-soon', kind: 'you', say: 'Later: the renewal call with Harbor & Pine is less than half an hour away. Check again.' },
      { at: 'opened', kind: 'you', say: 'The check finds the call and starts a new chat for it: open it from the sidebar.' },
      { at: 'event', kind: 'you', say: 'The event goes with the message as data: its title, time, place and attendees.' },
      {
        at: 'q1-answering',
        kind: 'team',
        team: 'q1',
        say: 'They read the last meeting’s notes and the mail with Harness Relay’s tools, then the notes and the usage.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before reading your calendar through Harness Relay’s tools: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Grok plays the CFO. The final brief answers questions about 30 seats, the SSO deadline and the 8% price increase.',
      },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '新自動任務：每場客戶會議之前要交給團隊的事。' },
      { at: 'when', kind: 'you', say: '它等行事曆：標題有「客戶會議」的活動，開始前 30 分鐘。' },
      { at: 'new-chat-each', kind: 'you', say: '每場會議都開新對話，每份簡報都從頭開始。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '為這則訊息設計團隊：{names}，{rounds}，並說明原因。' },
      { at: 'first-check', kind: 'you', say: '按「立即檢查」：第一次檢查只記下快開始的活動，不會啟動。' },
      { at: 'call-soon', kind: 'you', say: '稍後：和港松診所的續約會議不到半小時就要開始。再檢查一次。' },
      { at: 'opened', kind: 'you', say: '檢查找到這場會議，為它開一段新對話：從側邊欄打開。' },
      { at: 'event', kind: 'you', say: '活動隨訊息當作資料交給團隊：標題、時間、地點和與會者。' },
      {
        at: 'q1-answering',
        kind: 'team',
        team: 'q1',
        say: '他們用 Harness Relay 的工具讀上次會議的紀錄和往來的信，再讀筆記和使用量。',
      },
      { at: 'approval', kind: 'agent', say: '要透過 Harness Relay 的工具讀取行事曆前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Grok 扮演財務長出難題。最後的簡報回答了漲價 8%、只續 30 席，以及稽核前的 SSO 這三題。',
      },
    ],
  },
};

// --- 7. Researcher: what the studies say, with sources --------------------------------------------

const literatureReview: UseCase = {
  slug: 'literature-review',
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
    // From a point in the review to the words it quotes, marked in the reply.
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

// --- 12. Lawyer: redline a contract on your own model server (skipped without local endpoint) ----

/**
 * The model server the contract review runs on, every agent and the lead agent: an OpenAI-compatible
 * endpoint of the user's own (vLLM), named by the environment, so that its address and key are never in
 * the repository. USE_CASES_ENDPOINT_URL (such as `http://homelab:8000/v1`), USE_CASES_ENDPOINT_MODEL (as
 * the server serves it) and USE_CASES_ENDPOINT_KEY (when it needs one).
 */
export const ENDPOINT = {
  id: 'homelab',
  model: () => process.env.USE_CASES_ENDPOINT_MODEL || 'qwen4-35b-a3b-nvfp4',
  /** A member's model on it, as Harness Relay names it. */
  member: () => `homelab/${ENDPOINT.model()}`,
};

const contractReview: UseCase = {
  slug: 'contract-review',
  providers: ['claude', 'codex', 'grok'],
  // Grok on an endpoint has it in its own config.toml, in your Grok home, which every Grok run (another
  // recording's, without endpoints, takes it out) writes: two at once would each see the other's change.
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
    // Every member on it by default, and the lead agent too: nothing of the contract goes to anyone's cloud.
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
    // Settings → Model connections: the server of your own, then the lead agent on it.
    await page.locator('#settings-backends').evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await s.moveTo(700, 420, 300);
    await sleep(1200);
    // Its custom endpoints, folded at first: the server and the model it serves, brought into view.
    const endpoints = page.locator('#settings-backends details.backend-endpoints');
    await unfold(s, endpoints);
    await endpoints.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'smooth' }));
    await sleep(2500);
    const lead = page.locator('#settings-lead');
    if (await lead.count()) {
      await lead.evaluate((el) => el.scrollIntoView({ block: 'start', behavior: 'smooth' }));
      mark('lead-model');
      await sleep(3000);
    }
    await moveClick(page.getByRole('button', { name: T.sidebar.newChat, exact: true }), { after: 900 });
    await page.waitForSelector('.new-chat-page .first-question');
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
    // The first reply that changed the contract: its diff is the redline.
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
        say: 'The checker catches an unauthorized narrowing in clause 8; the editor restores the original scope, and the memo is updated to cover all six revised clauses.',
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
      { at: 'chat-open', kind: 'you', say: '在 vendor-contract 開新對話、權限選「允許修改檔案」：請他們依你的審閱準則修訂廠商的草稿。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '{plan}：{names}，以接力進行、都用你的伺服器，並說明原因。' },
      { at: 'q1-confirmed', kind: 'team', team: 'q1', say: '一位改條款、一位檢查每處修改、一位寫給廠商的說明。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: '七處修訂全數通過核對；備忘錄逐條記錄修訂前後引文、準則依據、對廠商的說明，以及第九條仲裁的談判退路。',
      },
      { at: 'redline', kind: 'you', say: '打開 @{redline:agent} 改 contract.md 的差異：逐條的修訂紀錄。' },
      { at: 'files', kind: 'you', say: '在「檔案」打開 REDLINE-MEMO.md：每處修改、依據的準則，以及要跟廠商說什麼。' },
    ],
  },
};

// --- 10. On-call engineer: an alert starts the team -----------------------------------------------

const triageAlert: UseCase = {
  slug: 'triage-an-alert',
  providers: ['claude', 'codex', 'grok'],
  approvals: 'allow',
  length: 80,
  poster: { at: 'inbox', offset: 1.5, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'checkout-service'));
    checkoutService(cwd, lang);
    return { cwd };
  },
  start: NEW_CHAT,
  text: {
    en: {
      message:
        'Our monitoring calls this automation’s webhook when an alert fires. Read the alert, then logs/, DEPLOYS.md and RUNBOOK.md, and tell the on-call engineer the likely cause, how sure you are, and the first thing to do. Claude Code reads the logs, Codex checks the deploys, Grok argues against their conclusion before they settle on one.',
    },
    'zh-TW': {
      message:
        '告警觸發時，我們的監控系統會呼叫這個自動任務的 webhook。請讀告警內容，再讀 logs/、DEPLOYS.md 和 RUNBOOK.md，告訴值班工程師最可能的原因、有多確定，以及第一步該做什麼。Claude Code 讀 log，Codex 查部署紀錄，Grok 在他們定案前先唱反調。',
    },
  },
  async drive(s) {
    const { page, moveClick, mark } = s;
    const id = await newAutomation(s, { message: this.text[s.lang]!.message!, noSetTimes: true, webhook: true, newChat: true });
    // The drawer shows the webhook's address and token, this once, with a command to call it.
    const example = page.locator('.schedule-drawer .hook-example');
    await example.waitFor({ timeout: 30_000 });
    await example.scrollIntoViewIfNeeded().catch(() => {});
    mark('token');
    await sleep(3500);
    const command = (await example.textContent()) ?? '';
    const url = /https?:\/\/127\.0\.0\.1:\d+\/api\/hooks\/[^\s'"]+/.exec(command)?.[0];
    const token = /Bearer ([\w-]+)/.exec(command)?.[1];
    if (!url || !token) throw new Error(`No webhook address or token in: ${command}`);
    await page.keyboard.press('Escape');
    await sleep(600);
    const plan = await s.designAndConfirm(id, 'q1');
    await sleep(1500);

    // The alert fires: the monitoring system calls the webhook, and a new chat starts with the team.
    mark('alert');
    const r = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(checkoutAlert()),
    });
    const sent = (await r.json()) as { chatId?: string };
    if (!r.ok || !sent.chatId) throw new Error(`The webhook answered ${r.status}: ${JSON.stringify(sent)}`);
    s.log('webhook chat', sent.chatId);
    await sleep(2500);
    // The team works in the new chat while you are elsewhere; the bell says when it is done.
    await s.waitAnswered(sent.chatId, 'q1', firstRound(plan));
    await sleep(1500);
    const bell = page.locator('.inbox-button');
    await bell.waitFor({ timeout: 30_000 }).catch(() => {});
    mark('inbox');
    await moveClick(bell, { after: 1500 });
    await sleep(1800);
    const title = (await s.summary(sent.chatId))?.title ?? '';
    const item = page.locator('.inbox-item', { hasText: title }).first();
    await moveClick((await item.count()) ? item : page.locator('.inbox-item').first(), { after: 1200 });
    await page.waitForURL((u) => idFromUrl(u.href) === sent.chatId, { timeout: 15_000 }).catch(() => {});
    await sleep(1500);
    mark('opened');
    await readBack(s, 1600);
    mark('q1-read');
    return sent.chatId;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'New automation with no set times: what to tell the team when an alert fires.' },
      { at: 'webhook-on', kind: 'you', say: 'Let another program start it: a webhook, and a new chat for each alert.' },
      { at: 'token', kind: 'you', say: 'Its address and token, shown this once, with a command to call it.' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: 'Designs the team for the message: {names}, and says why.' },
      { at: 'alert', kind: 'you', say: 'The checkout error rate passes 1 %: the monitoring calls the webhook with the alert.' },
      { at: 'q1-answering', kind: 'team', team: 'q1', say: 'A new chat starts by itself: they read the alert, the logs and the deploys.' },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command read-only does not cover by itself: you allow it.' },
      { at: 'inbox', kind: 'you', say: 'The bell says the team is done; its notification opens the chat.' },
      { at: 'opened', kind: 'team', team: 'q1', say: 'The likely cause, how sure they are, and the first step from the runbook.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '新自動任務，不設時間：告警觸發時要交給團隊的事。' },
      { at: 'webhook-on', kind: 'you', say: '讓別的程式啟動它：建立 webhook，每次告警都開新對話。' },
      { at: 'token', kind: 'you', say: '它的網址和 token 只顯示這一次，附上呼叫它的指令。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '為這則訊息設計團隊：{names}，並說明原因。' },
      { at: 'alert', kind: 'you', say: '結帳錯誤率超過 1%：監控系統帶著告警呼叫 webhook。' },
      { at: 'q1-answering', kind: 'team', team: 'q1', say: '新對話自動開始：他們讀告警、log 和部署紀錄。' },
      { at: 'approval', kind: 'agent', say: '要執行唯讀權限本身不涵蓋的指令前先問你：你選擇允許。' },
      { at: 'inbox', kind: 'you', say: '鈴鐺通知團隊完成了；點通知就打開那段對話。' },
      { at: 'opened', kind: 'team', team: 'q1', say: '最可能的原因、有多確定，以及處理手冊裡的第一步。' },
    ],
  },
};

// --- 11. Localization: translate the strings the moment the English changes ---------------------

const translateStrings: UseCase = {
  slug: 'translate-strings',
  providers: ['cursor', 'grok', 'antigravity'],
  approvals: 'allow',
  length: 85,
  poster: { at: 'diff', offset: 4, fallback: 'q1-answered' },
  async prepare(lang, root) {
    const cwd = fresh(join(root, 'fernway-app'));
    fernwayStrings(cwd, lang);
    return { cwd, later: () => addReminderStrings(cwd) };
  },
  start: NEW_CHAT,
  text: {
    en: {
      message:
        'When locales/en.json changes: translate each string that was added or changed into locales/zh-TW.json and locales/ja.json, following GLOSSARY.md, and keep every {placeholder}, plural and tag as it is. As a relay: Cursor translates; Grok reads only the two translations, never en.json, and translates them back into English; Antigravity compares the back-translations with en.json, checks the placeholders and the button lengths, and sends any string whose meaning drifted back to Cursor to fix.',
      note: 'One more thing: Snooze is 稍後提醒 in zh-TW and あとで in Japanese, as in our iOS app.',
    },
    'zh-TW': {
      message:
        'locales/en.json 一有變動：把新增或改過的字串翻成 locales/zh-TW.json 和 locales/ja.json，遵守 GLOSSARY.md，每個 {placeholder}、複數規則和標籤都原樣保留。用接力的方式：Cursor 翻譯；Grok 只讀兩份譯文、不打開 en.json，把它們回譯成英文；Antigravity 比對回譯和 en.json，檢查 placeholder 和按鈕長度，意思跑掉的字串退回給 Cursor 修正。',
      note: '補充一下：Snooze 在繁中用「稍後提醒」，日文用「あとで」，跟我們的 iOS 版一致。',
    },
  },
  async drive(s, p) {
    const { page, mark } = s;
    const text = this.text[s.lang]!;
    const id = await newAutomation(s, {
      message: text.message!,
      file: 'locales/en.json',
      askUnwatched: true,
      permission: 'edit',
    });
    const plan = await s.designAndConfirm(id, 'q1');
    await sleep(1500);
    // The first check only notes the files as they are.
    await checkNow(s, 'first-check');
    // You add the new screen's strings to en.json, in your editor.
    p.later?.();
    mark('edited', { strings: NEW_STRINGS });
    await openFile(s, ['locales', 'en.json'], 1500);
    await page.evaluate(scrollCodeTo, 'reminders.title');
    await sleep(3500);
    // The Files panel is a dialog: closed as the diff is.
    await page.keyboard.press('Escape');
    await page
      .locator('.file-browser')
      .waitFor({ state: 'hidden', timeout: 10_000 })
      .catch(() => {});
    await sleep(800);
    // A file counts once it has not changed for 30 seconds (one still being written starts it once).
    s.setFast(true);
    await sleep(33_000);
    s.setFast(false);
    await checkNow(s, 'check-now');
    // The check starts the team in this chat. While the first agent works, you add a note.
    if (await waitRunning(s, id)) {
      s.setFast(true);
      await sleep(6000);
      s.setFast(false);
      await s.ask(text.note!);
      mark('queued');
      await sleep(3000);
    }
    await s.waitAnswered(id, 'q1', allOf(plan));
    await sleep(800);
    await readBack(s, 1800);
    mark('q1-read');
    await showDiff(s, id, /locales\/ja\.json$/i, 'diff');
    return id;
  },
  rail: {
    en: [
      { at: 'start', kind: 'you', say: 'New automation: what to do each time the English strings change.' },
      { at: 'when', kind: 'you', say: 'It waits for a file: locales/en.json, in the folder.' },
      {
        at: 'permission',
        kind: 'you',
        say: 'With Allow file changes, so the members may write the translations; what goes beyond it is asked, not refused.',
      },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: 'Designs the team for the message: {names}, in relay, and says why.' },
      { at: 'first-check', kind: 'you', say: 'Check now: the first check only notes the files as they are.' },
      { at: 'edited', kind: 'you', say: `You add the new screen’s ${NEW_STRINGS} strings to en.json, with a plural and tags.` },
      { at: 'check-now', kind: 'you', say: 'Once the file has been still for 30 seconds, check again: the change starts the team.' },
      {
        at: 'queued',
        kind: 'you',
        say: 'While they work, add a note: it waits above the box and reaches the next member before its turn.',
      },
      { at: 'approval', kind: 'agent', say: 'Asks before running a command its permission does not cover: you allow it.' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Translated, back-translated blind, then checked: Antigravity sends three strings back (including Snooze from your note), Cursor fixes them, and all seven pass.',
      },
      { at: 'diff', kind: 'you', say: 'Open @{diff:agent}’s diff: only the new strings, each placeholder kept.' },
    ],
    'zh-TW': [
      { at: 'start', kind: 'you', say: '新自動任務：每次英文字串一變，要團隊做的事。' },
      { at: 'when', kind: 'you', say: '它等一個檔案：資料夾裡的 locales/en.json。' },
      { at: 'permission', kind: 'you', say: '權限選「允許修改檔案」，成員才能寫譯文；超出權限的動作會問你，不自動拒絕。' },
      { at: 'q1-plan', kind: 'lead', team: 'q1', say: '為這則訊息設計團隊：{names}，以接力進行，並說明原因。' },
      { at: 'first-check', kind: 'you', say: '按「立即檢查」：第一次檢查只記下檔案現在的樣子。' },
      { at: 'edited', kind: 'you', say: `你在 en.json 加上新畫面的 ${NEW_STRINGS} 個字串，含複數規則和標籤。` },
      { at: 'check-now', kind: 'you', say: '檔案靜止 30 秒後再檢查一次：這次變動啟動了團隊。' },
      { at: 'queued', kind: 'you', say: '他們還在做，你補一句：訊息先在輸入框上方等著，下一位開始前就會收到。' },
      { at: 'approval', kind: 'agent', say: '要執行權限之外的指令前先問你：你選擇允許。' },
      {
        at: 'q1-answered',
        kind: 'team',
        team: 'q1',
        say: 'Grok 盲測回譯後，Antigravity 退回四組字串（含你補充的 Snooze 用詞）；Cursor 修正並重驗後，七個字串全部通過。',
      },
      { at: 'diff', kind: 'you', say: '打開 @{diff:agent} 的差異：只動了新字串，每個 placeholder 都保留。' },
    ],
  },
};

export const USE_CASES: readonly UseCase[] = [
  fixABug,
  shipAProject,
  prototypeAScreen,
  productSpec,
  reconcile,
  collectPayments,
  launchCopy,
  literatureReview,
  callBrief,
  triageAlert,
  translateStrings,
  contractReview,
];

export function useCase(slug: string): UseCase {
  const found = USE_CASES.find((u) => u.slug === slug);
  if (!found) throw new Error(`No use case ${slug}: one of ${USE_CASES.map((u) => u.slug).join(', ')}`);
  return found;
}

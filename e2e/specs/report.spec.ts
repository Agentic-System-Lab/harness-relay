import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { PROVIDER_LABEL, PROVIDERS, type AboutInfo, type ProviderStatus } from '../../src/shared/types';
import { en } from '../../src/web/locales/en';
import { zhTW } from '../../src/web/locales/zh-TW';
import { MAILTO_MAX, REPORT_EMAIL } from '../../src/web/report';
import { expect, test } from '../fixtures';
import { CLIS, faked, withEveryCli } from '../support/clis';
import type { RelayServer } from '../support/relay';

/** What the dialog handed on, kept in the page instead of going anywhere (`catchMail`). */
interface Caught {
  /** The links it opened: the mail app's (`mailto:`) and Gmail's. */
  opened: string[];
  /** What it put on the clipboard. */
  copied: string[];
}

/**
 * Keeps the links the report dialog opens and the text it copies in the page, so that no mail app,
 * no Gmail tab (it would go online) and no system clipboard is reached: Gmail's link goes to
 * `window.open`, the mail app's is a navigation to the `mailto:` link (stopped with the Navigation
 * API), and copying goes to `navigator.clipboard`. Returns what was caught so far.
 */
async function catchMail(page: Page): Promise<() => Promise<Caught>> {
  const supported = await page.evaluate(() => 'navigation' in window);
  test.skip(!supported, 'This browser has no Navigation API to stop the mailto link with');
  await page.evaluate(() => {
    const caught: Caught = { opened: [], copied: [] };
    (window as unknown as { e2eCaught: Caught }).e2eCaught = caught;
    window.open = (url?: string | URL) => {
      caught.opened.push(String(url));
      return null;
    };
    type NavigateEvent = Event & { destination: { url: string } };
    const navigation = (window as unknown as { navigation: EventTarget }).navigation;
    navigation.addEventListener('navigate', (e) => {
      const url = (e as NavigateEvent).destination.url;
      if (!url.startsWith('mailto:')) return;
      caught.opened.push(url);
      e.preventDefault();
    });
    navigator.clipboard.writeText = async (text: string) => {
      caught.copied.push(text);
    };
  });
  return () => page.evaluate(() => (window as unknown as { e2eCaught: Caught }).e2eCaught);
}

/** The version and system lines a report carries, from what the server and the CLIs say. */
async function infoLines(page: Page, relay: RelayServer): Promise<string[]> {
  const about = await relay.api<AboutInfo>('/api/about');
  const clis = await relay.api<ProviderStatus[]>('/api/providers');
  // Every CLI the server knows, in its order: a version, or that it is not installed (those whose
  // fake is not written yet).
  const cliLines = PROVIDERS.flatMap((p) => {
    const s = clis.find((x) => x.provider === p);
    return s ? [`${PROVIDER_LABEL[p]}: ${s.installed ? s.version!.trim() : 'not installed'}`] : [];
  });
  expect(cliLines).toEqual(expect.arrayContaining(faked(CLIS).map((c) => `${c.label}: ${c.version.slice(1)}`)));
  return [
    `Harness Relay: ${about.version} · web`,
    `OS: ${about.os}`,
    `Node.js: ${about.node}`,
    `Browser: ${await page.evaluate(() => navigator.userAgent)}`,
    ...cliLines,
    'Language: en',
  ];
}

/** A mailto link's address, subject and text (its line breaks CRLF, as RFC 6068 has them). */
function parseMailto(link: string) {
  const url = new URL(link);
  expect(url.protocol).toBe('mailto:');
  return { to: decodeURIComponent(url.pathname), subject: url.searchParams.get('subject'), body: url.searchParams.get('body') ?? '' };
}

/** Gmail's link: its page for writing a mail, with the address, subject and text. */
function parseGmail(link: string) {
  const url = new URL(link);
  expect(url.origin + url.pathname).toBe('https://mail.google.com/mail/');
  expect(url.searchParams.get('view')).toBe('cm');
  return { to: url.searchParams.get('to'), subject: url.searchParams.get('su'), body: url.searchParams.get('body') ?? '' };
}

test.describe('reporting a problem', () => {
  // Every CLI installed, so that each one's version is in the report.
  test.describe(() => {
    withEveryCli();

    test("the mail's links carry the description and the version and system details", async ({ page, relay }) => {
      const caught = await catchMail(page);
      const info = await infoLines(page, relay);
      await page.getByRole('button', { name: 'Report a problem' }).click();
      const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
      const send = dialog.getByRole('button', { name: 'Send report' });
      // Nothing to report yet; the focus on its first field, the kind of report.
      await expect(send).toBeDisabled();
      await expect(dialog.getByRole('button', { name: 'Problem', exact: true })).toBeFocused();

      // What goes along is shown before it goes: versions and the system, none of the user's paths.
      await dialog.getByText('Version and system details are included').click();
      const details = dialog.locator('.report-info-lines');
      await expect(details).toHaveText(info.join('\n'));
      await expect(details).not.toContainText(relay.root);

      const description = 'The export drops the last row.\nSteps: export a table of three rows.';
      await dialog.getByRole('textbox', { name: 'Details' }).fill(description);
      // The subject left empty: the description's first line stands in.
      const subject = '[Harness Relay] Problem: The export drops the last row.';
      const body = [...description.split('\n'), '', '---', 'Type: Problem', ...info, '', '(Drag screenshots into this mail.)'];

      await send.click();
      await expect(dialog.getByRole('status')).toContainText('Your mail app is open');
      await expect.poll(async () => (await caught()).opened.length).toBe(1);
      const mail = parseMailto((await caught()).opened[0]!);
      expect(mail).toEqual({ to: REPORT_EMAIL, subject, body: body.join('\r\n') });

      await dialog.getByRole('button', { name: 'Send with Gmail' }).click();
      await expect(dialog.getByRole('status')).toContainText('Gmail is open in a new tab');
      await expect.poll(async () => (await caught()).opened.length).toBe(2);
      expect(parseGmail((await caught()).opened[1]!)).toEqual({ to: REPORT_EMAIL, subject, body: body.join('\n') });

      // Copied, the whole mail, to paste into any mail.
      await dialog.getByRole('button', { name: 'Copy report' }).click();
      await expect
        .poll(async () => (await caught()).copied)
        .toEqual([[`To: ${REPORT_EMAIL}`, `Subject: ${subject}`, '', ...body].join('\n')]);

      // Sent, it is forgotten once the dialog closes.
      await dialog.getByRole('button', { name: 'Close' }).click();
      await expect(dialog).toBeHidden();
      await page.getByRole('button', { name: 'Report a problem' }).click();
      await expect(dialog.getByRole('textbox', { name: 'Details' })).toHaveValue('');
    });
  });

  test('a report closed before it was sent is kept, and the kind and subject chosen go in the mail', async ({ page }) => {
    const caught = await catchMail(page);
    await page.getByRole('button', { name: 'Report a problem' }).click();
    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    await dialog.getByRole('button', { name: 'Idea', exact: true }).click();
    await dialog.getByRole('textbox', { name: 'Subject' }).fill('Dark mode on a schedule');
    await dialog.getByRole('textbox', { name: 'Details' }).fill('Switch to dark at sunset.');

    // Closed by mistake, nothing is lost.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await page.getByRole('button', { name: 'Report a problem' }).click();
    await expect(dialog.getByRole('button', { name: 'Idea', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.getByRole('textbox', { name: 'Subject' })).toHaveValue('Dark mode on a schedule');
    await expect(dialog.getByRole('textbox', { name: 'Details' })).toHaveValue('Switch to dark at sunset.');

    await dialog.getByRole('button', { name: 'Send report' }).click();
    await expect.poll(async () => (await caught()).opened.length).toBe(1);
    const mail = parseMailto((await caught()).opened[0]!);
    expect(mail.subject).toBe('[Harness Relay] Idea: Dark mode on a schedule');
    expect(mail.body.split('\r\n').slice(0, 4)).toEqual(['Switch to dark at sunset.', '', '---', 'Type: Idea']);
  });

  test('on a phone, the ways to send stay at the bottom of the dialog while the rest scrolls under them, with what sending did', async ({
    page,
  }) => {
    const caught = await catchMail(page);
    await page.setViewportSize({ width: 390, height: 640 });
    await page.getByRole('button', { name: 'Open menu' }).click();
    await page.getByRole('button', { name: 'Report a problem' }).click();
    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    // A panel from the bottom of the screen, at most 90% of it high; its body scrolls, its title bar and footer stay.
    const foot = dialog.locator('.relay-dialog-foot');
    const body = dialog.locator('.relay-dialog-body');
    const send = dialog.getByRole('button', { name: 'Send report' });
    // Measured once it has slid up.
    await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
    const box = (await dialog.boundingBox())!;
    expect(Math.abs(box.y + box.height - 640)).toBeLessThanOrEqual(1);
    expect(box.height).toBeLessThanOrEqual(640 * 0.9 + 1);
    expect(box.width).toBe(390);
    expect(await body.evaluate((el) => el.scrollHeight > el.clientHeight + 100)).toBe(true);
    /** The footer at the dialog's bottom, Send in view, and the footer over what scrolls under it. */
    const atBottom = async () => {
      const d = (await dialog.boundingBox())!;
      const f = (await foot.boundingBox())!;
      expect(Math.abs(f.y + f.height - (d.y + d.height))).toBeLessThanOrEqual(1);
      await expect(send).toBeInViewport({ ratio: 1 });
      expect(
        await foot.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.left + 4, r.top + 4));
        }),
      ).toBe(true);
    };
    await atBottom();

    // Sent from the top of the dialog: what that did shows in the footer, in view.
    await dialog.getByRole('textbox', { name: 'Details' }).fill('The export drops the last row.');
    await body.evaluate((el) => (el.scrollTop = 0));
    await send.click();
    await expect.poll(async () => (await caught()).opened.length).toBe(1);
    await expect(foot.getByRole('status')).toContainText('Your mail app is open');
    await expect(foot.getByRole('status')).toBeInViewport({ ratio: 1 });
    expect(await body.evaluate((el) => el.scrollTop)).toBe(0);
    await atBottom();

    // Scrolled halfway and to the end, it stays.
    await body.evaluate((el) => (el.scrollTop = (el.scrollHeight - el.clientHeight) / 2));
    await atBottom();
    await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await atBottom();
    // Its title bar too, with Close.
    await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  });

  // By touch, from the narrowest phone to a large one, in both languages (design language 4 and 10.1).
  for (const lang of ['en', 'zh-TW'] as const) {
    test.describe(`by touch, in ${lang}`, () => {
      test.use({ lang, hasTouch: true, isMobile: true });
      test.skip(({ browserName }) => browserName === 'firefox', 'no mobile emulation in Firefox');

      test("Close is every panel's small button with a finger's reach, and the report's and the star's buttons keep to one line", async ({
        page,
      }) => {
        const m = lang === 'en' ? en : zhTW;
        const fromSidebar = async (name: string) => {
          if (!(await page.locator('.app.sidebar-open').count())) await page.getByRole('button', { name: m.app.openSidebar }).tap();
          await page.locator('.sidebar').getByRole('button', { name }).tap();
        };
        /** Close as small as a panel's (28px), its 44px reach up over it and a little under it, and a tap above it closes. */
        const closesAsEveryPanel = async (dialog: Locator) => {
          await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
          const close = dialog.getByRole('button', { name: m.common.close });
          const reach = await close.evaluate((el) => {
            const r = el.getBoundingClientRect();
            const x = r.left + r.width / 2;
            const hits = (y: number) => el.contains(document.elementFromPoint(x, y));
            return { height: r.height, after: getComputedStyle(el, '::after').height, above: hits(r.top - 12), under: hits(r.bottom + 2) };
          });
          expect(reach.height).toBeLessThan(30);
          expect(reach).toMatchObject({ after: '44px', above: true, under: true });
          const box = (await close.boundingBox())!;
          await page.touchscreen.tap(box.x + box.width / 2, box.y - 10);
          await expect(dialog).toBeHidden();
        };
        /** Its items on one line: each one's middle at the first one's, none cut. */
        const oneLine = (row: Locator) =>
          row.evaluate((el) => {
            const mids = [...el.children].map((c) => c.getBoundingClientRect()).map((r) => r.top + r.height / 2);
            const cut = [...el.querySelectorAll('*')].some((c) => c.scrollWidth > c.clientWidth + 1 && c.clientWidth > 1);
            return mids.every((y) => Math.abs(y - mids[0]!) <= 1) && !cut && el.scrollWidth <= el.clientWidth;
          });

        for (const width of [320, 360, 412]) {
          await page.setViewportSize({ width, height: 800 });
          await fromSidebar(m.sidebar.report);
          const report = page.getByRole('dialog', { name: m.report.title });
          await expect(report).toBeVisible();
          // No mail app? Send with Gmail, Copy report: one line, Copy report by its icon alone where narrow.
          const alt = report.locator('.report-alt');
          await expect(alt.getByRole('button', { name: m.report.gmail })).toBeVisible();
          await expect(alt.getByRole('button', { name: m.report.copy })).toBeVisible();
          expect(await oneLine(alt), `report at ${width}`).toBe(true);
          await closesAsEveryPanel(report);

          await fromSidebar(m.sidebar.star);
          const star = page.getByRole('dialog', { name: m.star.title });
          await expect(star).toBeVisible();
          // A panel from the bottom, the screen's width: Later and Star it on GitHub on one line.
          const foot = star.locator('.relay-dialog-foot');
          await expect(foot.getByRole('button', { name: m.star.later })).toBeVisible();
          await expect(foot.getByRole('link', { name: m.star.open })).toBeVisible();
          expect(await oneLine(foot), `star at ${width}`).toBe(true);
          await closesAsEveryPanel(star);
        }
      });
    });
  }

  test('a report too long for the mail link goes on the clipboard, and the mail says to paste it', async ({ page }) => {
    const caught = await catchMail(page);
    await page.getByRole('button', { name: 'Report a problem' }).click();
    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    const description = `A long log:\n${'line of the log\n'.repeat(200)}`.trim();
    await dialog.getByRole('textbox', { name: 'Details' }).fill(description);
    await dialog.getByRole('button', { name: 'Send report' }).click();
    await expect(dialog.getByRole('status')).toContainText('it is on the clipboard: paste it into the mail');

    await expect.poll(async () => (await caught()).opened.length).toBe(1);
    const { opened, copied } = await caught();
    expect(opened[0]!.length).toBeLessThanOrEqual(MAILTO_MAX);
    const mail = parseMailto(opened[0]!);
    expect(mail.subject).toBe('[Harness Relay] Problem: A long log:');
    expect(mail.body).toBe('(The report was too long for the link and is on the clipboard: paste it here.)');
    // The whole report is on the clipboard instead.
    expect(copied).toHaveLength(1);
    expect(copied[0]).toContain(`To: ${REPORT_EMAIL}\nSubject: [Harness Relay] Problem: A long log:\n\n${description}\n\n---\n`);

    // Gmail's link has room for it.
    await dialog.getByRole('button', { name: 'Send with Gmail' }).click();
    await expect.poll(async () => (await caught()).opened.length).toBe(2);
    expect(parseGmail((await caught()).opened[1]!).body).toContain(description);
  });

  test('screenshots added must be uploaded or removed before the mail can go', async ({ page }) => {
    await page.getByRole('button', { name: 'Report a problem' }).click();
    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    await dialog.getByRole('textbox', { name: 'Details' }).fill('The button is cut off.');
    const send = dialog.getByRole('button', { name: 'Send report' });
    await expect(send).toBeEnabled();

    // What is not an image is not taken.
    const picker = dialog.locator('input[type="file"]');
    await picker.setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
    await expect(dialog.getByRole('status')).toContainText('"notes.txt" is not a PNG, JPEG or WebP image');
    await expect(dialog.getByRole('img', { name: 'Screenshot 1' })).toHaveCount(0);

    await picker.setInputFiles({ name: 'screen.png', mimeType: 'image/png', buffer: PNG });
    await expect(dialog.getByRole('img', { name: 'Screenshot 1' })).toBeVisible();
    await expect(dialog.getByText('Upload the screenshots, or remove them, to send.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Upload screenshots' })).toBeEnabled();
    await expect(send).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Send with Gmail' })).toBeDisabled();

    await dialog.getByRole('button', { name: 'Remove screenshot 1' }).click();
    await expect(dialog.getByRole('img', { name: 'Screenshot 1' })).toHaveCount(0);
    await expect(send).toBeEnabled();
  });
});

test.describe('reporting a problem without GitHub', () => {
  // Screenshots go up through the user's gh, here the fake one, signed out.
  test.use({ serverEnv: { E2E_FAKE_SIGNED_OUT: 'gh' } });

  test('screenshots that cannot be uploaded say why, and the report goes without them', async ({ page, relay }) => {
    await page.getByRole('button', { name: 'Report a problem' }).click();
    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    await dialog.getByRole('textbox', { name: 'Details' }).fill('The button is cut off.');
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'screen.png', mimeType: 'image/png', buffer: PNG });
    await dialog.getByRole('button', { name: 'Upload screenshots' }).click();
    // The share dialog's help: sign in here, or with the terminal's command.
    const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
    await expect(help).toBeVisible();
    await expect(help.getByRole('button', { name: 'Sign in to GitHub' })).toBeVisible();
    await expect(help.getByText('gh auth login', { exact: true })).toBeVisible();
    await expect(help).toContainText('Then come back and press "Upload screenshots" again.');
    await expect(dialog.getByText('Or remove the screenshots, and drag them into the mail once it opens.')).toBeVisible();
    expect(relay.fakeLog().some((e) => e.cli === 'gh')).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Send report' })).toBeDisabled();

    await dialog.getByRole('button', { name: 'Remove screenshot 1' }).click();
    await expect(help).toBeHidden();
    await expect(dialog.getByRole('button', { name: 'Send report' })).toBeEnabled();
  });

  test("signs gh in from the report dialog with GitHub's code, then uploads the screenshots by itself", async ({ page, relay }) => {
    const ghCalls = () =>
      relay
        .fakeLog()
        .filter((e) => e.cli === 'gh')
        .map((e) => e.args ?? []);
    await page.getByRole('button', { name: 'Report a problem' }).click();
    const dialog = page.getByRole('dialog', { name: "Tell us what's not working" });
    await dialog.getByRole('textbox', { name: 'Details' }).fill('The button is cut off.');
    await dialog.locator('input[type="file"]').setInputFiles({ name: 'screen.png', mimeType: 'image/png', buffer: PNG });
    await dialog.getByRole('button', { name: 'Upload screenshots' }).click();
    const help = dialog.getByRole('alert').filter({ hasText: 'GitHub CLI (gh) is not signed in' });
    await help.getByRole('button', { name: 'Sign in to GitHub' }).click();
    await expect(help.getByRole('button', { name: /ABCD-1234/ })).toBeVisible();
    const uploads = () => ghCalls().filter((a) => a[0] === 'api' && a[1] === 'gists');
    expect(uploads()).toHaveLength(1);

    // Approved on GitHub: the help goes, and the dialog uploads the screenshots again by itself (the
    // fake gh then stops at the upload itself, which takes git: see e2e/README.md).
    writeFileSync(join(relay.root, 'fake-github', 'approve'), '');
    await expect(help).toBeHidden();
    await expect.poll(() => uploads().length).toBe(2);
    // Once only, however its questions about the sign-in come back.
    await page.waitForTimeout(3000);
    expect(uploads()).toHaveLength(2);
  });
});

/** A 1×1 PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

import { describe, expect, it } from 'vitest';
import { REPORT_SCREENSHOT_LIMITS, type AboutInfo, type ProviderStatus } from '../src/shared/types';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import {
  EMPTY_REPORT,
  GMAIL_MAX,
  MAILTO_MAX,
  REPORT_EMAIL,
  fitLink,
  gmailUrl,
  infoLines,
  mailtoUrl,
  reportBody,
  reportReady,
  reportState,
  countsAsSent,
  sentLinks,
  uploadUnlinked,
  reportSubject,
  reportText,
  screenshotProblem,
  ShotUploads,
  type ReportDraft,
} from '../src/web/report';

const about: AboutInfo = { version: '2026-11-10', desktop: true, os: 'darwin 25.6.0 (arm64)', node: 'v24.1.0' };
const status = (provider: ProviderStatus['provider'], installed: boolean, version?: string): ProviderStatus => ({
  provider,
  installed,
  bin: `/Users/someone/bin/${provider}`,
  version,
  auth: { loggedIn: true, account: 'someone@example.com' },
  usingStoredApiKey: false,
  // The accounts' names and sign-ins never go along with a report.
  accounts: [],
});
const providers = [status('claude', true, '2.1.3 (Claude Code)'), status('codex', false), status('grok', true)];
const draft = (d: Partial<ReportDraft> = {}): ReportDraft => ({ ...EMPTY_REPORT, description: 'It froze after I pressed Send.', ...d });

describe('infoLines', () => {
  it('names the version, how it runs, the system, the browser, each CLI and the language', () => {
    expect(infoLines({ about, providers, userAgent: 'Mozilla/5.0 Test', lang: 'en' }, en)).toEqual([
      'Harness Relay: 2026-11-10 · desktop app',
      'OS: darwin 25.6.0 (arm64)',
      'Node.js: v24.1.0',
      'Browser: Mozilla/5.0 Test',
      'Anthropic Claude Code: 2.1.3 (Claude Code)',
      'OpenAI Codex: not installed',
      'xAI Grok: installed',
      'Language: en',
    ]);
  });

  it('names a CLI too old to run with its version and the one it needs (its version alone said nothing was wrong)', () => {
    const old = { ...status('codex', false, '0.27.0'), tooOld: '0.100.0' };
    expect(infoLines({ providers: [old], userAgent: '', lang: 'en' }, en)[0]).toBe(
      'OpenAI Codex: 0.27.0 (too old: needs 0.100.0 or later)',
    );
    expect(infoLines({ providers: [old], userAgent: '', lang: 'zh-TW' }, zhTW)[0]).toBe('OpenAI Codex：0.27.0（太舊，需要 0.100.0 以上）');
  });

  it("never names the user's files or accounts", () => {
    const text = infoLines({ about, providers, userAgent: '', lang: 'en' }, en).join('\n');
    expect(text).not.toContain('/Users/someone');
    expect(text).not.toContain('someone@example.com');
  });

  it('goes without what the server could not say, in the UI language', () => {
    expect(infoLines({ providers: [], userAgent: '', lang: 'zh-TW' }, zhTW)).toEqual(['介面語言：zh-TW']);
    // Known to be missing (the server did not answer): said so in the mail, not left out without a word.
    expect(infoLines({ about: null, providers: [], userAgent: '', lang: 'en' }, en)).toEqual([
      `Harness Relay: ${en.report.info.unknown}`,
      'Language: en',
    ]);
    expect(
      infoLines({ about: { ...about, desktop: false, version: 'source (92449c7)' }, providers: [], userAgent: '', lang: 'zh-TW' }, zhTW)[0],
    ).toBe('Harness Relay：source (92449c7) · 網頁版');
  });
});

describe('the mail', () => {
  it('needs a description, not a subject', () => {
    expect(reportReady(draft({ description: '  \n ' }))).toBe(false);
    expect(reportReady(draft({ subject: '' }))).toBe(true);
  });

  it('takes its subject from what was typed, else the first line of the description', () => {
    expect(reportSubject(draft({ subject: '  Frozen   chat ', kind: 'bug' }), en)).toBe('[Harness Relay] Problem: Frozen chat');
    expect(reportSubject(draft({ description: '\nFirst line\nSecond line', kind: 'idea' }), en)).toBe('[Harness Relay] Idea: First line');
    expect(reportSubject(draft({ description: '中'.repeat(80) }), zhTW)).toBe(`[Harness Relay] 問題：${'中'.repeat(60)}…`);
  });

  it('holds the description, its kind and the details, then says where screenshots go', () => {
    const info = ['OS: darwin'];
    expect(reportBody(draft({ kind: 'other' }), info, en)).toBe(
      'It froze after I pressed Send.\n\n---\nType: Other\nOS: darwin\n\n(Drag screenshots into this mail.)',
    );
  });

  it('links to the screenshots uploaded, in place of saying where to drag them', () => {
    const gist = 'https://gist.github.com/someone/f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff';
    expect(reportBody(draft({ kind: 'bug' }), ['OS: darwin'], en, gist)).toBe(
      `It froze after I pressed Send.\n\n---\nType: Problem\nOS: darwin\n\nScreenshots: ${gist}`,
    );
    expect(reportBody(draft(), [], zhTW, gist)).toContain(`截圖：${gist}`);
    expect(reportBody(draft(), [], zhTW, gist)).not.toContain(zhTW.report.mail.screenshots);
  });

  it('can be copied whole, with where it goes', () => {
    expect(reportText(REPORT_EMAIL, 'S', 'B', en)).toBe(`To: ${REPORT_EMAIL}\nSubject: S\n\nB`);
  });
});

describe('screenshots', () => {
  const { maxFiles, maxBytes } = REPORT_SCREENSHOT_LIMITS;
  it('takes PNG, JPEG and WebP images up to the limits, pasted ones too (they have no name)', () => {
    for (const type of ['image/png', 'image/jpeg', 'image/webp']) expect(screenshotProblem({ type, size: 1000 }, 0)).toBeUndefined();
    for (const name of ['a.png', 'b.JPG', 'c.jpeg', 'd.webp', 'image'])
      expect(screenshotProblem({ type: 'image/jpeg', size: 1, name }, 0)).toBeUndefined();
    expect(screenshotProblem({ type: 'image/png', size: maxBytes }, maxFiles - 1)).toBeUndefined();
  });

  it('says why one cannot be added: one too many first, then its kind, then its size', () => {
    expect(screenshotProblem({ type: 'image/png', size: 1 }, maxFiles)).toBe('tooMany');
    expect(screenshotProblem({ type: 'application/pdf', size: maxBytes + 1 }, 0)).toBe('notImage');
    expect(screenshotProblem({ type: 'image/svg+xml', size: 1 }, 0)).toBe('notImage');
    // Not a GIF, nor a JPEG saved as .jfif (browsers call it image/jpeg).
    expect(screenshotProblem({ type: 'image/gif', size: 1 }, 0)).toBe('notImage');
    expect(screenshotProblem({ type: 'image/jpeg', size: 1, name: 'photo.jfif' }, 0)).toBe('notImage');
    expect(screenshotProblem({ type: 'image/jpeg', size: 1, name: 'photo.JFIF' }, 0)).toBe('notImage');
    expect(screenshotProblem({ type: 'image/jpeg', size: 1, name: 'photo.jpe' }, 0)).toBe('notImage');
    expect(screenshotProblem({ type: '', size: 1 }, 0)).toBe('notImage');
    expect(screenshotProblem({ type: 'image/png', size: maxBytes + 1 }, 0)).toBe('tooLarge');
  });
});

describe('mail links', () => {
  it('encode the subject and the text, with CRLF line breaks in a mailto link', () => {
    expect(mailtoUrl(REPORT_EMAIL, 'A & B?', 'one\ntwo')).toBe(`mailto:${REPORT_EMAIL}?subject=A%20%26%20B%3F&body=one%0D%0Atwo`);
    expect(gmailUrl(REPORT_EMAIL, '問題', 'one\ntwo')).toBe(
      `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(REPORT_EMAIL)}&su=%E5%95%8F%E9%A1%8C&body=one%0Atwo`,
    );
  });

  it('carry the whole report when it fits', () => {
    const make = (s: string, b: string) => mailtoUrl(REPORT_EMAIL, s, b);
    expect(fitLink(make, 'S', 'short', 'PASTE', MAILTO_MAX)).toEqual({ url: make('S', 'short'), cut: false });
  });

  it('say to paste a report too long for them, and stay short enough', () => {
    const make = (s: string, b: string) => mailtoUrl(REPORT_EMAIL, s, b);
    const body = '當機了'.repeat(200);
    const link = fitLink(make, 'S', body, 'PASTE', MAILTO_MAX);
    expect(link).toEqual({ url: make('S', 'PASTE'), cut: true });
    // A Gmail link takes more.
    expect(fitLink((s, b) => gmailUrl(REPORT_EMAIL, s, b), 'S', body, 'PASTE', GMAIL_MAX).cut).toBe(false);
  });

  it('shorten the subject when even the note does not fit, whole characters at a time', () => {
    const make = (s: string, b: string) => mailtoUrl(REPORT_EMAIL, s, b);
    const link = fitLink(make, '🐛'.repeat(300), 'x'.repeat(3000), 'PASTE', 500);
    expect(link.cut).toBe(true);
    expect(link.url.length).toBeLessThanOrEqual(500);
    const subject = decodeURIComponent(/subject=([^&]*)/.exec(link.url)![1]!);
    expect(subject.endsWith('…')).toBe(true);
    expect(subject).not.toContain('�');
    expect([...subject.slice(0, -1)].every((c) => c === '🐛')).toBe(true);
  });
});

describe('a report sent', () => {
  it('counts as sent through the mail app, Gmail, the clipboard or Copy report, not when the clipboard refused it', () => {
    for (const how of ['mail', 'gmail', 'cut', 'copied'] as const) expect(countsAsSent(how)).toBe(true);
    // The mail then holds only "paste here": closing must not forget what was typed, nor keep its upload as linked.
    expect(countsAsSent('cutCopyFailed')).toBe(false);
    expect(countsAsSent(undefined)).toBe(false);
  });
});

describe('the note after a report went', () => {
  it('says the mail links to the screenshots only when the upload there is now is the one it links to', () => {
    for (const how of ['mail', 'gmail', 'copied'] as const) expect(sentLinks(how, 'A', 'A')).toBe(true);
    // Sent without screenshots, then some uploaded: the mail does not link to them.
    expect(sentLinks('mail', 'B', undefined)).toBe(false);
    // Sent linking to A, then A removed and B uploaded.
    expect(sentLinks('copied', 'B', 'A')).toBe(false);
    expect(sentLinks('mail', undefined, undefined)).toBe(false);
    // The clipboard's notes say nothing of links.
    expect(sentLinks('cut', 'A', 'A')).toBe(false);
    expect(sentLinks(undefined, 'A', 'A')).toBe(false);
  });
});

describe('screenshots uploaded after the report went', () => {
  it('are pointed out, as no sent mail links to them and closing deletes them', () => {
    expect(uploadUnlinked('mail', 'B', undefined)).toBe(true);
    expect(uploadUnlinked('copied', 'B', 'A')).toBe(true);
    // Linked, not sent yet, or the clipboard refused the report (not sent): nothing to say.
    expect(uploadUnlinked('mail', 'A', 'A')).toBe(false);
    expect(uploadUnlinked(undefined, 'B', undefined)).toBe(false);
    expect(uploadUnlinked('cutCopyFailed', 'B', undefined)).toBe(false);
    expect(uploadUnlinked('mail', undefined, undefined)).toBe(false);
  });
});

describe('what the dialog lets the user do', () => {
  const draft = { ...EMPTY_REPORT, description: 'It froze' };
  const state = (o: Partial<Parameters<typeof reportState>[0]> = {}) =>
    reportState({ draft, shots: 0, uploaded: false, busy: false, aboutKnown: true, ...o });

  it('sends a description once the details that go along are known', () => {
    expect(state().ready).toBe(true);
    expect(state({ draft: EMPTY_REPORT }).ready).toBe(false);
    // Still loading: the mail would go without them.
    expect(state({ aboutKnown: false }).ready).toBe(false);
  });

  it('waits for screenshots added to be uploaded or removed, and for an upload or a removal under way', () => {
    expect(state({ shots: 2 })).toEqual({ editable: true, waiting: true, ready: false });
    expect(state({ shots: 2, uploaded: true })).toEqual({ editable: false, waiting: false, ready: true });
    expect(state({ shots: 2, busy: true })).toEqual({ editable: false, waiting: true, ready: false });
    expect(state({ shots: 2, uploaded: true, busy: true })).toEqual({ editable: false, waiting: false, ready: false });
  });
});

describe("a report's screenshots on GitHub", () => {
  const gist = { id: 'f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff', url: 'https://gist.github.com/someone/f0f1f2f3f4f5f6f7f8f9fafbfcfdfeff' };
  /** A server whose answers the test gives, one call at a time. */
  function fakeServer() {
    const calls: string[] = [];
    let answer: { ok: (v?: unknown) => void; fail: (e: unknown) => void } | undefined;
    const pending = <T>(what: string) =>
      new Promise<T>((ok, fail) => {
        calls.push(what);
        answer = { ok: ok as (v?: unknown) => void, fail };
      });
    const api = {
      upload: (images: string[]) => pending<typeof gist>(`upload ${images.join(',')}`),
      remove: (id: string) => pending<unknown>(`remove ${id}`),
      gone: (err: unknown) => (err as { status?: number }).status === 404,
    };
    return { api, calls, ok: (v?: unknown) => answer!.ok(v), fail: (e: unknown) => answer!.fail(e) };
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it('go up once however often asked, and are remembered once up: a dialog opened again shows them', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    let told = 0;
    uploads.subscribe(() => told++);
    const first = uploads.upload(async () => ['a', 'b']);
    const again = uploads.upload(async () => ['other']);
    expect(uploads.busy).toBe('upload');
    expect(uploads.pending).toBe(first);
    await flush();
    expect(server.calls).toEqual(['upload a,b']);
    server.ok(gist);
    expect(await first).toEqual(gist);
    expect(await again).toEqual(gist);
    expect(uploads.done).toEqual(gist);
    expect(uploads.busy).toBeUndefined();
    expect(told).toBeGreaterThanOrEqual(2);
    // Up already: nothing goes up again.
    expect(await uploads.upload(async () => ['c'])).toEqual(gist);
    expect(server.calls).toEqual(['upload a,b']);
  });

  it('can be uploaded again after an upload that failed', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    const first = uploads.upload(async () => ['a']);
    await flush();
    server.fail(new Error('gh is missing'));
    await expect(first).rejects.toThrow('gh is missing');
    expect(uploads.done).toBeUndefined();
    expect(uploads.busy).toBeUndefined();
    const second = uploads.upload(async () => ['a']);
    await flush();
    server.ok(gist);
    expect(await second).toEqual(gist);
  });

  it('are forgotten once removed, also when the dialog closed meanwhile, and kept when the removal fails', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    const up = uploads.upload(async () => ['a']);
    await flush();
    server.ok(gist);
    await up;
    const removing = uploads.remove();
    expect(uploads.busy).toBe('remove');
    expect(uploads.remove()).toBe(removing); // once
    await flush();
    server.ok();
    await removing;
    expect(uploads.done).toBeUndefined();
    expect(server.calls).toEqual(['upload a', `remove ${gist.id}`]);

    const again = uploads.upload(async () => ['a']);
    await flush();
    server.ok(gist);
    await again;
    const failing = uploads.remove();
    await flush();
    server.fail(Object.assign(new Error('could not delete'), { status: 502 }));
    await expect(failing).rejects.toThrow('could not delete');
    expect(uploads.done).toEqual(gist);
  });

  it('are forgotten when the server no longer knows the upload (it restarted), saying why', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    const up = uploads.upload(async () => ['a']);
    await flush();
    server.ok(gist);
    await up;
    const removing = uploads.remove();
    await flush();
    server.fail(Object.assign(new Error('delete it on GitHub'), { status: 404 }));
    await expect(removing).rejects.toThrow('delete it on GitHub');
    expect(uploads.done).toBeUndefined();
  });

  it('are forgotten once the report is sent, and stay on GitHub when its mail links to them', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    const up = uploads.upload(async () => ['a']);
    await flush();
    server.ok(gist);
    await up;
    uploads.sent(); // the mail links to them
    uploads.forget();
    expect(uploads.done).toBeUndefined();
    expect(await uploads.remove()).toBeUndefined();
    expect(server.calls).toEqual(['upload a']);
  });

  it('are deleted when forgotten if no sent mail links to them (uploaded after the mail went)', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    uploads.sent(); // sent without screenshots
    const up = uploads.upload(async () => ['a']);
    await flush();
    server.ok(gist);
    await up;
    uploads.forget(); // the dialog closed
    expect(uploads.done).toBeUndefined();
    expect(server.calls).toEqual(['upload a', `remove ${gist.id}`]);
  });

  it('say which upload the last sent mail links to, telling the dialog each time it is sent', async () => {
    const uploads = new ShotUploads({ upload: async () => gist, remove: async () => undefined, gone: () => false });
    let told = 0;
    uploads.subscribe(() => told++);
    uploads.sent();
    expect(told).toBe(1);
    expect(uploads.linkedId).toBeUndefined();
    await uploads.upload(async () => ['a']);
    expect(uploads.linkedId).toBeUndefined(); // uploaded after the mail went
    uploads.sent();
    expect(uploads.linkedId).toBe(gist.id);
  });

  it('keep only the upload the last sent mail links to', async () => {
    const other = { ...gist, id: 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf' };
    const removed: string[] = [];
    const uploads = new ShotUploads({
      upload: async (images) => (images[0] === 'a' ? gist : other),
      remove: async (id) => removed.push(id),
      gone: () => false,
    });
    await uploads.upload(async () => ['a']);
    uploads.sent(); // linked
    await uploads.remove(); // removed anyway, by hand
    await uploads.upload(async () => ['b']);
    uploads.sent(); // sent again: this one is linked now
    uploads.forget();
    expect(removed).toEqual([gist.id]);
  });

  it('belong to no report when their upload ends after the report was sent: their gist is deleted again', async () => {
    const server = fakeServer();
    const uploads = new ShotUploads(server.api);
    const up = uploads.upload(async () => ['a']);
    await flush();
    uploads.forget(); // sent, and the dialog closed
    expect(uploads.busy).toBeUndefined();
    expect(uploads.pending).toBeUndefined();
    server.ok(gist);
    await up;
    await flush();
    expect(uploads.done).toBeUndefined();
    expect(server.calls).toEqual(['upload a', `remove ${gist.id}`]);
  });

  it("keep the next report's upload when a removal for the one before ends after it was sent", async () => {
    const other = { ...gist, id: 'a0a1a2a3a4a5a6a7a8a9aaabacadaeaf' };
    let finishRemoval: () => void = () => {};
    const uploads = new ShotUploads({
      upload: async (images) => (images[0] === 'a' ? gist : other),
      remove: () => new Promise<void>((done) => (finishRemoval = done)),
      gone: () => false,
    });
    await uploads.upload(async () => ['a']);
    const removing = uploads.remove();
    uploads.forget(); // sent, and the dialog closed
    await uploads.upload(async () => ['b']);
    expect(uploads.done).toEqual(other);
    finishRemoval(); // the removal for the report before ends now
    await removing;
    expect(uploads.done).toEqual(other);
    expect(uploads.busy).toBeUndefined();
  });
});

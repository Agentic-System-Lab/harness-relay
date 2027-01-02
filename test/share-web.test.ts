import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  SHARE_FILES_MAX,
  SHARE_FILES_MAX_BYTES,
  SHARE_FILE_MAX_BYTES,
  SHARE_FILE_LINKS_MAX,
  SHARE_FILE_URL_MAX,
  SHARE_MAX_BYTES,
  type ChatMessage,
  type Provider,
  type ShareFileInfo,
  type SideFollowUpThread,
} from '../src/shared/types';
import { fileLinkCount, fileLinksIn, megabytesOver, replaceFileLinks, shareFileHref, shareSize } from '../src/shared/share';
import {
  HARNESS_RELAY_URL,
  anchorPlan,
  chosenFileRefs,
  defaultFileSelection,
  fileLinkRoom,
  fileRefOf,
  fileRefsOf,
  fileSelection,
  filesGistUrl,
  cssWithoutKatex,
  isKatexCss,
  linkedFileRefs,
  looksSecret,
  nextFileSelection,
  messageElements,
  SHARE_CSP,
  SHARE_DECISIONS,
  SHARE_DROP,
  SHARE_CSS,
  SHARE_FOCUS_FOLD,
  SHARE_FOLD,
  SHARE_KEEP_BUTTONS,
  SHARE_WIDEST,
  shareFocusDigest,
  shareFocusFold,
  shareFocusFolds,
  shareFold,
  shareRoleFolds,
  type FocusFoldElement,
  type FoldElement,
  stillStreaming,
  byteLength,
  escapeHtml,
  fitSharePage,
  keepImages,
  linkKept,
  messagesUpTo,
  shareDecision,
  shareDocument,
  shareFooter,
  shareInfoBar,
  shareMemberProfileModal,
  shareQuotes,
  shareReviewLinks,
  shareScope,
  shareSideFollowUpPanel,
  shareAgents,
  shareSummary,
  clip,
  plainLine,
  SHARE_CARD_PREFIX,
  SHARE_OPENING_CHARS,
  ghHelpView,
  ghLoginCommand,
  ghProblem,
  GH_LINKS,
} from '../src/web/share';
import { itemHref } from '../src/web/route';
import { quoteElementId, scrollToCenter } from '../src/web/review';
import { resolveMemberProfileView } from '../src/web/avatars';
import { SHARE_PROFILE_CLOSE_ID } from '../src/shared/avatar';
import { en } from '../src/web/locales/en';
import { zhTW } from '../src/web/locales/zh-TW';
import { SITE } from './site-pages';

const msg = (id: string): ChatMessage =>
  ({ id, author: { kind: 'user' }, parts: [], status: 'done', createdAt: 0 }) as unknown as ChatMessage;

describe('what a shared page holds', () => {
  it('is every message, or those up to and including one reply', () => {
    const all = [msg('a'), msg('b'), msg('c')];
    expect(messagesUpTo(all)?.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(messagesUpTo(all, 'b')?.map((m) => m.id)).toEqual(['a', 'b']);
  });

  it('is nothing, never the whole conversation, once the reply it is up to is gone', () => {
    expect(messagesUpTo([msg('a'), msg('b')], 'retried')).toBeUndefined();
  });

  it('takes only message elements in conversation order, including system cards', () => {
    const el = (cls: string) => ({ cls, classList: { contains: (name: string) => cls.split(' ').includes(name) } });
    const messages = [
      'msg-user',
      'msg-system with-card',
      'plan-card',
      'msg-agent passed',
      'msg-agent focus-folded',
      'plan-card review-card',
      'plan-card checks-card',
    ];
    for (const preview of ['preview-ready', 'preview-ready not-ready']) {
      // Nor focus reading's line where the user left off, nor its digest after the round (src/web/focus.ts),
      // nor a project task's purpose note above the messages (ChatView).
      const items = [
        'msg-system task-purpose-note',
        messages[0]!,
        'question-usage',
        ...messages.slice(1, 3),
        'branch-divider',
        'revisit-divider',
        ...messages.slice(3),
        preview,
        'focus-digest',
      ];
      expect(messageElements(items.map(el)).map((x) => x.cls)).toEqual(messages);
    }
  });

  it('waits for a reply still being written', () => {
    const live = { ...msg('b'), status: 'streaming' } as ChatMessage;
    expect(stillStreaming([msg('a'), live])).toBe(true);
    expect(stillStreaming([msg('a'), msg('b')])).toBe(false);
  });

  it("leaves out the app's own elements by the class names its components really use", () => {
    const dir = join(__dirname, '../src/web/components');
    const source = readdirSync(dir)
      .filter((f) => f.endsWith('.tsx'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .join('\n');
    // A renamed class would let tool calls or thinking onto shared pages without a word.
    for (const cls of [...SHARE_DROP.map((s) => s.slice(1)), ...SHARE_KEEP_BUTTONS]) {
      // A whole class name: `todo` must not pass on `todo-head`.
      expect(source, cls).toMatch(new RegExp(`className=\\{?["'\`][^"'\`]*(?<![\\w-])${cls}(?![\\w-])`));
    }
  });

  it('leaves out tool calls and thinking, the app-only controls, and the header badges', () => {
    for (const s of [
      '.tool-group',
      '.approval-card',
      '.approval-done',
      '.approval-group',
      '.todo',
      '.memory-card',
      '.memory-recalled',
      '.changes-card',
      '.chat-head-actions',
      '.file-missing',
      '.plan-ask-save',
      '.plan-next',
      '.plan-diagnostic',
      // Mode and rounds, the file permission and the schedule; the full-access warning beside the title.
      '.chat-head-badges',
      '.head-warning',
      // A branch's line naming the conversation it comes from (a link into the app).
      '.branch-divider',
    ]) {
      expect(SHARE_DROP).toContain(s);
    }
  });

  it('leaves out the secrets, fixed command, interactive command and hand-over cards, whatever they hold', () => {
    const dir = join(__dirname, '../src/web/components');
    for (const file of ['HandoffCards.tsx', 'HandoverCard.tsx']) {
      const source = readFileSync(join(dir, file), 'utf8');
      const sections = [...source.matchAll(/<section\s+className=\{?[`"']([^`"']*)/g)].map((m) => m[1]!);
      expect(sections.length, file).toBeGreaterThan(0);
      // Each card's own box is one a shared page drops: its names, proposals, runs and notes stay in the app.
      for (const cls of sections)
        expect(
          SHARE_DROP.some((d) => cls.split(/\s+/).includes(d.slice(1))),
          `${file}: ${cls}`,
        ).toBe(true);
    }
    expect(SHARE_DROP).toContain('.approval-done');
  });

  it('keeps the cards that waited for a decision, neutral, by the class names their components use: not the secrets, command or hand-over cards', () => {
    const dir = join(__dirname, '../src/web/components');
    const item = readFileSync(join(dir, 'MessageItem.tsx'), 'utf8');
    // The outbox item waiting for Confirm and send (including tool-request cards), and the permission request.
    expect(item).toContain(
      "className={`outbox-card outbox-${part.status}${waiting ? ' decision-card' : ''}${toolReq ? ' tool-request-card' : ''}`}",
    );
    expect(item).toContain("className={`approval-card${reviewing ? ' reviewing' : ''}`}");
    expect(SHARE_DECISIONS).toEqual(['.outbox-card.decision-card', '.approval-card:not(.reviewing):not(.handover-card)']);
    // The other cards that share their classes are never one of them.
    for (const file of ['HandoffCards.tsx', 'HandoverCard.tsx']) {
      const source = readFileSync(join(dir, file), 'utf8');
      expect(source, file).not.toContain('decision-card');
    }
    expect(readFileSync(join(dir, 'HandoverCard.tsx'), 'utf8')).toContain('className="approval-card handover-card"');
    // What they become is not something a shared page leaves out.
    expect(SHARE_DROP.some((d) => ['.share-decision', '.share-info'].includes(d))).toBe(false);
  });

  it('shows a card that waited as it was, grey, never asking its reader: its kind, "Was waiting for a decision", its buttons disabled', () => {
    for (const [lang, t] of [
      ['en', en],
      ['zh-TW', zhTW],
    ] as const) {
      const card = shareDecision({
        label: t.outbox.label('Claude'),
        icon: '✉',
        waited: t.share.page.waited,
        buttons: [t.outbox.send, t.outbox.discard],
        copy: t.share.page.copy,
      });
      expect(card, lang).toContain(`<span class="approval-waiting">${escapeHtml(t.share.page.waited)}</span>`);
      expect(card, lang).not.toContain(t.outbox.status.pending);
      expect(card, lang).not.toContain('decision-card');
      // Every button there, and none to press.
      const buttons = [...card.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]);
      expect(buttons, lang).toHaveLength(2);
      for (const b of buttons) expect(b, lang).toMatch(/ disabled>$/);
      expect(card, lang).toContain(`<span class="share-copy-note">${escapeHtml(t.share.page.copy)}</span>`);
    }
    expect(en.share.page.waited).toBe('Was waiting for a decision');
    expect(zhTW.share.page.waited).toBe('當時等待決定');
    expect(zhTW.share.page.copy).toBe('這是分享的副本');
    // What it is given is text.
    const odd = shareDecision({ label: '<img src=x>', icon: '<b>', waited: 'W', buttons: ['<i>'], copy: 'C' });
    expect(odd).not.toMatch(/<(img|b|i)\b/);
  });

  it("opens with the conversation's title, the day it was shared and that it is a copy, and nothing else", () => {
    const bar = shareInfoBar({
      title: 'Weekly <summary>',
      shared: en.share.page.sharedOn('November 29, 2026'),
      copy: en.share.page.copy,
    });
    expect(bar).toBe(
      '<div class="share-info">' +
        '<strong class="share-info-title">Weekly &lt;summary&gt;</strong>' +
        '<span class="share-info-date">Shared on November 29, 2026</span>' +
        '<span class="share-info-copy">This is a shared copy</span>' +
        '</div>',
    );
    const zh = shareInfoBar({
      title: '本週會議摘要',
      shared: zhTW.share.page.sharedOn('2026年11月29日'),
      copy: zhTW.share.page.copy,
    });
    expect(zh).toContain('<span class="share-info-date">分享於 2026年11月29日</span>');
    expect(zh).toContain('<span class="share-info-copy">這是分享的副本</span>');
    // No link to start a team of one's own (the viewer takes it out of pages shared before: RETIRED in
    // site/assets/share.js), in either language, nor words left for one.
    for (const b of [bar, zh]) {
      expect(b).not.toContain('<a');
      expect(b).not.toContain('share-info-own');
    }
    expect(Object.keys(en.share.page)).not.toContain('own');
    expect(Object.keys(zhTW.share.page)).not.toContain('own');
    // The day as each language writes it.
    const day = new Date(2026, 10, 29, 9);
    expect(new Intl.DateTimeFormat('zh-TW', { dateStyle: 'long' }).format(day)).toBe('2026年11月29日');
    expect(new Intl.DateTimeFormat('en', { dateStyle: 'long' }).format(day)).toBe('November 29, 2026');
  });

  it('keeps only links that go somewhere outside the app', () => {
    expect(linkKept('https://example.com/a')).toBe(true);
    expect(linkKept('mailto:me@example.com')).toBe(true);
    expect(linkKept('/api/conversations/x/messages/y/download?path=a.txt')).toBe(false);
    expect(linkKept('javascript:alert(1)')).toBe(false);
    expect(linkKept(null)).toBe(false);
  });
});

describe("the lead agent's review on a shared page", () => {
  const review = (id: string, status: 'ready' | 'failed', highlights: NonNullable<ChatMessage['review']>['highlights']): ChatMessage =>
    ({
      id,
      author: { kind: 'system' },
      parts: [],
      status: 'done',
      createdAt: 0,
      review: { status, lead: { provider: 'claude' }, highlights },
    }) as ChatMessage;
  const messages = [
    msg('q'),
    { ...msg('r1'), author: { kind: 'agent', agentId: 'a' } } as ChatMessage,
    review('rev', 'ready', [
      { kind: 'risk', note: 'Check it.', messageId: 'r1', agentName: 'Claude', quote: 'Hello from Claude' },
      { kind: 'note', note: 'All of them.' },
      { kind: 'decision', note: 'Yours.', messageId: 'r1', agentName: 'Claude' },
      { kind: 'verify', note: 'Gone since.', messageId: 'gone', agentName: 'Codex', quote: 'lost words' },
      { kind: 'conflict', note: 'Unnamed.', messageId: 'r1', quote: 'from' },
    ]),
    review('failed', 'failed', [{ kind: 'risk', note: 'x', messageId: 'r1', agentName: 'Claude', quote: 'Hello' }]),
  ];

  it("marks the words each ready review quotes in the reply they come from, under ids of the review's points", () => {
    expect(shareQuotes(messages)).toEqual([
      { id: 'quote-rev-0', replyId: 'r1', quote: 'Hello from Claude', kind: 'risk' },
      { id: 'quote-rev-3', replyId: 'gone', quote: 'lost words', kind: 'verify' },
      { id: 'quote-rev-4', replyId: 'r1', quote: 'from', kind: 'conflict' },
    ]);
    expect(quoteElementId('rev', 0)).toBe('quote-rev-0');
  });

  it("links each point's @name to its words where they were marked, else to its reply on the page, else nowhere", () => {
    const links = shareReviewLinks(messages, new Set(['quote-rev-0', 'quote-rev-4']), new Set(['q', 'r1']));
    expect(links).toEqual([
      { reviewId: 'rev', index: 0, href: '#quote-rev-0' },
      // No words: its reply.
      { reviewId: 'rev', index: 2, href: '#msg-r1' },
      // A reply that is not on the page, and a point without an @name on its card, are left as they are.
    ]);
    // Words not found in the reply: the reply.
    expect(shareReviewLinks(messages, new Set(), new Set(['r1']))[0]).toEqual({ reviewId: 'rev', index: 0, href: '#msg-r1' });
  });
});

describe('jumping to the words a review point quotes', () => {
  const view = { top: 100, height: 600 };

  it('puts them in the middle of the view', () => {
    expect(scrollToCenter({ top: 1000, height: 20 }, view)).toBe(1000 + 10 - 400);
    expect(scrollToCenter({ top: 110, height: 20 }, view)).toBe(110 + 10 - 400);
  });

  it('starts words taller than most of the view near its top, so their first line shows', () => {
    expect(scrollToCenter({ top: 1000, height: 500 }, view)).toBe(1000 - 100 - 16);
  });
});

describe('fitting images in the page', () => {
  it('keeps them all when they fit', () => {
    expect(keepImages(100, [50, 50], 200)).toEqual([true, true]);
  });

  it('leaves out the largest first, and those it could not read', () => {
    expect(keepImages(100, [60, 90, 30], 200)).toEqual([true, false, true]);
    expect(keepImages(100, [undefined, 50], 200)).toEqual([false, true]);
    expect(keepImages(100, [150, 120], 200)).toEqual([false, false]);
  });

  it('cannot fit a page too large without images', () => {
    expect(keepImages(SHARE_MAX_BYTES + 1, [])).toBeNull();
  });
});

describe('fitting a page with its card', () => {
  const steps = (...at: (number | undefined)[][]) => {
    const asked: number[] = [];
    return { asked, sizesAt: (step: number) => (asked.push(step), at[step]!) };
  };

  it('keeps the card when the images leave room for it', () => {
    const s = steps([30, 30]);
    expect(fitSharePage({ base: 100, card: 20, steps: 3, sizesAt: s.sizesAt, limit: 200 })).toEqual({
      step: 0,
      keep: [true, true],
      card: true,
    });
    expect(s.asked).toEqual([0]);
  });

  it('keeps the images before the card: a picture of the conversation is worth more than a preview’s', () => {
    // The images fit as they are, the card on top would not: the card goes, nothing is made smaller.
    expect(fitSharePage({ base: 100, card: 20, steps: 3, sizesAt: steps([45, 45]).sizesAt, limit: 200 })).toEqual({
      step: 0,
      keep: [true, true],
      card: false,
    });
    // Made smaller only as far as the images need, and the card in what that leaves.
    const s = steps([150, 150], [40, 40], [10, 10]);
    expect(fitSharePage({ base: 100, card: 20, steps: 3, sizesAt: s.sizesAt, limit: 200 })).toEqual({
      step: 1,
      keep: [true, true],
      card: true,
    });
    expect(s.asked).toEqual([0, 1]);
  });

  it('leaves out the largest images at the smallest step, then keeps the card if it fits beside the rest', () => {
    const s = steps([150, 150], [120, 60], [110, 50]);
    expect(fitSharePage({ base: 100, card: 20, steps: 3, sizesAt: s.sizesAt, limit: 200 })).toEqual({
      step: 2,
      keep: [false, true],
      card: true,
    });
    expect(fitSharePage({ base: 100, card: 60, steps: 1, sizesAt: steps([110, 50]).sizesAt, limit: 200 })).toEqual({
      step: 0,
      keep: [false, true],
      card: false,
    });
  });

  it('has no card without one, keeps a page without images whole, and cannot fit one too large without them', () => {
    expect(fitSharePage({ base: 100, card: 0, steps: 2, sizesAt: steps([10]).sizesAt, limit: 200 })?.card).toBe(false);
    expect(fitSharePage({ base: 100, card: 20, steps: 2, sizesAt: steps([]).sizesAt, limit: 200 })).toEqual({
      step: 0,
      keep: [],
      card: true,
    });
    expect(fitSharePage({ base: 201, card: 0, steps: 2, sizesAt: steps([]).sizesAt, limit: 200 })).toBeNull();
    expect(fitSharePage({ base: SHARE_MAX_BYTES + 1, card: 0, steps: 1, sizesAt: () => [] })).toBeNull();
  });

  it('measures the page in UTF-8 bytes, as GitHub does', () => {
    expect(byteLength('abc')).toBe(3);
    expect(byteLength('分享')).toBe(6);
  });
});

describe("KaTeX's stylesheet on a shared page", () => {
  it('is left out, every rule of it, and nothing else: formulas are MathML there', () => {
    // KaTeX's rules, as the stylesheet lists them at the top level (`@font-face`, `.katex …`, its counters).
    const css = readFileSync(join(process.cwd(), 'node_modules/katex/dist/katex.min.css'), 'utf8');
    const rules: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '{') depth++;
      else if (css[i] === '}' && --depth === 0) {
        rules.push(css.slice(start, i + 1));
        start = i + 1;
      }
    }
    expect(rules.length).toBeGreaterThan(100);
    expect(rules.filter((r) => !isKatexCss(r))).toEqual([]);
    // The app's own rules for math stay, but those that style KaTeX's HTML.
    const app = readFileSync(join(process.cwd(), 'src/web/styles.css'), 'utf8');
    expect(app).toContain('.markdown .math-display {');
    expect(isKatexCss('.markdown .math-display { display: block; overflow-x: auto; }')).toBe(false);
    expect(isKatexCss('.markdown code { font-family: var(--mono); }')).toBe(false);
    expect(isKatexCss('.markdown .math .katex { font-size: 1.1em; }')).toBe(true);
  });

  it("leaves out only KaTeX's rules of a rule that groups them, keeping the app's beside them", () => {
    const media = (rules: string[]) => ({
      cssText: `@media (max-width: 720px) { ${rules.join(' ')} }`,
      cssRules: rules.map((cssText) => ({ cssText })),
    });
    const app = '.markdown .math-display { margin: 4px 0; }';
    const katex = '.markdown .math .katex { font-size: 1em; }';
    expect(cssWithoutKatex([{ cssText: '.a { color: red; }' }, { cssText: katex }, media([app, katex]), media([katex])])).toEqual([
      '.a { color: red; }',
      `@media (max-width: 720px) {\n${app}\n}`,
    ]);
    // Grouped twice over.
    const inner = media([katex, app]);
    expect(cssWithoutKatex([{ cssText: `@supports (display: grid) { ${inner.cssText} }`, cssRules: [inner] }])).toEqual([
      `@supports (display: grid) {\n@media (max-width: 720px) {\n${app}\n}\n}`,
    ]);
  });

  it("is replaced by the page's own rules for MathML, which load no font", () => {
    expect(SHARE_CSS).toContain("font-family: 'STIX Two Math', 'Cambria Math'");
    expect(SHARE_CSS).toContain('.markdown .math-long {');
    // An inline formula draws in its own place only.
    expect(SHARE_CSS).toMatch(/\.markdown \.math-inline math \{\s*clip-path: inset\(-0\.25em\);/);
    expect(SHARE_CSS).not.toMatch(/url\(|@font-face|@import/);
    expect(isKatexCss(SHARE_CSS)).toBe(false);
  });
});

describe('the shared page', () => {
  const page = shareDocument({
    lang: 'zh-TW',
    title: 'A <b>plan</b> & "more"',
    css: '.a{color:red}</style><script>x</script>',
    body: '<div class="chat"></div>',
    icon: 'data:image/svg+xml,%3Csvg%3E',
  });

  it('loads nothing from anywhere and runs no scripts', () => {
    expect(page).toContain(`<meta http-equiv="Content-Security-Policy" content="${SHARE_CSP}">`);
    expect(SHARE_CSP).toContain("default-src 'none'");
    expect(SHARE_CSP).not.toMatch(/script-src|https?:/);
    expect(page).not.toContain('</style><script>');
  });

  it('asks search engines to leave it out of their results and not follow its links', () => {
    expect(page).toContain('<meta name="robots" content="noindex, nofollow">');
    expect(page.indexOf('<meta name="robots"')).toBeLessThan(page.indexOf('</head>'));
  });

  it('is titled by the conversation, escaped', () => {
    expect(page).toContain('<title>A &lt;b&gt;plan&lt;/b&gt; &amp; &quot;more&quot; · Harness Relay</title>');
    expect(page).toContain('<html lang="zh-TW">');
    expect(page.startsWith('<!doctype html>')).toBe(true);
  });

  it('says what it is to link previews, before its styles, where the share links read it: its description and card', () => {
    const card = `${SHARE_CARD_PREFIX}iVBORw0KGgo=`;
    const doc = shareDocument({ lang: 'en', title: 't', css: '.a{}', body: '', description: ' Codex answered: is 1 < 2 & "so"? ', card });
    expect(doc).toContain('<meta name="description" content="Codex answered: is 1 &lt; 2 &amp; &quot;so&quot;?">');
    expect(doc).toContain(`<meta name="share-card" content="${card}">`);
    expect(doc.indexOf('name="share-card"')).toBeLessThan(doc.indexOf('<style>'));
    expect(doc.indexOf('name="description"')).toBeGreaterThan(doc.indexOf('<title>'));
    // Nothing when there is none, and a card only as base64 of a PNG: nothing in it can end the attribute.
    const none = shareDocument({ lang: 'en', title: 't', css: '', body: '', description: '  ' });
    expect(none).not.toContain('name="description"');
    expect(none).not.toContain('name="share-card"');
    for (const bad of [
      'data:image/svg+xml;base64,PHN2Zz4=',
      `${SHARE_CARD_PREFIX}iVBOR"><script>`,
      'https://example.com/c.png',
      SHARE_CARD_PREFIX,
    ])
      expect(shareDocument({ lang: 'en', title: 't', css: '', body: '', card: bad }), bad).not.toContain('name="share-card"');
  });

  it('takes an icon only as a data URL', () => {
    expect(page).toContain('<link rel="icon" href="data:image/svg+xml,%3Csvg%3E">');
    expect(shareDocument({ lang: 'en', title: 't', css: '', body: '', icon: 'https://evil.example/i.png' })).not.toContain('rel="icon"');
  });

  it("carries Harness Relay's name and logo, and a link icon beside the time; both link to its website", () => {
    const foot = shareFooter({
      logo: '<svg class="brand-logo"></svg>',
      icon: '<svg class="share"></svg>',
      tagline: 'A <group> chat',
      note: 'Shared <today>',
      siteLabel: 'Harness Relay\'s "website"',
    });
    expect(foot).toContain('<svg class="brand-logo"></svg><span>Harness Relay</span>');
    expect(foot).toContain('A &lt;group&gt; chat');
    // The logo and the icon go to the same place; the address itself is not shown.
    const links = [...foot.matchAll(/<a class="([^"]+)" href="([^"]+)"/g)].map((m) => [m[1], m[2]]);
    expect(links).toEqual([
      ['share-brand-name', HARNESS_RELAY_URL],
      ['share-brand-site', HARNESS_RELAY_URL],
    ]);
    expect(foot).not.toContain('>harnessrelay.app');
    // The icon follows the time, and is named for screen readers.
    expect(foot).toContain(
      '<span class="share-brand-shared"><span class="share-brand-note">Shared &lt;today&gt;</span>' +
        `<a class="share-brand-site" href="${HARNESS_RELAY_URL}" target="_blank" rel="noopener noreferrer" ` +
        'aria-label="Harness Relay\'s &quot;website&quot;" title="Harness Relay\'s &quot;website&quot;"><svg class="share"></svg></a></span>',
    );
    expect(HARNESS_RELAY_URL).toBe(SITE);
  });
});

/** A stylesheet's rules (comments aside): each rule's selectors, its declarations and the at-rules it is in. */
function cssRules(css: string): { at: string[]; selectors: string[]; decls: Record<string, string> }[] {
  const rules: { at: string[]; selectors: string[]; decls: Record<string, string> }[] = [];
  const open: string[] = [];
  let text = '';
  for (const ch of css.replace(/\/\*[\s\S]*?\*\//g, '')) {
    if (ch === '{') {
      open.push(text.trim().replace(/\s+/g, ' '));
      text = '';
    } else if (ch === '}') {
      const prelude = open.pop() ?? '';
      if (!prelude.startsWith('@')) {
        const decls = text
          .split(';')
          .map((d) => d.split(':'))
          .filter((d) => d.length > 1)
          .map(([k, ...v]) => [k!.trim(), v.join(':').trim().replace(/\s+/g, ' ')]);
        rules.push({
          at: open.filter((o) => o.startsWith('@')),
          selectors: prelude.split(',').map((x) => x.trim()),
          decls: Object.fromEntries(decls),
        });
      }
      text = '';
    } else {
      text += ch;
    }
  }
  return rules;
}

/** An element as shareRoleFolds() sees it, recording what it does to it. */
class FakeElement implements FoldElement {
  classes: Set<string>;
  inserted: string[] = [];
  removed = false;
  constructor(
    public tagName: string,
    cls = '',
    private attrs: Record<string, string> = {},
    public children: FakeElement[] = [],
  ) {
    this.classes = new Set(cls.split(' ').filter(Boolean));
  }
  classList = { contains: (name: string) => this.classes.has(name), remove: (name: string) => void this.classes.delete(name) };
  getAttribute(name: string): string | null {
    return this.attrs[name] ?? null;
  }
  insertAdjacentHTML(where: 'afterend', html: string): void {
    this.inserted.push(`${where} ${html}`);
  }
  remove(): void {
    this.removed = true;
  }
}

describe("a folded role's Show more on a shared page", () => {
  const words = { more: 'Show more', less: 'Show less' };
  /** A RoleText as it renders: its text, and its button when the role is long. */
  const role = (o: { folded: boolean; button?: 'shut' | 'open'; wrap?: boolean }) => {
    const text = new FakeElement('P', o.folded ? 'folded' : '');
    const button = o.button
      ? new FakeElement('BUTTON', 'show-more', { type: 'button', 'aria-expanded': String(o.button === 'open') })
      : undefined;
    const kids = button ? [o.wrap ? new FakeElement('DIV', '', {}, [button]) : button] : [];
    return { box: new FakeElement('DIV', 'role-text plan-member-role', {}, [text, ...kids]), text, button };
  };

  it('is a <details> that opens without a script, folded or open as it was on screen', () => {
    expect(shareFold({ open: false, ...words })).toBe(
      '<details class="share-fold"><summary class="show-more">' +
        '<span class="share-fold-more">Show more</span><span class="share-fold-less">Show less</span></summary></details>',
    );
    expect(shareFold({ open: true, more: 'm', less: 'l' })).toMatch(/^<details class="share-fold" open><summary /);
    expect(shareFold({ open: false, more: '<b>', less: '"x"' })).toContain('&lt;b&gt;</span><span class="share-fold-less">&quot;x&quot;');
    // The page runs no script: nothing here may need one.
    expect(shareFold({ open: false, more: 'a', less: 'b' })).not.toMatch(/<script|<button|<input|\son\w+=/i);
  });

  it('takes the place of the button of a role too long for any screen, folded or open as the role was on screen', () => {
    const shut = role({ folded: true, button: 'shut' });
    const open = role({ folded: false, button: 'open' });
    shareRoleFolds(
      [
        { box: shut.box, long: true },
        { box: open.box, long: true },
      ],
      words,
    );
    expect(shut.button!.inserted).toEqual([`afterend ${shareFold({ open: false, ...words })}`]);
    expect(open.button!.inserted).toEqual([`afterend ${shareFold({ open: true, ...words })}`]);
    expect([shut.button!.removed, open.button!.removed]).toEqual([true, true]);
    // The fold is SHARE_CSS's now, while the toggle is shut: the app's own would not open.
    expect([shut.text.classes.has('folded'), open.text.classes.has('folded')]).toEqual([false, false]);
  });

  it('shows a role whole when it fits in its lines on a wide enough screen: nothing to open there, and nothing cut on a narrower one', () => {
    // Folded on the sharer's narrow screen, but not at the chat's widest.
    const narrow = role({ folded: true, button: 'shut' });
    const short = role({ folded: true });
    shareRoleFolds(
      [
        { box: narrow.box, long: false },
        { box: short.box, long: false },
      ],
      words,
    );
    expect([narrow.text.classes.has('folded'), short.text.classes.has('folded')]).toEqual([false, false]);
    expect([narrow.button!.inserted, narrow.box.inserted, short.text.inserted]).toEqual([[], [], []]);
  });

  it("goes by the sharer's screen when a role could not be measured", () => {
    const folded = role({ folded: true, button: 'shut' });
    const short = role({ folded: true });
    shareRoleFolds([{ box: folded.box }, { box: short.box }], words);
    expect(folded.button!.inserted).toEqual([`afterend ${shareFold({ open: false, ...words })}`]);
    expect([short.text.classes.has('folded'), short.text.inserted]).toEqual([false, []]);
  });

  it('gives a role too long for any screen its toggle, folded, even without a button on screen', () => {
    const bare = role({ folded: true });
    shareRoleFolds([{ box: bare.box, long: true }], words);
    expect(bare.text.inserted).toEqual([`afterend ${shareFold({ open: false, ...words })}`]);
  });

  it("finds the role's button wherever it is in the role, and only that one", () => {
    const wrapped = role({ folded: true, button: 'shut', wrap: true });
    const other = new FakeElement('BUTTON', 'copy');
    wrapped.box.children.push(other);
    shareRoleFolds([{ box: wrapped.box, long: true }], words);
    expect(wrapped.button!.removed).toBe(true);
    expect(wrapped.button!.inserted).toHaveLength(1);
    expect([other.removed, other.inserted]).toEqual([false, []]);
  });

  it('folds the role by CSS alone while the toggle is shut, as the app folds it, and says what a click does', () => {
    const rules = cssRules(SHARE_CSS);
    const app = cssRules(readFileSync(join(__dirname, '../src/web/styles.css'), 'utf8'));
    const ruleFor = (list: typeof rules, selector: string) => list.filter((r) => r.selectors.includes(selector));
    const [fold] = ruleFor(rules, `.${SHARE_FOLD.box}:has(.share-fold:not([open])) p`);
    const [appFold] = ruleFor(app, `.${SHARE_FOLD.box} p.${SHARE_FOLD.folded}`);
    expect(fold?.decls).toEqual(appFold?.decls);
    expect(fold?.decls['-webkit-line-clamp']).toBe('var(--lines, 3)');
    // One of "Show more" and "Show less", never both.
    for (const s of ['.share-fold[open] .share-fold-more', '.share-fold:not([open]) .share-fold-less']) {
      expect(ruleFor(rules, s).map((r) => r.decls.display)).toEqual(['none']);
    }
    // The summary looks like the app's button: no disclosure triangle.
    expect(ruleFor(rules, '.share-fold > summary')[0]?.decls['list-style']).toBe('none');
    expect(ruleFor(rules, '.share-fold > summary::-webkit-details-marker')[0]?.decls.display).toBe('none');
  });

  it('shows the role whole, without the toggle, where :has() does not work', () => {
    const rules = cssRules(SHARE_CSS);
    const supports = '@supports selector(:has(*))';
    // Every rule that needs :has() is only where it works; there the toggle shows, elsewhere it does not.
    for (const r of rules.filter((r) => r.selectors.some((s) => s.includes(':has(')))) expect(r.at, r.selectors.join()).toEqual([supports]);
    const toggle = rules.filter((r) => r.selectors.includes('.share-fold'));
    expect(toggle.map((r) => [r.at, r.decls.display])).toEqual([
      [[], 'none'],
      [[supports], 'block'],
    ]);
  });

  it("is in every shared page, after the app's styles, whatever browser made it", () => {
    const page = shareDocument({ lang: 'en', title: 't', css: '.app{}', body: '' });
    const style = page.slice(page.indexOf('<style>'), page.indexOf('</style>'));
    expect(style.indexOf('.app{}')).toBeGreaterThan(0);
    expect(style.indexOf(SHARE_CSS)).toBeGreaterThan(style.indexOf('.app{}'));
  });

  it("measures the roles in a window wide enough for the page's widest layout", () => {
    const css = cssRules(readFileSync(join(__dirname, '../src/web/styles.css'), 'utf8'));
    const media = [...new Set(css.flatMap((r) => r.at))].filter((a) => a.startsWith('@media'));
    // Every width the layouts change at is in px, so each is counted below.
    for (const m of media.filter((m) => /width/.test(m))) expect(m).not.toMatch(/\d(\.\d+)?(em|rem|vw|vh|ch)\b/);
    // The window is short: no layout may go by its height or shape.
    for (const m of media) expect(m).not.toMatch(/height|aspect-ratio|orientation/);
    // No narrow layout is in force there, and no wider one is left out (`max-width: 820px`, `width <= 820px`…).
    const widths = media.filter((m) => /width/.test(m)).flatMap((m) => [...m.matchAll(/(\d+(?:\.\d+)?)px/g)].map((x) => Number(x[1])));
    expect(widths.length).toBeGreaterThan(0);
    for (const w of widths) expect(w, String(w)).toBeLessThan(SHARE_WIDEST);
    // The chat's column is at its widest.
    const column = css.find((r) => r.selectors.includes('.messages-inner') && r.at.length === 0)?.decls['max-width'];
    expect(parseFloat(column ?? '')).toBeLessThan(SHARE_WIDEST);
  });

  it("finds RoleText's role by the class names it really uses, and whether it is open", () => {
    const source = readFileSync(join(__dirname, '../src/web/components/RoleText.tsx'), 'utf8');
    const cls = (name: string) => new RegExp(`className=\\{?["'\`][^"'\`]*(?<![\\w-])${name}(?![\\w-])`);
    expect(source).toMatch(cls(SHARE_FOLD.box));
    expect(source).toContain(`'${SHARE_FOLD.folded}'`);
    const button = (source.match(/<button\b[\s\S]*?<\/button>/g) ?? []).filter((b) => cls(SHARE_FOLD.button).test(b));
    expect(button).toHaveLength(1);
    expect(button[0]).toMatch(/aria-expanded=\{/);
    expect(SHARE_KEEP_BUTTONS).not.toContain(SHARE_FOLD.button);
  });
});

describe("a shared page's description", () => {
  const user = (text: string, more: Partial<ChatMessage> = {}): ChatMessage =>
    ({ id: 'u', author: { kind: 'user' }, parts: [{ type: 'text', text }], status: 'done', createdAt: 0, ...more }) as ChatMessage;
  const reply = (provider: ChatMessage['provider'], more: Partial<ChatMessage> = {}): ChatMessage =>
    ({
      id: `r-${provider}`,
      author: { kind: 'agent', agentId: String(provider) },
      parts: [{ type: 'text', text: 'Answer' }],
      status: 'done',
      createdAt: 0,
      provider,
      ...more,
    }) as ChatMessage;

  it('names the coding agents that answered, each once, in the order they first did; not one that passed or failed', () => {
    const messages = [
      user('Q'),
      reply('codex'),
      reply('claude'),
      reply('codex'),
      reply('grok', { passed: true }),
      reply('antigravity', { status: 'error' }),
      { ...reply('muse'), author: { kind: 'system' } } as ChatMessage,
    ];
    expect(shareAgents(messages)).toEqual(['codex', 'claude']);
  });

  it('says who answered and how the conversation began, in the page’s language', () => {
    const messages = [user('請整理巴菲特的**投資哲學**'), reply('claude'), reply('codex')];
    expect(shareSummary(messages, zhTW.share.page)).toBe('Anthropic Claude Code、OpenAI Codex 回答：請整理巴菲特的投資哲學');
    expect(shareSummary(messages, en.share.page)).toBe('Anthropic Claude Code and OpenAI Codex answered: 請整理巴菲特的投資哲學');
    expect(shareSummary([user('Hi'), reply('claude'), reply('codex'), reply('grok')], en.share.page)).toBe(
      'Anthropic Claude Code, OpenAI Codex, and xAI Grok answered: Hi',
    );
  });

  it('says only what it has: how it began without an answer, who took part without a question of the user’s', () => {
    expect(shareSummary([user('Just a note')], en.share.page)).toBe('Just a note');
    expect(shareSummary([reply('claude')], en.share.page)).toBe('A conversation with Anthropic Claude Code');
    expect(shareSummary([reply('claude')], zhTW.share.page)).toBe('與 Anthropic Claude Code 的對話');
    expect(shareSummary([], en.share.page)).toBe('');
  });

  it('handles legacy removed provider ids (e.g. cursor) without crashing in summaries and side follow-up panels', () => {
    const legacyProvider = 'cursor' as Provider;
    expect(shareSummary([user('Hi'), reply(legacyProvider)], en.share.page)).toBe('cursor answered: Hi');
    const thread: SideFollowUpThread = {
      id: 'sf-1',
      conversationId: 'c-1',
      messageId: 'm-1',
      agentId: 'a-1',
      agentName: 'Legacy',
      provider: legacyProvider,
      kind: 'message',
      messages: [],
      createdAt: 0,
      updatedAt: 0,
    };
    const html = shareSideFollowUpPanel({
      thread,
      messagesHtml: [],
      badge: 'Private',
      selectedTextLabel: 'Selected text',
      closeLabel: 'Close',
      copyNote: 'Copy',
      stoppedNote: 'Stopped',
    });
    expect(html).toContain('--accent: #64748b');
    expect(html).toContain('<span class="provider-tag">cursor</span>');
  });

  it('quotes the start of the first message alone, on one line, without Markdown’s marks, cut where a reader counts', () => {
    const long = `# Plan\n\n> quoted\n\n\`\`\`ts\nconst x = 1;\n\`\`\`\n__Read__ \`this\` ${'字'.repeat(200)}`;
    const said = shareSummary([user(long), reply('claude'), user('Second question')], en.share.page);
    const opening = said.slice('Anthropic Claude Code answered: '.length);
    expect(opening.startsWith('Plan quoted const x = 1; Read this 字')).toBe(true);
    expect(Array.from(opening)).toHaveLength(SHARE_OPENING_CHARS);
    expect(opening.endsWith('…')).toBe(true);
    expect(said).not.toContain('Second question');
    expect(plainLine('a\n\n  b\tc')).toBe('a b c');
    // Chinese runs on where its lines break, as it reads written out; a Latin word keeps its space.
    expect(plainLine('請整理這場會議。\n請根據已知的資訊\n判斷格式')).toBe('請整理這場會議。請根據已知的資訊判斷格式');
    expect(plainLine('用 React\n和 Vite 做「設定頁」 之後\n（不要改 API）')).toBe('用 React 和 Vite 做「設定頁」 之後（不要改 API）');
    // Only where its lines break: a space written between Chinese words stays.
    expect(plainLine('台北 高雄\n台中')).toBe('台北 高雄台中');
    expect(plainLine('こんにちは\n世界')).toBe('こんにちは世界');
    // Lists, links, images and emphasis as their words; code as written, its marks gone.
    expect(plainLine('- one\n* two\n+ three\n1. four\n2) five')).toBe('one two three four five');
    expect(plainLine('Read [the guide](https://example.com/a_b_c) and ![a chart](chart.png)')).toBe('Read the guide and a chart');
    expect(plainLine('**bold**, *it* and _it_, __strong__')).toBe('bold, it and it, strong');
    expect(plainLine('Fix `__init__.py` and `a*b*c`, then ``x ` y``')).toBe('Fix __init__.py and a*b*c, then x ` y');
    // Marks inside words are the words' own, as Markdown reads them.
    expect(plainLine('snake_case_name and my__dunder__name and 2*3*4')).toBe('snake_case_name and my__dunder__name and 2*3*4');
    expect(plainLine('a * b * c, and a_ b _c')).toBe('a * b * c, and a_ b _c');
    // Only its start is read, whatever its length: one pass over a few thousand characters.
    const started = performance.now();
    expect(plainLine(`${'**a '.repeat(100_000)}`).length).toBeLessThanOrEqual(4000);
    expect(plainLine('`'.repeat(50_000)).length).toBe(0);
    expect(performance.now() - started).toBeLessThan(1500);
    // An emoji with its modifiers is one character, never cut in half.
    expect(clip('👍🏽👍🏽👍🏽', 2)).toBe('👍🏽…');
    expect(clip('short', 10)).toBe('short');
  });
});

describe('escapeHtml', () => {
  it('escapes what could end text or an attribute', () => {
    expect(escapeHtml(`<a href="x">&</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;');
  });
});

describe('the list of shares in Settings', () => {
  it('says what each holds', () => {
    expect(shareScope({}, en)).toBe('Whole conversation');
    expect(shareScope({ upTo: { messageId: 'm1', agentName: 'builder' } }, en)).toBe("Up to @builder's reply");
    expect(shareScope({ upTo: { messageId: 'm1', agentName: 'builder' } }, zhTW)).toBe('到 @builder 的回覆');
  });
});

describe('when the GitHub CLI cannot be used', () => {
  it('tells a missing gh and a signed-out one apart from other errors', () => {
    expect(ghProblem({ message: 'x', code: 'gh-missing' })).toBe('gh-missing');
    expect(ghProblem({ message: 'x', code: 'gh-signed-out' })).toBe('gh-signed-out');
    expect(ghProblem({ message: 'x', code: 'cwd-missing' })).toBeUndefined();
    expect(ghProblem(new Error('x'))).toBeUndefined();
    expect(ghProblem(null)).toBeUndefined();
  });

  it('routes missing gh directly to Settings → Tools → Common apps → GitHub and keeps sign-in for signed-out gh', () => {
    const missing = ghHelpView('gh-missing', false);
    expect(missing).toEqual({
      mode: 'install-in-settings',
      settingsItem: 'github',
      showSignIn: false,
      showTerminalLogin: false,
    });
    expect(itemHref(missing.settingsItem!)).toBe('#/settings/apps/github');

    const signedOut = ghHelpView('gh-signed-out', false);
    expect(signedOut).toEqual({
      mode: 'sign-in',
      settingsItem: undefined,
      showSignIn: true,
      showTerminalLogin: true,
    });

    expect(ghHelpView('gh-missing', true)).toEqual({
      mode: 'signed-in',
      settingsItem: undefined,
      showSignIn: false,
      showTerminalLogin: false,
    });
    expect(ghHelpView('gh-signed-out', true)).toEqual({
      mode: 'signed-in',
      settingsItem: undefined,
      showSignIn: false,
      showTerminalLogin: false,
    });
    for (const url of Object.values(GH_LINKS)) expect(url).toMatch(/^https:\/\/(cli\.)?github\.com\//);
  });

  it("signs gh in without a GitHub codespace's own token on a codespace's address", () => {
    expect(ghLoginCommand('127.0.0.1')).toBe('gh auth login');
    expect(ghLoginCommand('my-computer.tail1234.ts.net')).toBe('gh auth login');
    expect(ghLoginCommand('demo-x5w-8787.app.github.dev')).toBe('env -u GITHUB_TOKEN gh auth login');
    expect(ghLoginCommand('app.github.dev.example.com')).toBe('gh auth login');
  });
});

describe('the files a shared page links to', () => {
  const CONV = 'c-1';
  const href = (mid: string, path: string, conv = CONV) =>
    `/api/conversations/${conv}/messages/${mid}/download?path=${encodeURIComponent(path)}`;

  it("reads which reply's file a download link of this conversation names", () => {
    expect(fileRefOf(href('r1', 'out/Q3 報告.md'), CONV)).toEqual({ messageId: 'r1', path: 'out/Q3 報告.md' });
    expect(fileRefOf(href('r1', '/Users/me/p/a&b.csv'), CONV)).toEqual({ messageId: 'r1', path: '/Users/me/p/a&b.csv' });
    // Another conversation's, another of the app's links, a site, a link without a path: none.
    expect(fileRefOf(href('r1', 'a.md', 'c-2'), CONV)).toBeUndefined();
    expect(fileRefOf(`/api/conversations/${CONV}/messages/r1/media?path=a.png`, CONV)).toBeUndefined();
    expect(fileRefOf(`/api/conversations/${CONV}/files/download?root=cwd&path=a.md`, CONV)).toBeUndefined();
    expect(fileRefOf('https://example.com/api/conversations/c-1/messages/r1/download?path=a.md', CONV)).toBeUndefined();
    expect(fileRefOf(`/api/conversations/${CONV}/messages/r1/download`, CONV)).toBeUndefined();
    expect(fileRefOf(null, CONV)).toBeUndefined();
  });

  it('collects each link once, in order, up to a limit', () => {
    const hrefs = [href('r1', 'a.md'), 'https://example.com', href('r2', 'a.md'), href('r1', 'a.md'), null, href('r1', 'b.md')];
    expect(fileRefsOf(hrefs, CONV)).toEqual([
      { messageId: 'r1', path: 'a.md' },
      { messageId: 'r2', path: 'a.md' },
      { messageId: 'r1', path: 'b.md' },
    ]);
    expect(fileRefsOf(hrefs, CONV, 2)).toHaveLength(2);
    const many = Array.from({ length: SHARE_FILE_LINKS_MAX + 5 }, (_, i) => href('r1', `${i}.md`));
    expect(fileRefsOf(many, CONV)).toHaveLength(SHARE_FILE_LINKS_MAX);
  });

  const file = (name: string, size: number, refs: number[], problem?: ShareFileInfo['problem']): ShareFileInfo => ({
    name,
    path: `out/${name}`,
    size,
    refs,
    ...(problem ? { problem } : {}),
  });

  it('includes at first each file that can go along, while they fit in the limits', () => {
    const files = [
      file('a.md', 10, [0]),
      file('b.png', 10, [1], 'outside'),
      file('c.md', 20, [2, 3]),
      file('big.csv', 2_000_000, [4], 'too-large'),
    ];
    expect(defaultFileSelection(files)).toEqual([true, false, true, false]);
    expect(fileSelection(files, [true, false, true, false])).toEqual({ count: 2, bytes: 30 });
    // A file that cannot go along never counts, even when checked.
    expect(fileSelection(files, [true, true, true, true])).toEqual({ count: 2, bytes: 30 });

    // Five fit in all, the sixth does not.
    const each = Math.floor(SHARE_FILES_MAX_BYTES / 5);
    const heavy = Array.from({ length: 6 }, (_, i) => file(`${i}.csv`, each, [i]));
    expect(defaultFileSelection(heavy)).toEqual([true, true, true, true, true, false]);
    expect(
      fileSelection(
        heavy,
        heavy.map(() => true),
      ),
    ).toMatchObject({ count: 6, over: 'bytes' });
    expect(fileSelection(heavy, [true, true, true, true, true, false]).over).toBeUndefined();

    const lots = Array.from({ length: SHARE_FILES_MAX + 1 }, (_, i) => file(`${i}.md`, 1, [i]));
    expect(defaultFileSelection(lots).filter(Boolean)).toHaveLength(SHARE_FILES_MAX);
    expect(
      fileSelection(
        lots,
        lots.map(() => true),
      ).over,
    ).toBe('count');
  });

  it('sends the links of the files chosen, in the order the replies have them', () => {
    const refs = ['a', 'b', 'c', 'd', 'e'].map((p) => ({ messageId: 'r1', path: p }));
    const files = [file('c', 1, [2, 0]), file('b', 1, [1], 'missing'), file('d', 1, [3]), file('e', 1, [4])];
    expect(chosenFileRefs(refs, files, [true, true, false, true]).map((r) => r.path)).toEqual(['a', 'c', 'e']);
    expect(chosenFileRefs(refs, files, [false, false, false, false])).toEqual([]);
  });

  it('gives sizes as the limits count them', () => {
    expect(shareSize(999)).toBe('999 B');
    expect(shareSize(1_500)).toBe('2 KB');
    expect(shareSize(999_999)).toBe('999 KB');
    expect(shareSize(1_000_000)).toBe('1 MB');
    expect(shareSize(SHARE_FILES_MAX_BYTES)).toBe('100 MB');
    expect(shareSize(SHARE_FILE_MAX_BYTES)).toBe('50 MB');
    expect(shareSize(0)).toBe('0 B'); // an empty file goes along too
    expect(shareSize(1_250_000)).toBe('1.3 MB');
    expect(shareSize(SHARE_MAX_BYTES)).toBe('10 MB');
  });

  it('gives a size over a limit rounded up, so that it never reads as the limit itself', () => {
    expect(megabytesOver(SHARE_MAX_BYTES + 1)).toBe('10.1');
    expect(megabytesOver(10_100_000)).toBe('10.1');
    expect(megabytesOver(10_100_001)).toBe('10.2');
    expect(megabytesOver(SHARE_FILES_MAX_BYTES + 2)).toBe('100.1');
  });

  it('marks the links to files with placeholders the server fills in, escaped', () => {
    const html = `<a href="${shareFileHref(1)}" class="file-link">b</a><a class="x" href="${shareFileHref(0)}">a</a><a href="${shareFileHref(1)}">b</a><code>href="relay-share-file:x"</code>`;
    expect(fileLinksIn(html)).toEqual([1, 0]);
    expect(fileLinkCount(html)).toBe(3);
    const out = replaceFileLinks(html, (n) => (n === 1 ? 'https://gist.githubusercontent.com/me/x/raw/a"b&c' : undefined));
    expect(out).toBe(
      `<a href="https://gist.githubusercontent.com/me/x/raw/a&quot;b&amp;c" class="file-link">b</a><a class="x" href="${shareFileHref(0)}">a</a><a href="https://gist.githubusercontent.com/me/x/raw/a&quot;b&amp;c">b</a><code>href="relay-share-file:x"</code>`,
    );
  });

  it('takes text of the chat that reads like a placeholder, digits and all, for text', () => {
    // How a page serializes a reply (or a title) that writes the placeholder out: in text, and in a
    // tooltip, where the quotes are escaped.
    const text = `<p>Try href="relay-share-file:0" or <code>&lt;a href="relay-share-file:12"&gt;</code></p><span title="href=&quot;relay-share-file:3&quot;">x</span><h1>href="relay-share-file:7"</h1>`;
    expect(fileLinksIn(text)).toEqual([]);
    expect(fileLinkCount(text)).toBe(0);
    expect(replaceFileLinks(text, () => 'https://example.com')).toBe(text);
    // Next to a real link, only the link counts.
    const both = `${text}<a class="file-link" href="${shareFileHref(2)}">real</a>`;
    expect(fileLinksIn(both)).toEqual([2]);
    expect(replaceFileLinks(both, () => 'https://gist.githubusercontent.com/u/x/raw/r.md')).toBe(
      `${text}<a class="file-link" href="https://gist.githubusercontent.com/u/x/raw/r.md">real</a>`,
    );
  });

  it("knows a share's files gist on GitHub", () => {
    expect(filesGistUrl('f0f1f2f3f4f5f6f7f8f9')).toBe('https://gist.github.com/f0f1f2f3f4f5f6f7f8f9');
  });

  it('leaves files that may hold secrets unchecked at first', () => {
    for (const name of [
      '.env',
      '.env.local',
      '.npmrc',
      '.netrc',
      'server.pem',
      'tls.key',
      'id_rsa',
      'id_ed25519.pub',
      'client_secret.json',
      'credentials.csv',
      'passwords.txt',
      'api-token.txt',
      'API_KEY.md',
      'private_key.txt',
    ]) {
      expect(looksSecret(name), name).toBe(true);
    }
    for (const name of ['report.md', 'data.csv', 'keys.md', 'notes.txt', 'index.html', 'monkey.md'])
      expect(looksSecret(name), name).toBe(false);
    const files = [file('report.md', 10, [0]), file('.env', 10, [1]), file('id_rsa', 10, [2]), file('notes.md', 10, [3])];
    expect(defaultFileSelection(files)).toEqual([true, false, false, true]);
    // Still the user's to choose.
    expect(fileSelection(files, [true, true, false, true])).toEqual({ count: 3, bytes: 30 });
  });

  it("keeps the user's choices when the files are checked again, and chooses only new files by default", () => {
    const first = [file('report.md', 10, [0]), file('data.csv', 10, [1]), file('.env', 10, [2])];
    // The user leaves data.csv out and takes .env along.
    const chosen = [true, false, true];
    // Checked again (a reply finished, or a share was refused): one more file, one that can no longer go.
    const again = [
      file('report.md', 12, [0]),
      file('data.csv', 10, [1]),
      file('.env', 10, [2]),
      file('new.md', 5, [3]),
      file('.npmrc', 5, [4]),
    ];
    expect(nextFileSelection(again, { list: first, chosen })).toEqual([true, false, true, true, false]);
    // A file that cannot go along any more is not chosen; once it can again, it is new to the user.
    const broken = [file('report.md', 12, [0], 'missing'), file('data.csv', 10, [1])];
    const afterBroken = nextFileSelection(broken, { list: first, chosen });
    expect(afterBroken).toEqual([false, false]);
    expect(nextFileSelection(first, { list: broken, chosen: afterBroken })).toEqual([true, false, false]);
    // New files are chosen only while those kept leave room.
    const full = Array.from({ length: SHARE_FILES_MAX }, (_, i) => file(`${i}.md`, 1, [i]));
    const more = [...full, file('extra.md', 1, [SHARE_FILES_MAX])];
    expect(nextFileSelection(more, { list: full, chosen: full.map(() => true) }).at(-1)).toBe(false);
    // Without a list before, the default.
    expect(nextFileSelection(first)).toEqual(defaultFileSelection(first));
  });

  it('makes each link of the page a placeholder, plain text or a link, and leaves room for the addresses', () => {
    const files = [
      { messageId: 'r1', path: 'out/a.md' },
      { messageId: 'r2', path: 'b.md' },
    ];
    const a = (href: string | null, fileLink = false, dropped = false) => ({ href, fileLink, dropped });
    const plans = [
      anchorPlan(a(href('r2', 'b.md'), true), CONV, files),
      anchorPlan(a(href('r1', 'out/a.md'), true), CONV, files),
      anchorPlan(a(href('r1', 'out/left-behind.md'), true), CONV, files), // not chosen
      anchorPlan(a(href('r1', 'out/a.md', 'c-2'), true), CONV, files), // another conversation's
      anchorPlan(a('https://example.com/x'), CONV, files),
      anchorPlan(a('mailto:me@example.com'), CONV, files),
      anchorPlan(a('#/c/c-1'), CONV, files), // into the app
      anchorPlan(a(href('r1', 'out/a.md'), true, true), CONV, files), // in a tool call the page leaves out
    ];
    expect(plans).toEqual([
      { as: 'link', href: shareFileHref(1), remove: ['download'], file: true },
      { as: 'link', href: shareFileHref(0), remove: ['download'], file: true },
      // Files left behind: plain text without the download icon, which would promise a download.
      { as: 'text', icon: false },
      { as: 'text' },
      { as: 'link', href: 'https://example.com/x', remove: [], file: false },
      { as: 'link', href: 'mailto:me@example.com', remove: [], file: false },
      { as: 'text' },
      { as: 'gone' },
    ]);
    expect(fileLinkRoom(plans)).toBe(2 * SHARE_FILE_URL_MAX);
    expect(fileLinkRoom([])).toBe(0);
    // Not a FileLink (an image link to the same address, say): never a placeholder.
    expect(anchorPlan(a(href('r1', 'out/a.md')), CONV, files)).toEqual({ as: 'text' });
  });

  it("lists the files the page's links download, not those in parts it leaves out", () => {
    const anchors = [
      { href: href('r1', 'a.md'), fileLink: true, dropped: false },
      { href: href('r1', 'tool-output.md'), fileLink: true, dropped: true },
      { href: 'https://example.com', fileLink: false, dropped: false },
      { href: href('r1', 'a.md'), fileLink: true, dropped: false },
      { href: href('r2', 'b.md'), fileLink: true, dropped: false },
    ];
    expect(linkedFileRefs(anchors, CONV)).toEqual([
      { messageId: 'r1', path: 'a.md' },
      { messageId: 'r2', path: 'b.md' },
    ]);
  });
});

describe('member character profile modals on a shared page', () => {
  it('renders a zero-JS :target modal matching MemberProfileModal with fixed header/stage/badges and scrollable role body', () => {
    const view = resolveMemberProfileView(
      {
        provider: 'claude',
        name: 'Architect',
        role: 'Line 1 <script>alert(1)</script>\nLine 2 & "quotes"',
        modelSummary: 'Opus 4.6',
        permissionLabel: 'Read-only',
      },
      en,
    );
    const html = shareMemberProfileModal(view, { closeLabel: en.common.close });
    expect(html).toContain(`id="${view.id}"`);
    expect(html).toContain('class="modal-scrim relay-dialog-scrim share-member-profile"');
    expect(html).toContain(`href="#${SHARE_PROFILE_CLOSE_ID}"`);
    expect(html).toContain(`<h2 id="${view.id}-title">@Architect</h2>`);
    expect(html).toContain('class="ghost small-button relay-dialog-close share-member-profile-close"');
    expect(html).toContain('data-avatar-species="claude"');
    expect(html).toContain('data-avatar-outfit="architect"');
    expect(html).toContain(`avatar-anim-${view.animation}`);
    expect(html).toContain('src="/avatars/claude/architect.webp"');
    expect(html).toContain('<span class="provider-tag">Anthropic Claude Code</span>');
    expect(html).toContain(`<span class="badge">${en.avatars.outfits.architect}</span>`);
    expect(html).toContain(`<span class="badge">${en.avatars.species.claude}</span>`);
    expect(html).toContain('<span class="badge">Opus 4.6</span>');
    expect(html).toContain('<span class="badge">Read-only</span>');
    expect(html).toContain(`<h3>${escapeHtml(en.avatars.roleHeading)}</h3>`);
    expect(html).toContain(
      '<div class="member-profile-role-body"><p>Line 1 &lt;script&gt;alert(1)&lt;/script&gt;\nLine 2 &amp; &quot;quotes&quot;</p></div>',
    );
    expect(html).not.toContain('<script>');
    expect(SHARE_CSS).toContain('.modal-scrim.share-member-profile { display: none; }');
    expect(SHARE_CSS).toContain('.modal-scrim.share-member-profile:target { display: grid; }');
    expect(SHARE_KEEP_BUTTONS).toContain('member-identity-btn');
    expect(SHARE_KEEP_BUTTONS).toContain('msg-avatar-btn');
  });

  it('marks muted empty role descriptions and renders clickable member profiles inside shared side follow-up panels', () => {
    const emptyView = resolveMemberProfileView({ provider: 'codex', name: 'Codex', role: '' }, zhTW);
    const emptyHtml = shareMemberProfileModal(emptyView, { closeLabel: zhTW.common.close });
    expect(emptyHtml).toContain(`<div class="member-profile-role-body"><p class="muted">${zhTW.chat.noRole}</p></div>`);

    const thread: SideFollowUpThread = {
      id: 'sfu-1',
      conversationId: 'c-1',
      messageId: 'm-1',
      kind: 'message',
      agentId: 'a-1',
      agentName: 'Architect',
      provider: 'claude',
      createdAt: 1,
      updatedAt: 2,
      messages: [{ id: 'sm-1', threadId: 'sfu-1', role: 'user', text: 'Why?', status: 'done', createdAt: 1 }],
    };
    const withProfile = shareSideFollowUpPanel({
      thread,
      messagesHtml: [{ role: 'user', html: '<p>Why?</p>', status: 'done' }],
      badge: en.sideFollowUp.shareBadge,
      selectedTextLabel: en.sideFollowUp.selectedText,
      closeLabel: en.sideFollowUp.shareClose,
      copyNote: en.share.page.copy,
      stoppedNote: en.sideFollowUp.stopped,
      memberProfile: {
        id: emptyView.id,
        species: 'claude',
        outfit: 'architect',
        avatarSrc: '/avatars/claude/architect.webp',
        cliName: 'Claude Code',
        inspectLabel: en.avatars.inspectMember('@Architect'),
      },
    });
    expect(withProfile).toContain(`href="#${emptyView.id}"`);
    expect(withProfile).toContain('src="/avatars/claude/architect.webp"');
    expect(withProfile).toContain('share-member-profile-link');

    const withoutProfile = shareSideFollowUpPanel({
      thread,
      messagesHtml: [{ role: 'user', html: '<p>Why?</p>', status: 'done' }],
      badge: en.sideFollowUp.shareBadge,
      selectedTextLabel: en.sideFollowUp.selectedText,
      closeLabel: en.sideFollowUp.shareClose,
      copyNote: en.share.page.copy,
      stoppedNote: en.sideFollowUp.stopped,
    });
    expect(withoutProfile).not.toContain('share-member-profile-link');
    expect(withoutProfile).toContain('<span class="avatar side-follow-up-avatar" aria-hidden="true">A</span>');
  });
});

class FakeFocusElement implements FocusFoldElement {
  classes: Set<string>;
  styles = new Map<string, string>();
  inserted: string[] = [];
  constructor(cls = '') {
    this.classes = new Set(cls.split(' ').filter(Boolean));
  }
  classList = {
    add: (...names: string[]) => names.forEach((n) => this.classes.add(n)),
    remove: (...names: string[]) => names.forEach((n) => this.classes.delete(n)),
  };
  style = {
    setProperty: (name: string, value: string) => {
      this.styles.set(name, value);
    },
    removeProperty: (name: string) => {
      this.styles.delete(name);
    },
  };
  insertAdjacentHTML(where: 'afterend' | 'beforebegin' | 'beforeend', html: string): void {
    this.inserted.push(`${where} ${html}`);
  }
}

describe("a member reply's default key-points fold on a shared page", () => {
  const words = { more: en.focus.showFull, less: en.focus.showLead };
  const baseFacts = {
    isAgent: true,
    passed: false,
    live: false,
    waiting: false,
    flagged: false,
    failed: false,
    hasVisibleDetail: false,
  };

  it('emits a closed zero-JS <details> toggle with escaped labels in both English and Traditional Chinese', () => {
    const html = shareFocusFold(words);
    expect(html).toBe(
      `<details class="${SHARE_FOCUS_FOLD.details}"><summary class="show-more focus-toggle">` +
        `<span class="${SHARE_FOCUS_FOLD.more}">Show full reply</span>` +
        `<span class="${SHARE_FOCUS_FOLD.less}">Key points only</span>` +
        '</summary></details>',
    );
    expect(html).not.toMatch(/<details[^>]*\bopen\b/);
    expect(html).not.toMatch(/<script|<button|<input|\son\w+=/i);

    const zh = shareFocusFold({ more: zhTW.focus.showFull, less: zhTW.focus.showLead });
    expect(zh).toContain('顯示完整回覆');
    expect(zh).toContain('只看重點');

    const escaped = shareFocusFold({ more: '<b>Show</b>', less: '"Hide"' });
    expect(escaped).toContain('&lt;b&gt;Show&lt;/b&gt;');
    expect(escaped).toContain('&quot;Hide&quot;');
  });

  it('folds eligible tall answers to their rounded-up cut height, preserves fade mask, and always starts closed', () => {
    const reply = new FakeFocusElement('msg-agent focus-folded');
    const body = new FakeFocusElement('msg-body');
    const answer = new FakeFocusElement('focus-answer focus-cut');
    answer.styles.set('--focus-cut', '99px');

    shareFocusFolds([{ reply, body, answer, facts: baseFacts, lead: { cut: 148.2, masked: true } }], words);
    // Live-screen .focus-folded class is cleared (shared page folds via <details> + CSS :has()).
    expect(reply.classes.has('focus-folded')).toBe(false);
    expect(answer.classes.has(SHARE_FOCUS_FOLD.cut)).toBe(true);
    expect(answer.classes.has(SHARE_FOCUS_FOLD.masked)).toBe(true);
    expect(answer.styles.get('--focus-cut')).toBe('149px');
    expect(answer.inserted).toEqual([`afterend ${shareFocusFold(words)}`]);
  });

  it('folds a short answer that still has surviving detail text without adding focus-cut', () => {
    const reply = new FakeFocusElement('msg-agent');
    const body = new FakeFocusElement('msg-body');
    const answer = new FakeFocusElement('focus-answer focus-cut masked');
    answer.styles.set('--focus-cut', '196px');

    shareFocusFolds([{ reply, body, answer, facts: { ...baseFacts, hasVisibleDetail: true }, lead: undefined }], words);
    expect(answer.classes.has(SHARE_FOCUS_FOLD.cut)).toBe(false);
    expect(answer.classes.has(SHARE_FOCUS_FOLD.masked)).toBe(false);
    expect(answer.styles.has('--focus-cut')).toBe(false);
    expect(answer.inserted).toEqual([`afterend ${shareFocusFold(words)}`]);
  });

  it('places the toggle before .msg-actions or at end of .msg-body when no .focus-answer exists', () => {
    const withActions = {
      reply: new FakeFocusElement('msg-agent'),
      body: new FakeFocusElement('msg-body'),
      actions: new FakeFocusElement('msg-actions'),
      facts: { ...baseFacts, hasVisibleDetail: true },
    };
    const withoutActions = {
      reply: new FakeFocusElement('msg-agent'),
      body: new FakeFocusElement('msg-body'),
      facts: { ...baseFacts, hasVisibleDetail: true },
    };
    shareFocusFolds([withActions, withoutActions], words);
    expect(withActions.actions.inserted).toEqual([`beforebegin ${shareFocusFold(words)}`]);
    expect(withoutActions.body.inserted).toEqual([`beforeend ${shareFocusFold(words)}`]);
  });

  it('clears stale fold state and emits no toggle for ineligible or empty-after-strip replies', () => {
    const cases = [
      { ...baseFacts, hasVisibleDetail: false }, // no lead and no visible detail
      { ...baseFacts, passed: true },
      { ...baseFacts, live: true },
      { ...baseFacts, waiting: true },
      { ...baseFacts, flagged: true },
      { ...baseFacts, failed: true },
      { ...baseFacts, isAgent: false },
    ];
    for (const facts of cases) {
      const reply = new FakeFocusElement('msg-agent focus-folded');
      const body = new FakeFocusElement('msg-body');
      const answer = new FakeFocusElement('focus-answer focus-cut masked');
      answer.styles.set('--focus-cut', '196px');
      const lead = facts.hasVisibleDetail === false && facts === cases[0] ? undefined : { cut: 196, masked: false };
      shareFocusFolds([{ reply, body, answer, facts, lead }], words);
      expect(reply.classes.has('focus-folded')).toBe(false);
      expect(answer.classes.has(SHARE_FOCUS_FOLD.cut)).toBe(false);
      expect(answer.classes.has(SHARE_FOCUS_FOLD.masked)).toBe(false);
      expect(answer.styles.has('--focus-cut')).toBe(false);
      expect(answer.inserted).toEqual([]);
      expect(body.inserted).toEqual([]);
    }
  });

  it('folds via CSS :has() only where supported, auto-unfolds on descendant :target, adapts on narrow widths, and meets 44px touch height', () => {
    const rules = cssRules(SHARE_CSS);
    const supports = '@supports selector(:has(*))';
    const ruleFor = (selector: string) => rules.filter((r) => r.selectors.includes(selector));

    // Toggle hidden without :has(), block inside @supports selector(:has(*)).
    expect(ruleFor(`.${SHARE_FOCUS_FOLD.details}`).map((r) => [r.at, r.decls.display])).toEqual([
      [[], 'none'],
      [[supports], 'block'],
    ]);

    // Every :has() rule stays directly inside @supports selector(:has(*)).
    for (const r of rules.filter((r) => r.selectors.some((s) => s.includes(':has(')))) {
      expect(r.at, r.selectors.join()).toEqual([supports]);
    }

    // Detail hiding & answer clipping honor :not([open]) and :not(:has(:target)).
    const detailRule = ruleFor(
      `.msg-agent:has(> .msg-body > .${SHARE_FOCUS_FOLD.details}:not([open])):not(:has(:target)) .${SHARE_FOCUS_FOLD.detail}`,
    );
    expect(detailRule.map((r) => r.decls.display)).toEqual(['none']);

    const cutRule = ruleFor(
      `.msg-agent:has(> .msg-body > .${SHARE_FOCUS_FOLD.details}:not([open])):not(:has(:target)) .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut}`,
    );
    expect(cutRule[0]?.decls).toMatchObject({
      'max-height': 'var(--share-focus-cut)',
      overflow: 'hidden',
      'mask-image': 'var(--share-focus-mask)',
    });
    expect(ruleFor(`.msg-agent:has(:target) > .msg-body > .${SHARE_FOCUS_FOLD.details}`).map((r) => r.decls.display)).toEqual(['none']);

    // Narrow viewports fall back to 196px with fade mask so wrapped text never hard-clips mid-line.
    const narrowCut = rules.find(
      (r) =>
        r.at.includes('@media (max-width: 840px)') &&
        r.selectors.includes(`.share-page .msg-agent .${SHARE_FOCUS_FOLD.answer}.${SHARE_FOCUS_FOLD.cut}`),
    );
    expect(narrowCut?.decls['--share-focus-cut']).toBe('196px');
    expect(narrowCut?.decls['--share-focus-mask']).toContain('linear-gradient');

    // Summary resets margin, hides disclosure marker, toggles more/less labels, and keeps 44px touch height.
    const summary = ruleFor(`.${SHARE_FOCUS_FOLD.details} > summary`);
    expect(summary.find((r) => r.at.length === 0)?.decls).toMatchObject({
      width: 'fit-content',
      margin: '0',
      'list-style': 'none',
      cursor: 'pointer',
    });
    expect(summary.find((r) => r.at.includes('@media (pointer: coarse)'))?.decls['min-height']).toBe('44px');
    for (const s of [
      `.${SHARE_FOCUS_FOLD.details}[open] .${SHARE_FOCUS_FOLD.more}`,
      `.${SHARE_FOCUS_FOLD.details}:not([open]) .${SHARE_FOCUS_FOLD.less}`,
    ]) {
      expect(ruleFor(s).map((r) => r.decls.display)).toEqual(['none']);
    }
  });
});

describe('shared page round digest (zero-JS FocusDigest)', () => {
  it('renders a multi-member digest without the no-review hint, Needs you, or top-right audio buttons', () => {
    const digest = {
      lines: [
        { messageId: 'r1', agent: '能力對照分析師', lead: false, text: '結論：還不足以證明。' },
        { messageId: 'r2', agent: 'Lead', lead: true, text: '驗收判定：不通過。' },
      ],
    };
    const html = shareFocusDigest({
      digest,
      logo: '<svg class="logo"></svg>',
      onPageReplies: new Set(['r1', 'r2']),
      words: zhTW.focus,
    });
    expect(html).toContain('<section class="focus-digest" aria-label="本輪重點">');
    expect(html).toContain('<svg class="logo"></svg><strong>本輪重點</strong>');
    expect(html).toContain('<h4>各成員重點</h4>');
    expect(html).toContain(
      '<a class="focus-line focus-go" href="#msg-r1"><strong>@能力對照分析師</strong><span>結論：還不足以證明。</span></a>',
    );
    expect(html).toContain('<a class="focus-line focus-go" href="#msg-r2"><strong>Lead</strong><span>驗收判定：不通過。</span></a>');
    // Explicitly omitted on shared pages.
    expect(html).not.toContain('focus-hint');
    expect(html).not.toContain(zhTW.focus.noReview);
    expect(html).not.toContain('focus-digest-actions');
    expect(html).not.toContain('focus-digest-listen-btn');
    expect(html).not.toContain(zhTW.tts.listenDigest);
    expect(html).not.toContain(zhTW.tts.briefing);
    expect(html).not.toContain('focus-needs');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<script');
  });

  it('renders review summary with #review link when on page, skipped/failed review note, and static fallback for off-page replies', () => {
    const withReview = shareFocusDigest({
      digest: {
        review: { id: 'v1', summary: 'Team agrees on <B> & "C".' },
        lines: [
          { messageId: 'r1', agent: 'A<1>', lead: false, text: 'Use "A".' },
          { messageId: 'r2', agent: 'B', lead: false, text: 'Use B.' },
        ],
        beforeReviewId: 'v1',
      },
      logo: '<svg></svg>',
      onPageReplies: new Set(['r1']),
      onPageReviews: new Set(['v1']),
      words: en.focus,
    });
    expect(withReview).toContain('<h4>Review summary</h4>');
    expect(withReview).toContain('<p class="focus-review-summary">Team agrees on &lt;B&gt; &amp; &quot;C&quot;.</p>');
    expect(withReview).toContain('<a class="ghost small-button focus-go focus-read-review" href="#review-v1">Read the review</a>');
    expect(withReview).toContain(
      '<a class="focus-line focus-go" href="#msg-r1"><strong>@A&lt;1&gt;</strong><span>Use &quot;A&quot;.</span></a>',
    );
    expect(withReview).toContain('<div class="focus-line focus-line-static"><strong>@B</strong><span>Use B.</span></div>');

    // Review off-page omits the jump link; skipped note renders muted note with no link.
    const noReviewLink = shareFocusDigest({
      digest: { review: { id: 'v1', summary: 'Summary.' }, lines: [] },
      logo: '<svg></svg>',
      onPageReviews: new Set(),
      words: en.focus,
    });
    expect(noReviewLink).toContain('Summary.');
    expect(noReviewLink).not.toContain('focus-read-review');

    const withNote = shareFocusDigest({
      digest: { reviewNote: 'skipped', lines: [] },
      logo: '<svg></svg>',
      words: en.focus,
    });
    expect(withNote).toContain(en.focus.reviewNote.skipped);
    expect(withNote).not.toContain('focus-read-review');

    // Empty digest produces nothing.
    expect(shareFocusDigest({ digest: { lines: [] }, logo: '<svg></svg>', words: en.focus })).toBe('');
  });

  it('includes SHARE_CSS rules for the shared focus digest header and anchor links', () => {
    const rules = cssRules(SHARE_CSS);
    const hasDecl = (selector: string, prop: string, val: string) =>
      rules.some((r) => r.selectors.includes(selector) && r.decls[prop] === val);
    expect(hasDecl('.share-page .focus-digest .focus-digest-title', 'display', 'inline-flex')).toBe(true);
    expect(hasDecl('.share-page .focus-digest a.focus-line', 'text-decoration', 'none')).toBe(true);
    expect(hasDecl('.share-page .focus-digest a.focus-read-review', 'text-decoration', 'none')).toBe(true);
    expect(hasDecl('.share-page .focus-digest a.focus-read-review', 'display', 'inline-flex')).toBe(true);
    expect(hasDecl('.share-page .focus-digest .focus-line-static', 'cursor', 'default')).toBe(true);
  });
});

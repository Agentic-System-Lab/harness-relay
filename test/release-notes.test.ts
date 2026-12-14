import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  NOTE_FIELD_LIMIT,
  NOTE_TYPES,
  NOTES_PER_CHANGE,
  TYPE_NAMES,
  checkDescription,
  noteMarkdown,
  parseReleaseNotes,
  pullUrl,
  refOf,
  userNotesMarkdown,
  type NoteItem,
  type UserNote,
} from '../scripts/release-notes';

const dir = mkdtempSync(join(tmpdir(), 'relay-release-notes-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A release-note block as a pull request's description or a commit message has it. */
const block = (fields: Record<string, string>, fence = '```') =>
  [`${fence}release-note`, ...Object.entries(fields).map(([k, v]) => `${k}: ${v}`), fence].join('\n');
const complete = {
  type: 'fix',
  summary: 'Replies no longer stop half-way when the server restarts.',
  impact: 'You get the whole answer once it is back.',
  'summary-zh-TW': '伺服器重新啟動時，回覆不會再停在一半。',
  'impact-zh-TW': '回來後你會收到完整的回答。',
};
const note = (type: UserNote['type'], n: number): UserNote => ({
  type,
  summary: `Summary ${n}.`,
  impact: `Impact ${n}.`,
  summaryZh: `摘要 ${n}。`,
  impactZh: `影響 ${n}。`,
});
const site = 'https://github.com/owner/name';

describe('a release-note block', () => {
  it('reads a complete block, from a description or a commit message', () => {
    expect(parseReleaseNotes(`## Release note\n\n${block(complete)}\n\nMore text.`)).toEqual({
      notes: [
        {
          type: 'fix',
          summary: complete.summary,
          impact: complete.impact,
          summaryZh: complete['summary-zh-TW'],
          impactZh: complete['impact-zh-TW'],
        },
      ],
      errors: [],
    });
    // A commit message's wrapped lines continue the value before them; keys in any case; CRLF, tildes,
    // a longer fence and blank lines inside are fine.
    const wrapped = [
      '~~~~ release-note ',
      'Type: Improvement',
      'SUMMARY: The chat opens',
      '  faster.',
      '',
      'impact: Less waiting.',
      'summary-zh-tw: 對話開得更快。',
      'impact-zh-TW: 等得更少。',
      '~~~~',
    ].join('\r\n');
    expect(parseReleaseNotes(`Speed up the chat\r\n\r\n${wrapped}\r\n`).notes).toEqual([
      {
        type: 'improvement',
        summary: 'The chat opens faster.',
        impact: 'Less waiting.',
        summaryZh: '對話開得更快。',
        impactZh: '等得更少。',
      },
    ]);
    // A fence of three backticks does not close one of four.
    const long = `\`\`\`\`release-note\ntype: docs\nsummary: Show \`\`\`code\`\`\`.\nimpact: i\nsummary-zh-TW: s\nimpact-zh-TW: i\n\`\`\`\n\`\`\`\``;
    expect(parseReleaseNotes(long).errors).toEqual([]);
    expect(parseReleaseNotes(long).notes[0]).toMatchObject({ summary: 'Show ```code```.', impactZh: 'i ```' });
    // Nothing without one; another code block is not one.
    expect(parseReleaseNotes(undefined)).toEqual({ notes: [], errors: [] });
    expect(parseReleaseNotes(null)).toEqual({ notes: [], errors: [] });
    expect(parseReleaseNotes('```ts\ntype: fix\n```')).toEqual({ notes: [], errors: [] });
  });

  it('takes each type by its name, or the usual others in either language', () => {
    for (const t of NOTE_TYPES) expect(parseReleaseNotes(block({ ...complete, type: t })).notes[0]!.type).toBe(t);
    for (const [name, t] of Object.entries(TYPE_NAMES)) {
      expect(parseReleaseNotes(block({ ...complete, type: name })).notes[0]!.type, name).toBe(t);
      expect(parseReleaseNotes(block({ ...complete, type: name.toUpperCase() })).notes[0]!.type, name).toBe(t);
    }
    expect(parseReleaseNotes(block({ ...complete, type: 'Bug   fix' })).notes[0]!.type).toBe('fix');
    expect(TYPE_NAMES).toMatchObject({ 新功能: 'feature', 優化: 'improvement', 修復問題: 'fix', 文件更新: 'docs', 其他: 'other' });
  });

  it('reads several blocks, one for each thing a change does, and at most a few', () => {
    const two = `${block(complete)}\n\n${block({ ...complete, type: 'feature' })}`;
    expect(parseReleaseNotes(two).notes.map((n) => n.type)).toEqual(['fix', 'feature']);
    const many = Array.from({ length: NOTES_PER_CHANGE + 1 }, () => block(complete)).join('\n');
    expect(parseReleaseNotes(many).notes).toEqual([]);
    expect(parseReleaseNotes(many).errors).toEqual([
      `There are ${NOTES_PER_CHANGE + 1} release notes: a change has at most ${NOTES_PER_CHANGE}. Say what it does for users in fewer.`,
    ]);
  });

  it('says what is wrong with a block, which then gives no note, while the others still do', () => {
    const errors = (fields: Record<string, string>) => parseReleaseNotes(block(fields)).errors;
    expect(errors({})).toEqual([
      'Release note 1: type is missing: feature, improvement, fix, docs, other.',
      'Release note 1: summary is missing: what changed, in English, in the words of someone who uses Harness Relay.',
      'Release note 1: impact is missing: what it means for them, in English.',
      'Release note 1: summary-zh-TW is missing: 改了什麼，用繁體中文，用使用者的話說.',
      'Release note 1: impact-zh-TW is missing: 對使用者的影響，用繁體中文.',
    ]);
    // The template's empty block.
    expect(errors({ type: '', summary: '', impact: '', 'summary-zh-TW': '', 'impact-zh-TW': '' })).toHaveLength(5);
    expect(errors({ ...complete, type: 'refactor' })).toEqual([
      'Release note 1: type "refactor" is not one of feature, improvement, fix, docs, other.',
    ]);
    expect(errors({ ...complete, impact: 'x'.repeat(NOTE_FIELD_LIMIT + 1) })).toEqual([
      `Release note 1: impact is ${NOTE_FIELD_LIMIT + 1} characters long: at most ${NOTE_FIELD_LIMIT}.`,
    ]);
    expect(errors({ ...complete, impact: 'x'.repeat(NOTE_FIELD_LIMIT) })).toEqual([]);
    expect(parseReleaseNotes(`${block(complete).replace('type: fix', 'type: fix\ntype: docs')}`).errors).toEqual([
      'Release note 1: type is given twice.',
    ]);
    expect(parseReleaseNotes(block(complete).replace('```release-note\n', '```release-note\ntitle: x\n')).errors).toEqual([
      '"title" is not one of its keys: type, summary, impact, summary-zh-TW, impact-zh-TW.'.replace(/^/, 'Release note 1: '),
    ]);
    expect(parseReleaseNotes(block(complete).replace('```release-note\n', '```release-note\nJust some text\n')).errors).toEqual([
      'Release note 1: "Just some text" comes before any key: start each value with its key (type:, summary:, …).',
    ]);
    // A block that is not closed ends the reading there.
    expect(parseReleaseNotes(`${block(complete)}\n\`\`\`release-note\ntype: fix`)).toEqual({
      notes: [expect.objectContaining({ type: 'fix' })],
      errors: ['Release note 2 has no closing ```.'],
    });
    // The second block's problem leaves the first one's note.
    const mixed = parseReleaseNotes(`${block(complete)}\n${block({ ...complete, summary: '' })}`);
    expect(mixed.notes).toHaveLength(1);
    expect(mixed.errors).toEqual([
      'Release note 2: summary is missing: what changed, in English, in the words of someone who uses Harness Relay.',
    ]);
  });

  it("leaves out what HTML comments hold: the template's guidance", () => {
    expect(parseReleaseNotes(`<!-- For example:\n${block(complete)}\n-->`)).toEqual({ notes: [], errors: [] });
    expect(parseReleaseNotes(`<!-- guidance -->\n${block(complete)}\n<!-- more`).notes).toHaveLength(1);
    // An unclosed comment hides the rest, as GitHub shows it.
    expect(parseReleaseNotes(`<!-- guidance\n${block(complete)}`).notes).toEqual([]);
    // But only one that starts a line: a `<!--` in a sentence or in code hides nothing, as on GitHub.
    expect(parseReleaseNotes(`Type \`<!--\` to start a comment.\n\n${block(complete)}`).notes).toHaveLength(1);
    expect(parseReleaseNotes(`Text <!-- an aside\n${block(complete)}`).notes).toHaveLength(1);
    // And what a block holds is as written, a `<!--` too.
    expect(parseReleaseNotes(block({ ...complete, impact: 'Write <!-- in a note.' })).notes[0]!.impact).toBe('Write <!-- in a note.');
  });

  it('takes no block shown as an example inside another code block', () => {
    // (A ```markdown example holding a ``` block would end at the block's closing fence, on GitHub too.)
    for (const outer of ['````', '~~~', '````markdown']) {
      const close = outer.replace(/[a-z]+$/, '');
      expect(parseReleaseNotes(`${outer}\n${block(complete)}\n${close}`), outer).toEqual({ notes: [], errors: [] });
      expect(parseReleaseNotes(`${outer}\n${block(complete)}\n${close}\n\n${block(complete)}`).notes, outer).toHaveLength(1);
    }
    // A code span on a line of its own is no code block.
    expect(parseReleaseNotes(`\`\`\`inline\`\`\`\n${block(complete)}`).notes).toHaveLength(1);
  });
});

describe("a note's text", () => {
  it('stays text on one line: no HTML, link, image or emphasis of its own, and nobody notified', () => {
    expect(noteMarkdown('  Pick a\n theme  ')).toBe('Pick a theme');
    expect(noteMarkdown('<img src=x onerror=alert(1)> and <b>bold</b>')).toBe('&lt;img src=x onerror=alert(1)> and &lt;b>bold&lt;/b>');
    expect(noteMarkdown('[Download](https://evil.example/x) ![i](y)')).toBe('\\[Download\\](`https://evil.example/x`) !\\[i\\](y)');
    expect(noteMarkdown('See https://example.com/docs. And www.example.com, too')).toBe(
      'See `https://example.com/docs`. And `www.example.com`, too',
    );
    expect(noteMarkdown('A **bold** _move_ \\ here')).toBe('A \\*\\*bold\\*\\* \\_move\\_ \\\\ here');
    expect(noteMarkdown('Thanks @alice, mail dev@example.com. Or a.b+c@mail.example.org')).toBe(
      'Thanks `@alice`, mail `dev@example.com`. Or `a.b+c@mail.example.org`',
    );
    // Code spans as written.
    expect(noteMarkdown('Run `npm start -- <dir>` or `@types/node`')).toBe('Run `npm start -- <dir>` or `@types/node`');
    expect(noteMarkdown('Use ``a ` b`` here')).toBe('Use ``a ` b`` here');
  });

  it('shows a backtick that opens no code span as one, so that it pairs with nothing', () => {
    // A run closed only by a run of as many: ``…` is no code span, and what it holds stays text.
    expect(noteMarkdown('``<a href="https://evil.example">click</a>`')).toBe(
      '&#96;&#96;&lt;a href="`https://evil.example"`>click&lt;/a>&#96;',
    );
    expect(noteMarkdown('a ``**b**` c')).toBe('a &#96;&#96;\\*\\*b\\*\\*&#96; c');
    expect(noteMarkdown('``@octocat`')).toBe('&#96;&#96;`@octocat`&#96;');
    // A code span and an address or a name put in code right after it stay two code spans.
    expect(noteMarkdown('a ``b` c ``@octocat')).toBe('a ``b` c ``&#8203;`@octocat`');
    expect(noteMarkdown('@octocat`x` dev@example.com`y`')).toBe('`@octocat`&#8203;`x` `dev@example.com`&#8203;`y`');
    // A backtick in one field never pairs with one in the next.
    const [, en] = userNotesMarkdown([
      {
        url: `${site}/pull/1`,
        title: 't',
        notes: [{ ...note('fix', 1), summary: 'Use the ` key here', impact: 'Then `<a href="https://evil.example">click</a>` works' }],
      },
    ]).split('### Bug fixes\n');
    expect(en!.split('\n')[0]).toBe(
      `- **Use the &#96; key here** *What it means for you:* Then \`<a href="https://evil.example">click</a>\` works ([#1](${site}/pull/1))`,
    );
  });

  it('takes no longer than the text is long', () => {
    // A long run of the characters an e-mail address starts with, and many changes cut to a limit.
    expect(noteMarkdown('a'.repeat(200_000))).toHaveLength(200_000);
    const many = Array.from({ length: 4000 }, (_, i): NoteItem => ({ url: `${site}/pull/${i}`, title: `Change ${i}`, notes: [] }));
    const cut = userNotesMarkdown(many, 20_000);
    expect(cut.length).toBeLessThanOrEqual(20_000);
    expect(cut).toMatch(/- … and \d+ more: see every commit below, or the Full Changelog\./);
  });

  it("links to the change's pull request or commit", () => {
    expect(refOf(`${site}/pull/297`)).toBe('#297');
    expect(refOf(`${site}/commit/859a8740fe893c480865aa99f456b76c89af553f`)).toBe('859a874');
    expect(refOf('https://example.com')).toBe('https://example.com');
  });
});

describe('the notes for users', () => {
  it('lists each note under its type, new features first, in English and then in Traditional Chinese', () => {
    const items: NoteItem[] = [
      { url: `${site}/pull/2`, title: 'Fix it', notes: [note('fix', 1)] },
      { url: `${site}/commit/${'a'.repeat(40)}`, title: 'Tidy the CI', notes: [] },
      { url: `${site}/pull/3`, title: 'Add and document a theme', notes: [note('docs', 2), note('feature', 3)] },
    ];
    expect(userNotesMarkdown(items)).toBe(
      [
        "## What's new",
        '',
        '### New features',
        `- **Summary 3.** *What it means for you:* Impact 3. ([#3](${site}/pull/3))`,
        '',
        '### Bug fixes',
        `- **Summary 1.** *What it means for you:* Impact 1. ([#2](${site}/pull/2))`,
        '',
        '### Documentation',
        `- **Summary 2.** *What it means for you:* Impact 2. ([#3](${site}/pull/3))`,
        '',
        '### Other',
        `- Tidy the CI ([aaaaaaa](${site}/commit/${'a'.repeat(40)}))`,
        '',
        '## 本版更新',
        '',
        '### 新功能',
        `- **摘要 3。** *對你的影響*：影響 3。（[#3](${site}/pull/3)）`,
        '',
        '### 修復問題',
        `- **摘要 1。** *對你的影響*：影響 1。（[#2](${site}/pull/2)）`,
        '',
        '### 文件更新',
        `- **摘要 2。** *對你的影響*：影響 2。（[#3](${site}/pull/3)）`,
        '',
        '### 其他',
        `- Tidy the CI（[aaaaaaa](${site}/commit/${'a'.repeat(40)})）`,
        '',
      ].join('\n'),
    );
    // Every type's heading, in each language.
    const all = userNotesMarkdown([{ url: `${site}/pull/1`, title: 't', notes: NOTE_TYPES.map((t, i) => note(t, i)) }]);
    for (const h of [
      'New features',
      'Improvements',
      'Bug fixes',
      'Documentation',
      'Other',
      '新功能',
      '優化',
      '修復問題',
      '文件更新',
      '其他',
    ])
      expect(all).toContain(`\n### ${h}\n`);
    expect(userNotesMarkdown([])).toBe('');
  });

  it("keeps what a note says as text, and a change's subject too", () => {
    const md = userNotesMarkdown([
      {
        url: `${site}/pull/1`,
        title: 't',
        notes: [{ ...note('feature', 1), summary: 'Use <b>[x](https://e.example)</b> @bob', impactZh: '請看 https://e.example' }],
      },
      { url: `${site}/pull/2`, title: '# Ping @alice <i>', notes: [] },
    ]);
    expect(md).toContain('- **Use &lt;b>\\[x\\](`https://e.example`)&lt;/b> `@bob`** *What it means for you:*');
    expect(md).toContain('*對你的影響*：請看 `https://e.example`（');
    expect(md).toContain(`- # Ping \`@alice\` &lt;i> ([#2](${site}/pull/2))`);
  });

  it('keeps the first entries that fit, new features first, and says how many more there are', () => {
    const items: NoteItem[] = Array.from({ length: 40 }, (_, i) => ({
      url: `${site}/pull/${i + 1}`,
      title: `Change ${i + 1}`,
      notes: [note(i < 5 ? 'other' : 'feature', i + 1)],
    }));
    const full = userNotesMarkdown(items);
    expect(userNotesMarkdown(items, full.length)).toBe(full);
    const cut = userNotesMarkdown(items, 3000);
    expect(cut.length).toBeLessThanOrEqual(3000);
    expect(cut).toContain('### New features');
    expect(cut).not.toContain('### Other');
    const shown = cut
      .split('## 本版更新')[0]!
      .split('\n')
      .filter((l) => l.startsWith('- **')).length;
    expect(shown).toBeGreaterThan(5);
    expect(cut).toContain(`\n- … and ${40 - shown} more: see every commit below, or the Full Changelog.\n`);
    expect(cut).toContain(`\n- ……另有 ${40 - shown} 項，請見下方的所有提交或 Full Changelog。\n`);
    // Nothing at all fits: nothing.
    expect(userNotesMarkdown(items, 10)).toBe('');
  });
});

describe("the check of a pull request's description", () => {
  it('passes a complete release note, and says what is missing otherwise', () => {
    expect(checkDescription(`## Release note\n\n${block(complete)}`)).toEqual({
      ok: true,
      notes: [expect.objectContaining({ type: 'fix' })],
      messages: [],
    });
    const none = checkDescription('## What and why\n\nIt fixes things.');
    expect(none.ok).toBe(false);
    expect(none.messages[0]).toContain('The description has no release note.');
    expect(checkDescription(null).ok).toBe(false);
    // One complete block does not let another one's problem pass.
    const mixed = checkDescription(`${block(complete)}\n${block({ ...complete, type: 'misc' })}`);
    expect(mixed.ok).toBe(false);
    expect(mixed.messages).toEqual(['Release note 2: type "misc" is not one of feature, improvement, fix, docs, other.']);
  });

  it('links its preview to the pull request when it knows it, and to a stand-in otherwise', () => {
    expect(pullUrl('Agentic-System-Lab/harness-relay', '312')).toBe('https://github.com/Agentic-System-Lab/harness-relay/pull/312');
    expect(pullUrl(undefined, '312')).toBe('https://github.com/owner/name/pull/1');
    expect(pullUrl('o/r', '1; rm')).toBe('https://github.com/owner/name/pull/1');
    expect(pullUrl('o/r/x', '3')).toBe('https://github.com/owner/name/pull/1');
  });

  it('runs with plain node, as the workflow runs it', () => {
    const summary = join(dir, 'summary.md');
    writeFileSync(summary, '');
    const run = (env: Record<string, string>, args = ['check']) => {
      const r = spawnSync(process.execPath, [resolve('scripts/release-notes.ts'), ...args], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '', GITHUB_REPOSITORY: '', PR_NUMBER: '', PR_BODY: '', ...env },
      });
      return { code: r.status, out: r.stdout, err: r.stderr };
    };
    const ok = run({ PR_BODY: block(complete), GITHUB_REPOSITORY: 'o/r', PR_NUMBER: '7', GITHUB_STEP_SUMMARY: summary });
    expect(ok.code).toBe(0);
    expect(ok.out).toContain("✓ 1 release note. In the release's notes:");
    expect(ok.out).toContain(`- **${complete.summary}** *What it means for you:* ${complete.impact} ([#7](https://github.com/o/r/pull/7))`);
    expect(readFileSync(summary, 'utf8')).toContain('### 修復問題');
    const bad = run({ PR_BODY: 'No note', GITHUB_ACTIONS: 'true' });
    expect(bad.code).toBe(1);
    expect(bad.err).toMatch(/^::error title=Release note::The description has no release note\./m);
    expect(bad.err).toContain('see "Release notes" in docs/developer-guide.md');
    // A problem that spans lines stays one command.
    const odd = run({ PR_BODY: block({ ...complete, type: 'a%b' }), GITHUB_ACTIONS: 'true' });
    expect(odd.err).toContain('type "a%25b" is not one of');
    expect(run({}, []).code).toBe(2);
    expect(run({}, ['check', 'extra']).code).toBe(2);
  });
});

describe('the release note workflow', () => {
  const workflow = readFileSync('.github/workflows/release-note.yml', 'utf8');

  it("checks every pull request's description again whenever it is edited, a bot's excepted", () => {
    expect(workflow).toMatch(/^on:\n {2}pull_request:\n {4}types: \[opened, edited, reopened, synchronize, ready_for_review\]$/m);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(workflow).toContain("if: github.event.pull_request.user.type != 'Bot'");
    expect(workflow).toContain('run: node scripts/release-notes.ts check');
    // Only the check runs: no npm ci, no secret.
    const code = workflow
      .split('\n')
      .filter((l) => !l.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toMatch(/npm (ci|install)|secrets\./);
  });

  it('never puts the description into a command (script injection)', () => {
    expect(workflow).toContain('PR_BODY: ${{ github.event.pull_request.body }}');
    const runs = workflow.split('\n').filter((l) => /^\s*(- )?run:/.test(l));
    expect(runs).toEqual(['        run: node scripts/release-notes.ts check']);
    expect(workflow.match(/\$\{\{[^}]*\}\}/g)).toEqual([
      '${{ github.event.pull_request.number }}',
      '${{ github.event.pull_request.body }}',
      '${{ github.event.pull_request.number }}',
    ]);
  });
});

describe('the pull request template', () => {
  const template = readFileSync('.github/pull_request_template.md', 'utf8');

  it('has the empty release-note block the check asks to fill in, with each type named in both languages', () => {
    const { notes, errors } = parseReleaseNotes(template);
    expect(notes).toEqual([]);
    // One block, every field asked for, and nothing else wrong with it.
    expect(errors).toHaveLength(5);
    expect(errors.every((e) => e.startsWith('Release note 1: ') && e.includes(' is missing: '))).toBe(true);
    expect(template).toContain('## Release note · 版本說明');
    for (const t of NOTE_TYPES) expect(template).toContain(`${t} (`);
    for (const name of ['新功能', '優化', '修復問題', '文件更新', '其他']) expect(template).toContain(name);
    expect(template).toContain('docs/developer-guide.md, "Release notes"');
    expect(template).toContain('docs/developer-guide.zh-TW.md 的「版本說明」');
  });
});

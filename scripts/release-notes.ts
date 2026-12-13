/**
 * A release's notes for the people who use Harness Relay: each change as what it is (a new feature,
 * an improvement, a bug fix, a documentation update, or other), in their words, with what it means
 * for them, in English and in Traditional Chinese. scripts/release.ts puts them at the top of a
 * release's notes (never a release candidate's), above every commit, folded away for developers.
 *
 * Each change says it in a release-note block: in its pull request's description (the pull request
 * template's "Release note" section), or, for a commit pushed to main, in its commit message. A change
 * may have several, one for each thing it does; a change without one is listed under Other by its
 * subject, and the Release workflow warns about it.
 *
 *   ```release-note
 *   type: fix
 *   summary: Restarting Harness Relay while an agent replies no longer loses the reply.
 *   impact: If the server restarts mid-answer, you get the whole answer once it is back.
 *   summary-zh-TW: Agent 回覆到一半時重新啟動 Harness Relay，不會再遺失這則回覆。
 *   impact-zh-TW: 伺服器在回答途中重新啟動，回來後你會收到完整的回答。
 *   ```
 *
 * `type` is one of NOTE_TYPES (or a name in TYPE_NAMES, 新功能 and the like); a line that is not
 * `key: value` continues the value before it, so that a commit message may wrap its lines.
 *
 * Usage:
 *   node scripts/release-notes.ts check     the pull request's description (PR_BODY) has a release
 *                                           note, and every block in it is complete, and how it will
 *                                           read (linked to PR_NUMBER in GITHUB_REPOSITORY): the
 *                                           Release note workflow (.github/workflows/release-note.yml)
 *
 * Only erasable TypeScript here, and only Node's own modules: the workflows run it with plain `node`,
 * and the desktop app bundles it with scripts/release.ts.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** What a change is, in the order a release's notes list them. */
export const NOTE_TYPES = ['feature', 'improvement', 'fix', 'docs', 'other'] as const;
export type NoteType = (typeof NOTE_TYPES)[number];

/** One thing a change does, for the people who use Harness Relay. */
export interface UserNote {
  type: NoteType;
  /** What changed, in English. */
  summary: string;
  /** What it means for them, in English. */
  impact: string;
  /** What changed, in Traditional Chinese. */
  summaryZh: string;
  /** What it means for them, in Traditional Chinese. */
  impactZh: string;
}

/** The names a block may give its type: NOTE_TYPES, and the usual others, in either language. */
export const TYPE_NAMES: Readonly<Record<string, NoteType>> = {
  feature: 'feature',
  'new feature': 'feature',
  新功能: 'feature',
  improvement: 'improvement',
  enhancement: 'improvement',
  優化: 'improvement',
  fix: 'fix',
  bugfix: 'fix',
  'bug fix': 'fix',
  修復問題: 'fix',
  修復: 'fix',
  docs: 'docs',
  documentation: 'docs',
  文件更新: 'docs',
  文件: 'docs',
  other: 'other',
  其他: 'other',
};

/** A block's keys, and the field each one fills. */
const KEYS: Readonly<Record<string, keyof UserNote>> = {
  type: 'type',
  summary: 'summary',
  impact: 'impact',
  'summary-zh-tw': 'summaryZh',
  'impact-zh-tw': 'impactZh',
};

/** How each field is named in what the check says. */
const KEY_OF: Readonly<Record<keyof UserNote, string>> = {
  type: 'type',
  summary: 'summary',
  impact: 'impact',
  summaryZh: 'summary-zh-TW',
  impactZh: 'impact-zh-TW',
};

/** The longest a summary or an impact may be, in characters. */
export const NOTE_FIELD_LIMIT = 500;

/** The most blocks one change may have. */
export const NOTES_PER_CHANGE = 5;

const OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*release-note[ \t]*$/i;
/** A line that opens a fenced code block, as GitHub reads one: a backtick fence's info has no backtick. */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
/** A line that starts an HTML comment, which hides every line up to the one it ends on. */
const COMMENT = /^ {0,3}<!--/;
const KEY_LINE = /^([A-Za-z][\w-]*)[ \t]*:(.*)$/;

/**
 * The release-note blocks in a pull request's description or a commit message, as GitHub shows it:
 * the complete ones as notes, and what is wrong with each one that is not (a block with a problem
 * gives no note). A block in an HTML comment (which a description does not show: the template's
 * guidance) or inside another code block (an example of one) is none.
 */
export function parseReleaseNotes(text: string | null | undefined): { notes: UserNote[]; errors: string[] } {
  const notes: UserNote[] = [];
  const errors: string[] = [];
  const lines = (text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (COMMENT.test(line)) {
      // Every line up to the one with its end (this one, or none: then all the rest).
      while (i < lines.length && !lines[i]!.includes('-->')) i++;
      continue;
    }
    const fenced = FENCE.exec(line);
    if (!fenced || (fenced[1]![0] === '`' && fenced[2]!.includes('`'))) continue;
    const fence = fenced[1]!;
    const close = new RegExp(`^ {0,3}${fence[0] === '`' ? '`' : '~'}{${fence.length},}[ \\t]*$`);
    const body: string[] = [];
    let closed = false;
    for (i++; i < lines.length; i++) {
      if (close.test(lines[i]!)) {
        closed = true;
        break;
      }
      body.push(lines[i]!);
    }
    // Another code block, skipped whole: what it holds is shown as it is, a block written in it too.
    if (!OPEN.test(line)) continue;
    count++;
    const name = `Release note ${count}`;
    if (!closed) {
      errors.push(`${name} has no closing ${fence}.`);
      break;
    }
    const read = readBlock(body);
    if (read.errors.length) errors.push(...read.errors.map((e) => `${name}: ${e}`));
    else notes.push(read.note!);
  }
  if (count > NOTES_PER_CHANGE) {
    errors.push(`There are ${count} release notes: a change has at most ${NOTES_PER_CHANGE}. Say what it does for users in fewer.`);
    return { notes: [], errors };
  }
  return { notes, errors };
}

function readBlock(body: readonly string[]): { note?: UserNote; errors: string[] } {
  const errors: string[] = [];
  const values: Partial<Record<keyof UserNote, string>> = {};
  let last: keyof UserNote | undefined;
  for (const raw of body) {
    const line = raw.trim();
    if (!line) continue;
    const m = KEY_LINE.exec(line);
    const field = m ? KEYS[m[1]!.toLowerCase()] : undefined;
    if (m && field) {
      if (values[field] !== undefined) errors.push(`${KEY_OF[field]} is given twice.`);
      values[field] = m[2]!.trim();
      last = field;
    } else if (m && !last) {
      errors.push(`"${m[1]}" is not one of its keys: ${Object.values(KEY_OF).join(', ')}.`);
    } else if (last) {
      // A line of its own continues the value before it (a commit message's wrapped line).
      values[last] = `${values[last]} ${line}`.trim();
    } else {
      errors.push(`"${line.slice(0, 40)}" comes before any key: start each value with its key (type:, summary:, …).`);
    }
  }
  const typeName = values.type?.toLowerCase().replace(/\s+/g, ' ');
  const type = typeName ? TYPE_NAMES[typeName] : undefined;
  if (!values.type) errors.push(`type is missing: ${NOTE_TYPES.join(', ')}.`);
  else if (!type) errors.push(`type "${values.type}" is not one of ${NOTE_TYPES.join(', ')}.`);
  for (const field of ['summary', 'impact', 'summaryZh', 'impactZh'] as const) {
    const v = values[field];
    if (!v) errors.push(`${KEY_OF[field]} is missing: ${what(field)}.`);
    else if (v.length > NOTE_FIELD_LIMIT) errors.push(`${KEY_OF[field]} is ${v.length} characters long: at most ${NOTE_FIELD_LIMIT}.`);
  }
  if (errors.length) return { errors };
  return {
    note: { type: type!, summary: values.summary!, impact: values.impact!, summaryZh: values.summaryZh!, impactZh: values.impactZh! },
    errors,
  };
}

function what(field: 'summary' | 'impact' | 'summaryZh' | 'impactZh'): string {
  return {
    summary: 'what changed, in English, in the words of someone who uses Harness Relay',
    impact: 'what it means for them, in English',
    summaryZh: '改了什麼，用繁體中文，用使用者的話說',
    impactZh: '對使用者的影響，用繁體中文',
  }[field];
}

/**
 * Each `@name` put in code, so that GitHub links and notifies nobody: wherever GitHub would take it for
 * one (after anything but a letter, a digit, a backtick or a word's `_`: `_@name_` and `a/@name` too),
 * with what is attached to it (`@scope/package@latest`, whose `@latest` GitHub would link once the rest
 * is in code), but not an address (`dev@example.com`, `dev_@example.com`).
 */
export function codeMentions(text: string): string {
  return text.replace(
    /(?<![A-Za-z0-9`])(?<![A-Za-z0-9]_)@([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\/[\w.-]*[\w-])?(?:@[\w.-]*[\w-])*)/g,
    '`@$1`',
  );
}

/**
 * A text cut into its code spans and the text between them, as GitHub reads them: a run of backticks
 * opens one only when a run of as many closes it, every other run is text (CommonMark).
 */
export function codeSpans(text: string): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = [];
  let plain = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] !== '`') {
      plain += text[i++];
      continue;
    }
    let n = 1;
    while (text[i + n] === '`') n++;
    let close = -1;
    for (let j = i + n; j < text.length;) {
      if (text[j] !== '`') {
        j++;
        continue;
      }
      let m = 1;
      while (text[j + m] === '`') m++;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      plain += '`'.repeat(n);
      i += n;
      continue;
    }
    if (plain) parts.push({ code: false, text: plain });
    plain = '';
    parts.push({ code: true, text: text.slice(i, close + n) });
    i = close + n;
  }
  if (plain) parts.push({ code: false, text: plain });
  return parts;
}

/**
 * A note's text as Markdown inside a list item, read as text and nothing more, since a pull request's
 * description can be edited after it is merged: on one line, no HTML, no link or image of its own (a
 * web or e-mail address shown in code, which GitHub does not link), no emphasis that would end the
 * item's bold, and nobody notified it merely names. Code spans stay as written; a backtick that opens
 * none is shown as one, so that it cannot pair with one of another field or of the link.
 */
export function noteMarkdown(text: string): string {
  return joinCode(codeSpans(text.replace(/\s+/g, ' ').trim()).flatMap((part) => (part.code ? [part.text] : plainText(part.text))));
}

/**
 * Pieces of Markdown one after the other, a zero-width space between two where one ends a code span
 * and the next starts one, so that their backticks stay two runs rather than one that closes neither.
 */
export function joinCode(pieces: readonly string[]): string {
  let out = '';
  for (const p of pieces) out += out.endsWith('`') && p.startsWith('`') ? `&#8203;${p}` : p;
  return out;
}

/**
 * A web address, or an e-mail address as GitHub would link it (tried only where a run of the
 * characters it starts with starts, which keeps a long run of them from taking quadratic time).
 */
const ADDRESS = /((?:https?:\/\/|www\.)[^\s<>`]+|(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i;

function plainText(text: string): string[] {
  return text.split(ADDRESS).flatMap((part, i) => {
    if (i % 2) {
      // An address in code; the punctuation after it stays out.
      const [, address, after] = /^(.*?)([.,;:!?)\]]*)$/.exec(part)!;
      return [`\`${address}\``, escapeText(after!)];
    }
    return [codeMentions(escapeText(part))];
  });
}

function escapeText(text: string): string {
  return text
    .replace(/[\\*_[\]]/g, '\\$&')
    .replace(/</g, '&lt;')
    .replace(/`/g, '&#96;');
}

/** One change in a release's notes for users. */
export interface NoteItem {
  /** Its link: the pull request it merged, or the commit. */
  url: string;
  /** Its subject, shown under Other when it has no note. */
  title: string;
  /** Its notes: none when it has no complete release-note block. */
  notes: readonly UserNote[];
}

/** What a link to a change shows: the pull request's number, or the commit's short SHA. */
export function refOf(url: string): string {
  const pull = /\/pull\/(\d+)$/.exec(url);
  if (pull) return `#${pull[1]}`;
  const commit = /\/commit\/([0-9a-f]{7,40})$/.exec(url);
  return commit ? commit[1]!.slice(0, 7) : url;
}

const WORDS = {
  en: {
    heading: "## What's new",
    types: { feature: 'New features', improvement: 'Improvements', fix: 'Bug fixes', docs: 'Documentation', other: 'Other' },
    impact: (s: string) => ` *What it means for you:* ${s}`,
    link: (ref: string, url: string) => ` ([${ref}](${url}))`,
    more: (n: number) => `- … and ${n} more: see every commit below, or the Full Changelog.`,
  },
  zh: {
    heading: '## 本版更新',
    types: { feature: '新功能', improvement: '優化', fix: '修復問題', docs: '文件更新', other: '其他' },
    impact: (s: string) => ` *對你的影響*：${s}`,
    link: (ref: string, url: string) => `（[${ref}](${url})）`,
    more: (n: number) => `- ……另有 ${n} 項，請見下方的所有提交或 Full Changelog。`,
  },
} as const;

/** One entry: a note of a change, or a change without one (under Other, by its subject). */
interface Entry {
  type: NoteType;
  note?: UserNote;
  item: NoteItem;
}

/** The entries in the order the notes list them: by type, then as the changes came in. */
function entriesOf(items: readonly NoteItem[]): Entry[] {
  const all = items.flatMap((item): Entry[] =>
    item.notes.length ? item.notes.map((note) => ({ type: note.type, note, item })) : [{ type: 'other', item }],
  );
  return NOTE_TYPES.flatMap((t) => all.filter((e) => e.type === t));
}

function entryLine(e: Entry, lang: 'en' | 'zh'): string {
  const w = WORDS[lang];
  const link = w.link(refOf(e.item.url), e.item.url);
  if (!e.note) return `- ${noteMarkdown(e.item.title)}${link}`;
  const [summary, impact] = lang === 'en' ? [e.note.summary, e.note.impact] : [e.note.summaryZh, e.note.impactZh];
  return `- **${noteMarkdown(summary)}**${w.impact(noteMarkdown(impact))}${link}`;
}

function section(entries: readonly Entry[], lang: 'en' | 'zh', more: number): string[] {
  const w = WORDS[lang];
  const out: string[] = [w.heading];
  for (const t of NOTE_TYPES) {
    const of = entries.filter((e) => e.type === t);
    if (of.length) out.push('', `### ${w.types[t]}`, ...of.map((e) => entryLine(e, lang)));
  }
  if (more) out.push('', w.more(more));
  return out;
}

/**
 * The notes for users: What's new, then 本版更新, each with a heading for each type a change has
 * (New features, Improvements, Bug fixes, Documentation, Other), each entry what changed and what it
 * means for them, linked to its pull request or commit. Empty without changes. Longer than `limit`
 * characters, it keeps the first entries (new features first, other last) in both languages, and
 * says how many more there are.
 */
export function userNotesMarkdown(items: readonly NoteItem[], limit = Infinity): string {
  const entries = entriesOf(items);
  if (!entries.length) return '';
  const render = (n: number) =>
    `${[...section(entries.slice(0, n), 'en', entries.length - n), '', ...section(entries.slice(0, n), 'zh', entries.length - n)].join('\n')}\n`;
  const all = render(entries.length);
  if (all.length <= limit) return all;
  // The most entries that fit with the line that says how many more: each one more makes the notes
  // longer (by more than the count's digits), so a binary search finds it.
  let best = -1;
  for (let lo = 0, hi = entries.length - 1; lo <= hi;) {
    const mid = (lo + hi) >> 1;
    if (render(mid).length <= limit) {
      best = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best < 0 ? '' : render(best);
}

/** What the check says, and whether it passed. */
export function checkDescription(body: string | null | undefined): { ok: boolean; notes: UserNote[]; messages: string[] } {
  const { notes, errors } = parseReleaseNotes(body);
  if (errors.length) return { ok: false, notes, messages: errors };
  if (!notes.length)
    return {
      ok: false,
      notes,
      messages: [
        'The description has no release note. Fill in the "Release note" section of the pull request template: a ```release-note block with type, summary, impact, summary-zh-TW and impact-zh-TW.',
      ],
    };
  return { ok: true, notes, messages: [] };
}

/** A message as the data of a GitHub Actions command: `%`, CR and LF escaped. */
export function actionsData(message: string): string {
  return message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function main(argv: string[]): number {
  if (argv[0] !== 'check' || argv.length !== 1) {
    console.error('Usage: node scripts/release-notes.ts check   (the pull request description in PR_BODY)');
    return 2;
  }
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const result = checkDescription(process.env.PR_BODY);
  if (!result.ok) {
    for (const m of result.messages) console.error(inActions ? `::error title=Release note::${actionsData(m)}` : `✗ ${m}`);
    console.error('Every change says what it means for the people who use Harness Relay: see "Release notes" in docs/developer-guide.md.');
    return 1;
  }
  const preview = userNotesMarkdown([
    { url: pullUrl(process.env.GITHUB_REPOSITORY, process.env.PR_NUMBER), title: '', notes: result.notes },
  ]);
  console.log(`✓ ${result.notes.length} release note${result.notes.length === 1 ? '' : 's'}. In the release's notes:\n\n${preview}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `In the release's notes:\n\n${preview}`);
  return 0;
}

/** The pull request's page, for the preview: owner/name and its number when given as they should be, else a stand-in. */
export function pullUrl(repo: string | undefined, number: string | undefined): string {
  const r = repo?.trim();
  const n = number?.trim();
  return r && n && /^[\w.-]+\/[\w.-]+$/.test(r) && /^\d+$/.test(n)
    ? `https://github.com/${r}/pull/${n}`
    : 'https://github.com/owner/name/pull/1';
}

// process.exitCode rather than process.exit(), which could cut off output still on its way to a pipe.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

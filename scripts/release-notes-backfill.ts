/**
 * Once: the notes of every release published before releases had notes for users get them, as the
 * Release workflow writes them now (scripts/release-notes.ts): each change as what it is (a new
 * feature, an improvement, a bug fix, a documentation update, or other) and what it means for the
 * people who use Harness Relay, in English and in Traditional Chinese, above every commit, folded
 * away for developers. Release candidates keep their notes.
 *
 * The notes for users of each change those releases list are in scripts/release-notes-backfill.json,
 * by the change's address (its pull request's page, or its commit's). Each release's notes keep
 * everything they had, word for word: what comes before "## What's Changed" (the download), then the
 * notes for users, then the list of commits, folded, then New Contributors and Full Changelog. A
 * release whose notes have them already (written by the Release workflow, or by an earlier run) is
 * left as it is, so a second run changes nothing. It makes no release and moves no tag.
 *
 * With --pulls, each merged pull request among those changes gets its notes in its description
 * instead, where the Release workflow now reads them (a "Release note" section at its end, with a
 * release-note block for each note), unless its description has a block already.
 *
 * Usage:
 *   node scripts/release-notes-backfill.ts [--out <dir>]   what would change, release by release,
 *                                                          and each new text in <dir> when given
 *   node scripts/release-notes-backfill.ts --apply         writes them to GitHub, then reads each one
 *                                                          back to check it
 *   node scripts/release-notes-backfill.ts --pulls [--out <dir> | --apply]
 *                                                          the same for the pull requests' descriptions
 *
 * Through `gh` (signed in as gh is, or with GH_TOKEN), in GITHUB_REPOSITORY or origin's repository:
 * the Backfill release notes workflow (.github/workflows/release-notes-backfill.yml), run by hand.
 *
 * Only erasable TypeScript here, and only Node's own modules: the workflow runs it with plain `node`.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { actionsData, COMMITS_FOLD, parseVersion, repoOfRemote } from './release.ts';
import { parseReleaseNotes, userNotesMarkdown, type NoteItem, type UserNote } from './release-notes.ts';

/** The notes for users of each change, by its address. */
export type BackfillNotes = Readonly<Record<string, readonly UserNote[]>>;

/** Where the notes are kept. */
export const BACKFILL_FILE = fileURLToPath(new URL('release-notes-backfill.json', import.meta.url));

/** GitHub keeps a release's notes up to this many characters. */
export const BODY_LIMIT = 125_000;

/** The heading a release's notes for users start with: notes that have it are left as they are. */
const FOR_USERS = /^## What's new$/m;

/** A line of GitHub's list of changes: the subject, its author, and its pull request's or commit's page. */
const CHANGE_LINE = /^\* (.*) by (.+?) in (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/\d+|commit\/[0-9a-f]{7,40}))$/;

export type Rewrite =
  { kind: 'rewrite'; body: string; changes: number; missing: string[] } | { kind: 'done' } | { kind: 'skip'; reason: string };

/**
 * A release's notes with its notes for users added, or why they are left as they are. Nothing of what
 * they had is lost: it is all still in the new text, in the same order, only the list folded.
 */
export function rewriteBody(original: string, notes: BackfillNotes): Rewrite {
  const body = original.replace(/\r\n/g, '\n');
  if (FOR_USERS.test(body)) return { kind: 'done' };
  const lines = body.split('\n');
  const start = lines.indexOf("## What's Changed");
  if (start < 0) return { kind: 'skip', reason: 'its notes have no "## What\'s Changed" list' };
  if (lines.indexOf("## What's Changed", start + 1) >= 0) return { kind: 'skip', reason: 'its notes have two "## What\'s Changed" lists' };
  let end = start + 1;
  while (end < lines.length && lines[end]!.startsWith('* ')) end++;
  const list = lines.slice(start, end);
  const items: NoteItem[] = [];
  const missing: string[] = [];
  for (const line of list.slice(1)) {
    const m = CHANGE_LINE.exec(line);
    if (!m) return { kind: 'skip', reason: `a line of its list is not a change: ${line}` };
    const found = Object.hasOwn(notes, m[3]!) ? notes[m[3]!]! : [];
    if (!found.length) missing.push(m[3]!);
    items.push({ url: m[3]!, title: m[1]!, notes: found });
  }
  if (!items.length) return { kind: 'skip', reason: 'its list has no changes' };
  if (missing.length === items.length) return { kind: 'skip', reason: 'none of its changes has notes for users in the backfill' };
  const head = lines.slice(0, start).join('\n');
  const tail = lines.slice(end).join('\n').replace(/^\n+/, '');
  const next = [
    head ? `${head}\n` : '',
    userNotesMarkdown(items),
    '\n',
    [...COMMITS_FOLD.open, ...list, ...COMMITS_FOLD.close].join('\n'),
    '\n',
    tail,
  ].join('');
  if (next.length > BODY_LIMIT)
    return { kind: 'skip', reason: `its new notes would be ${next.length} characters, over GitHub's ${BODY_LIMIT}` };
  return { kind: 'rewrite', body: next, changes: items.length, missing };
}

/** A note as the release-note block a pull request's description has (the template's keys). */
export function releaseNoteBlock(note: UserNote): string {
  return [
    '```release-note',
    `type: ${note.type}`,
    `summary: ${note.summary}`,
    `impact: ${note.impact}`,
    `summary-zh-TW: ${note.summaryZh}`,
    `impact-zh-TW: ${note.impactZh}`,
    '```',
  ].join('\n');
}

/** GitHub keeps a pull request's description up to this many characters. */
export const DESCRIPTION_LIMIT = 65_536;

/**
 * A pull request's description with its notes at its end, in a "Release note" section as the
 * template has it, or why it is left as it is: everything it had stays as it was.
 */
export function describePull(original: string | null, notes: readonly UserNote[]): Rewrite {
  const body = original ?? '';
  const read = parseReleaseNotes(body);
  if (read.notes.length) return { kind: 'done' };
  if (read.errors.length) return { kind: 'skip', reason: `its release note has a problem to fix by hand: ${read.errors[0]}` };
  if (!notes.length) return { kind: 'skip', reason: 'it has no notes for users in the backfill' };
  const section = `## Release note · 版本說明\n\n${notes.map(releaseNoteBlock).join('\n\n')}\n`;
  if (!readsBack(section, notes)) return { kind: 'skip', reason: 'its notes do not make complete release-note blocks' };
  const next = `${body.trimEnd() ? `${body.trimEnd()}\n\n` : ''}${section}`;
  if (next.length > DESCRIPTION_LIMIT)
    return { kind: 'skip', reason: `its description would be ${next.length} characters, over GitHub's ${DESCRIPTION_LIMIT}` };
  // A code block or an HTML comment the description leaves open would hide the section.
  if (!readsBack(next, notes))
    return { kind: 'skip', reason: 'its description leaves a code block or a comment open, which would hide its notes' };
  return { kind: 'rewrite', body: next, changes: notes.length, missing: [] };
}

/** Whether a description's release-note blocks are exactly these notes. */
function readsBack(text: string, notes: readonly UserNote[]): boolean {
  const back = parseReleaseNotes(text);
  const same = (a: UserNote, b: UserNote) =>
    a.type === b.type && a.summary === b.summary && a.impact === b.impact && a.summaryZh === b.summaryZh && a.impactZh === b.impactZh;
  return !back.errors.length && back.notes.length === notes.length && back.notes.every((n, i) => same(n, notes[i]!));
}

/** The notes kept for the backfill. */
export function readBackfillNotes(file: string = BACKFILL_FILE): BackfillNotes {
  return JSON.parse(readFileSync(file, 'utf8')) as BackfillNotes;
}

interface Release {
  id: number;
  tag_name: string;
  body: string | null;
  draft: boolean;
}

/** `gh api`, with a JSON body on stdin when given. */
function gh(args: string[], input?: unknown): unknown {
  try {
    const out = execFileSync('gh', ['api', ...args, ...(input === undefined ? [] : ['--input', '-'])], {
      encoding: 'utf8',
      input: input === undefined ? undefined : JSON.stringify(input),
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    return out.trim() ? JSON.parse(out) : undefined;
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`gh api ${args.join(' ')}: ${err.stderr?.trim() || err.message}`);
  }
}

/** Every published release, a page at a time (newest first, as GitHub lists them). */
function releasesOf(repo: string): Release[] {
  const all: Release[] = [];
  for (let page = 1; ; page++) {
    const batch = gh([`repos/${repo}/releases?per_page=100&page=${page}`]) as Release[];
    all.push(...batch);
    if (batch.length < 100) return all.filter((r) => !r.draft);
  }
}

/** The latest release's id, as GitHub has it (none before the first release). */
function latestOf(repo: string): number | undefined {
  try {
    return (gh([`repos/${repo}/releases/latest`]) as Release).id;
  } catch (e) {
    if (/\(HTTP 404\)/.test((e as Error).message)) return undefined;
    throw e;
  }
}

interface Pull {
  number: number;
  body: string | null;
  merged_at: string | null;
}

/** Each merged pull request of the repository's among the changes gets its notes in its description. */
function backfillPulls(
  repo: string,
  notes: BackfillNotes,
  apply: boolean,
  out: string | undefined,
  warn: (m: string) => void,
  fail: (m: string) => void,
): number {
  const site = `https://github.com/${repo}/pull/`.toLowerCase();
  const pulls = new Map<number, readonly UserNote[]>();
  for (const [url, kept] of Object.entries(notes)) {
    const n = url.toLowerCase().startsWith(site) ? url.slice(site.length) : '';
    if (/^\d+$/.test(n)) pulls.set(Number(n), kept);
  }
  const numbers = [...pulls.keys()].sort((a, b) => a - b);
  if (!numbers.length) {
    fail(`No pull request of ${repo} has notes in the backfill.`);
    return 1;
  }
  let preview: string | undefined;
  let written = 0;
  let done = 0;
  let failed = 0;
  for (const n of numbers) {
    try {
      const pull = gh([`repos/${repo}/pulls/${n}`]) as Pull;
      if (!pull.merged_at) {
        warn(`#${n} is left as it is: it was not merged.`);
        continue;
      }
      const result = describePull(pull.body, pulls.get(n)!);
      if (result.kind === 'done') {
        done++;
        console.log(`#${n}: has a release note already`);
        continue;
      }
      if (result.kind === 'skip') {
        warn(`#${n} is left as it is: ${result.reason}.`);
        continue;
      }
      preview ??= `### #${n}\n\n${result.body}`;
      if (out) writeFileSync(join(out, `pull-${n}.md`), result.body);
      if (apply) {
        gh(['-X', 'PATCH', `repos/${repo}/pulls/${n}`], { body: result.body });
        const back = gh([`repos/${repo}/pulls/${n}`]) as Pull;
        if ((back.body ?? '').replace(/\r\n/g, '\n') !== result.body.replace(/\r\n/g, '\n'))
          throw new Error('its description read back differs from what was written');
      }
      written++;
      console.log(`#${n}: ${result.changes} note${result.changes === 1 ? '' : 's'}${apply ? ' written' : ' to write'}`);
    } catch (e) {
      failed++;
      fail(`#${n}: ${(e as Error).message}`);
    }
  }
  const verb = apply ? 'written' : 'to write (run with --apply to write them)';
  const summary = `${written} pull request${written === 1 ? "'s" : "s'"} release notes ${verb}; ${done} had one already${failed ? `; ${failed} failed` : ''}.`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${summary}\n\n${preview ? `The first, as its description ${apply ? 'reads' : 'would read'} now:\n\n${preview}\n` : ''}`,
    );
  return failed ? 1 : 0;
}

/** A release's tag is a release's version, not a release candidate's. */
export function isRelease(tag: string): boolean {
  const v = parseVersion(tag);
  return v.ok && !v.value.rc;
}

function main(argv: string[]): number {
  const apply = argv.includes('--apply');
  const pulls = argv.includes('--pulls');
  const o = argv.indexOf('--out');
  const out = o >= 0 ? argv[o + 1] : undefined;
  const known = argv.every((a, i) => a === '--apply' || a === '--pulls' || a === '--out' || (i > 0 && argv[i - 1] === '--out'));
  if (!known || (o >= 0 && !out) || (apply && out)) {
    console.error('Usage: node scripts/release-notes-backfill.ts [--pulls] [--out <dir> | --apply]');
    return 2;
  }
  const repo =
    process.env.GITHUB_REPOSITORY?.trim() || repoOfRemote(execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }));
  if (!repo) {
    console.error('No repository on GitHub: set GITHUB_REPOSITORY to owner/name.');
    return 2;
  }
  const notes = readBackfillNotes();
  if (out) mkdirSync(out, { recursive: true });
  const actions = !!process.env.GITHUB_ACTIONS;
  const warn = (m: string) => console.error(actions ? `::warning title=Backfill release notes::${actionsData(m)}` : `! ${m}`);
  const fail = (m: string) => console.error(actions ? `::error title=Backfill release notes::${actionsData(m)}` : `✗ ${m}`);
  if (pulls) return backfillPulls(repo, notes, apply, out, warn, fail);
  // The latest release (the one the app's updates and the download page start from) stays the latest:
  // each write says whether its release is, rather than leave it to GitHub's default.
  let latest: number | undefined;
  if (apply) {
    try {
      latest = latestOf(repo);
    } catch (e) {
      fail(`Could not ask GitHub which release is the latest, so nothing was written: ${(e as Error).message}`);
      return 1;
    }
  }
  let rewritten = 0;
  let done = 0;
  let failed = 0;
  let preview: string | undefined;
  for (const r of releasesOf(repo).filter((r) => isRelease(r.tag_name))) {
    const result = rewriteBody(r.body ?? '', notes);
    if (result.kind === 'done') {
      done++;
      console.log(`${r.tag_name}: has notes for users already`);
      continue;
    }
    if (result.kind === 'skip') {
      warn(`${r.tag_name} is left as it is: ${result.reason}.`);
      continue;
    }
    for (const url of result.missing)
      warn(`${r.tag_name}: ${url} has no notes for users in the backfill; it is listed under Other by its subject.`);
    preview ??= `### ${r.tag_name}\n\n${result.body}`;
    if (out) writeFileSync(join(out, `${r.tag_name}.md`), result.body);
    if (!apply) {
      rewritten++;
      console.log(`${r.tag_name}: ${result.changes} change${result.changes === 1 ? '' : 's'}, ${result.body.length} characters`);
      continue;
    }
    try {
      gh(['-X', 'PATCH', `repos/${repo}/releases/${r.id}`], { body: result.body, make_latest: r.id === latest ? 'true' : 'false' });
      const back = gh([`repos/${repo}/releases/${r.id}`]) as Release;
      if ((back.body ?? '').replace(/\r\n/g, '\n') !== result.body) throw new Error('its notes read back differ from what was written');
      rewritten++;
      console.log(`${r.tag_name}: written (${result.changes} change${result.changes === 1 ? '' : 's'})`);
    } catch (e) {
      failed++;
      fail(`${r.tag_name}: ${(e as Error).message}`);
    }
  }
  if (apply && rewritten) {
    try {
      const now = latestOf(repo);
      if (now !== latest) {
        failed++;
        fail(
          `The latest release was ${latest ?? 'none'} and is now ${now ?? 'none'}: set it back on GitHub (Edit, Set as the latest release).`,
        );
      }
    } catch (e) {
      failed++;
      fail(`Could not check that the latest release is still the latest: ${(e as Error).message}`);
    }
  }
  const verb = apply ? 'written' : 'to write (run with --apply to write them)';
  const summary = `${rewritten} release${rewritten === 1 ? "'s" : "s'"} notes ${verb}; ${done} had notes for users already${failed ? `; ${failed} failed` : ''}.`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      `${summary}\n\n${preview ? `The newest, as it ${apply ? 'reads' : 'would read'} now:\n\n${preview}\n` : ''}`,
    );
  }
  return failed ? 1 : 0;
}

// process.exitCode rather than process.exit(), which could cut off output still on its way to a pipe.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

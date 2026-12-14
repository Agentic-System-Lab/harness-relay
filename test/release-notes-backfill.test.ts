import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BODY_LIMIT,
  DESCRIPTION_LIMIT,
  describePull,
  isRelease,
  readBackfillNotes,
  releaseNoteBlock,
  rewriteBody,
  type BackfillNotes,
} from '../scripts/release-notes-backfill';
import { COMMITS_FOLD } from '../scripts/release';
import { stuck } from './timeouts';
import { NOTE_FIELD_LIMIT, NOTE_TYPES, NOTES_PER_CHANGE, parseReleaseNotes, type UserNote } from '../scripts/release-notes';

const dir = mkdtempSync(join(tmpdir(), 'relay-release-notes-backfill-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const site = 'https://github.com/o/r';
const note = (type: UserNote['type'], n: number): UserNote => ({
  type,
  summary: `Summary ${n}.`,
  impact: `Impact ${n}.`,
  summaryZh: `摘要 ${n}。`,
  impactZh: `影響 ${n}。`,
});
const notes: BackfillNotes = {
  [`${site}/pull/2`]: [note('feature', 2)],
  [`${site}/commit/abcdef1234567890abcdef1234567890abcdef12`]: [note('fix', 3), note('docs', 4)],
};
const head = 'A release.\n\n**Download:** the installers.\n';
const list = [
  "## What's Changed",
  `* Add a thing by @a in ${site}/pull/2`,
  `* Fix a thing by @b in ${site}/commit/abcdef1234567890abcdef1234567890abcdef12`,
];
const tail = `## New Contributors\n* @b made their first contribution in ${site}/pull/2\n\n**Full Changelog**: ${site}/compare/2026-11-01...2026-11-02`;
/** A release's notes as GitHub and the Release workflow wrote them before they had notes for users. */
const original = `${head}\n${list.join('\n')}\n\n${tail}`;

describe('rewriteBody', () => {
  it('puts the notes for users first and folds the list, keeping every line as it was', () => {
    const r = rewriteBody(original, notes);
    if (r.kind !== 'rewrite') throw new Error(r.kind);
    expect(r.changes).toBe(2);
    expect(r.missing).toEqual([]);
    expect(r.body).toBe(
      [
        head,
        "## What's new",
        '',
        '### New features',
        `- **Summary 2.** *What it means for you:* Impact 2. ([#2](${site}/pull/2))`,
        '',
        '### Bug fixes',
        `- **Summary 3.** *What it means for you:* Impact 3. ([abcdef1](${site}/commit/abcdef1234567890abcdef1234567890abcdef12))`,
        '',
        '### Documentation',
        `- **Summary 4.** *What it means for you:* Impact 4. ([abcdef1](${site}/commit/abcdef1234567890abcdef1234567890abcdef12))`,
        '',
        '## 本版更新',
        '',
        '### 新功能',
        `- **摘要 2。** *對你的影響*：影響 2。（[#2](${site}/pull/2)）`,
        '',
        '### 修復問題',
        `- **摘要 3。** *對你的影響*：影響 3。（[abcdef1](${site}/commit/abcdef1234567890abcdef1234567890abcdef12)）`,
        '',
        '### 文件更新',
        `- **摘要 4。** *對你的影響*：影響 4。（[abcdef1](${site}/commit/abcdef1234567890abcdef1234567890abcdef12)）`,
        '',
        ...COMMITS_FOLD.open,
        ...list,
        ...COMMITS_FOLD.close,
        tail,
      ].join('\n'),
    );
    // Every line it had, in the same order.
    const lines = r.body.split('\n');
    let at = 0;
    for (const line of original.split('\n')) {
      at = lines.indexOf(line, at);
      expect(at, line).toBeGreaterThanOrEqual(0);
    }
  });

  it('leaves notes that have notes for users as they are, so a second run changes nothing', () => {
    const r = rewriteBody(original, notes);
    if (r.kind !== 'rewrite') throw new Error(r.kind);
    expect(rewriteBody(r.body, notes)).toEqual({ kind: 'done' });
    expect(rewriteBody(r.body.replace(/\n/g, '\r\n'), notes)).toEqual({ kind: 'done' });
  });

  it('reads CRLF notes, and notes with nothing before the list', () => {
    const r = rewriteBody(original.replace(/\n/g, '\r\n'), notes);
    expect(r.kind === 'rewrite' && r.body).toBe((rewriteBody(original, notes) as { body: string }).body);
    const bare = rewriteBody(`${list.join('\n')}\n\n${tail}`, notes);
    expect(bare.kind === 'rewrite' && bare.body.startsWith("## What's new\n")).toBe(true);
  });

  it('lists a change without notes under Other by its subject, and says which', () => {
    const r = rewriteBody(`${original}`.replace(`${site}/pull/2\n`, `${site}/pull/9\n`), notes);
    if (r.kind !== 'rewrite') throw new Error(r.kind);
    expect(r.missing).toEqual([`${site}/pull/9`]);
    expect(r.body).toContain(`### Other\n- Add a thing ([#9](${site}/pull/9))`);
    expect(r.body).toContain(`### 其他\n- Add a thing（[#9](${site}/pull/9)）`);
  });

  it('leaves notes it cannot read as they are, and says why', () => {
    const skip = (body: string, n: BackfillNotes = notes) => {
      const r = rewriteBody(body, n);
      return r.kind === 'skip' ? r.reason : r.kind;
    };
    expect(skip(`${head}\n${tail}`)).toBe('its notes have no "## What\'s Changed" list');
    expect(skip(`${original}\n\n${list.join('\n')}`)).toBe('its notes have two "## What\'s Changed" lists');
    expect(skip(`${head}\n## What's Changed\n\n${tail}`)).toBe('its list has no changes');
    expect(skip(original.replace('* Add a thing by @a in', '* Add a thing by @a at'))).toMatch(
      /^a line of its list is not a change: \* Add a thing/,
    );
    expect(skip(original, {})).toBe('none of its changes has notes for users in the backfill');
    const long = { [`${site}/pull/2`]: [{ ...note('feature', 2), summary: 'x'.repeat(BODY_LIMIT) }] };
    expect(skip(original, long)).toMatch(/^its new notes would be \d+ characters, over GitHub's 125000$/);
  });
});

describe('describePull', () => {
  const two = [note('feature', 1), note('fix', 2)];
  it('adds a "Release note" section at the end, which the Release workflow reads back as the notes', () => {
    const done = describePull('Adds a thing.\n\n## Tests\n\n- [x] npm test\n\n', two);
    if (done.kind !== 'rewrite') throw new Error(done.kind);
    expect(done.body).toBe(
      `Adds a thing.\n\n## Tests\n\n- [x] npm test\n\n## Release note · 版本說明\n\n${releaseNoteBlock(two[0]!)}\n\n${releaseNoteBlock(two[1]!)}\n`,
    );
    expect(done.changes).toBe(2);
    expect(parseReleaseNotes(done.body)).toEqual({ notes: two, errors: [] });
    // An empty description; CRLF lines, kept as they were.
    const empty = describePull(null, two);
    expect(empty.kind === 'rewrite' && empty.body.startsWith('## Release note · 版本說明\n\n```release-note\n')).toBe(true);
    const crlf = describePull('Line one.\r\nLine two.\r\n', two);
    if (crlf.kind !== 'rewrite') throw new Error(crlf.kind);
    expect(crlf.body.startsWith('Line one.\r\nLine two.\n\n## Release note · 版本說明\n\n')).toBe(true);
    expect(parseReleaseNotes(crlf.body).notes).toEqual(two);
  });
  it('leaves a description that has a release note as it is, so a second run changes nothing', () => {
    const done = describePull('Adds a thing.', two);
    if (done.kind !== 'rewrite') throw new Error(done.kind);
    expect(describePull(done.body, two)).toEqual({ kind: 'done' });
  });
  it('leaves one the notes would not read back from, or that would grow too long, and says why', () => {
    expect(describePull('Text.', [])).toEqual({ kind: 'skip', reason: 'it has no notes for users in the backfill' });
    // A release note with a problem (the template's empty block) is for a person to fix.
    const blank = describePull('```release-note\ntype:\nsummary:\nimpact:\nsummary-zh-TW:\nimpact-zh-TW:\n```', two);
    expect(blank.kind === 'skip' && blank.reason).toMatch(/^its release note has a problem to fix by hand: Release note 1: /);
    for (const open of ['```sh\nnpm test', '<!-- a comment left open'])
      expect(describePull(open, two)).toEqual({
        kind: 'skip',
        reason: 'its description leaves a code block or a comment open, which would hide its notes',
      });
    for (const bad of [
      { ...two[0]!, summary: 'Two\nlines.' },
      { ...two[0]!, type: 'Feature' as UserNote['type'] },
      { ...two[0]!, impact: 'Ends in a space. ' },
    ])
      expect(describePull('Text.', [bad])).toEqual({ kind: 'skip', reason: 'its notes do not make complete release-note blocks' });
    const long = describePull('x'.repeat(DESCRIPTION_LIMIT), two);
    expect(long.kind === 'skip' && long.reason).toMatch(/^its description would be \d+ characters, over GitHub's 65536$/);
  });
});

describe('isRelease', () => {
  it('takes a release, never a release candidate or another tag', () => {
    expect(isRelease('2026-12-13')).toBe(true);
    expect(isRelease('2026-12-13.1')).toBe(true);
    expect(isRelease('2026-12-13-rc')).toBe(false);
    expect(isRelease('2026-12-13.1-rc.2')).toBe(false);
    expect(isRelease('v1.0.0')).toBe(false);
  });
});

describe('the notes kept for the backfill', () => {
  it("each make a pull request's release-note blocks that read back as they are", () => {
    for (const [url, kept] of Object.entries(readBackfillNotes()))
      if (url.includes('/pull/')) expect(describePull('', kept).kind, url).toBe('rewrite');
  });
  const kept = readBackfillNotes();
  it('are complete notes for users, by the address of a change of this repository', () => {
    const entries = Object.entries(kept);
    expect(entries.length).toBeGreaterThan(400);
    for (const [url, list] of entries) {
      expect(url).toMatch(/^https:\/\/github\.com\/Agentic-System-Lab\/harness-relay\/(pull\/\d+|commit\/[0-9a-f]{40})$/);
      expect(list.length, url).toBeGreaterThan(0);
      expect(list.length, url).toBeLessThanOrEqual(NOTES_PER_CHANGE);
      for (const n of list) {
        expect(Object.keys(n).sort(), url).toEqual(['impact', 'impactZh', 'summary', 'summaryZh', 'type']);
        expect(NOTE_TYPES, url).toContain(n.type);
        for (const field of [n.summary, n.impact, n.summaryZh, n.impactZh]) {
          expect(field.trim(), url).not.toBe('');
          expect(field.length, url).toBeLessThanOrEqual(NOTE_FIELD_LIMIT);
        }
      }
    }
  });
});

describe('node scripts/release-notes-backfill.ts', () => {
  const script = resolve('scripts/release-notes-backfill.ts');
  const run = (args: string[], env: Record<string, string> = {}) => {
    const r = spawnSync(process.execPath, [script, ...args], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '', GITHUB_REPOSITORY: 'o/r', ...env },
    });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };

  it('refuses arguments it does not know', () => {
    for (const args of [['--bogus'], ['--out'], ['--apply', '--out', dir], ['apply'], ['--pulls', '--apply', '--out', dir]]) {
      const r = run(args, { PATH: '' });
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toContain('Usage: node scripts/release-notes-backfill.ts [--pulls] [--out <dir> | --apply]');
    }
  });

  // gh as the script calls it: the releases (GH_DIR/releases.json), the latest (GH_DIR/latest.json, or
  // Not Found), a release's notes written (kept in GH_DIR/patch-<id>.json, or refused with GH_FAIL;
  // with GH_LATEST_FOLLOWS, the release written becomes the latest) and read back. A shell script
  // started by its #! line, which Windows does not do.
  it.skipIf(process.platform === 'win32')(
    "shows what would change, and with --apply writes only the releases' notes that need it, then checks them",
    () => {
      const gh = join(dir, 'gh');
      const bin = join(dir, 'bin');
      mkdirSync(gh, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/sh
printf '%s\\n' "$*" >> "$GH_DIR/calls"
if [ "$2" = "-X" ]; then
  id=\${4##*/}
  cat > "$GH_DIR/patch-$id.json"
  if [ -n "$GH_FAIL" ]; then printf 'gh: Forbidden (HTTP 403)\\n::warning::not a command\\n' >&2; exit 1; fi
  if [ -n "$GH_LATEST_FOLLOWS" ]; then echo "{\\"id\\":$id}" > "$GH_DIR/latest.json"; fi
  echo '{}'
  exit 0
fi
case "$2" in
  *releases\\?*) cat "$GH_DIR/releases.json" ;;
  */releases/latest)
    if [ -f "$GH_DIR/latest.json" ]; then cat "$GH_DIR/latest.json"; else echo 'gh: Not Found (HTTP 404)' >&2; exit 1; fi ;;
  *) cat "$GH_DIR/patch-\${2##*/}.json" ;;
esac
`,
      );
      chmodSync(join(bin, 'gh'), 0o755);
      // Changes the kept notes have.
      const pr = 'https://github.com/Agentic-System-Lab/harness-relay/pull/302';
      const commit = Object.keys(readBackfillNotes()).find((u) => u.includes('/commit/'))!;
      const body = `${head}\n## What's Changed\n* One by @a in ${pr}\n* Two by @b in ${commit}\n\n**Full Changelog**: x`;
      const done = rewriteBody(body, readBackfillNotes());
      if (done.kind !== 'rewrite') throw new Error(done.kind);
      writeFileSync(
        join(gh, 'releases.json'),
        JSON.stringify([
          { id: 5, tag_name: '2026-12-14', body: done.body, draft: false },
          { id: 4, tag_name: '2026-12-13.1', body, draft: false },
          { id: 3, tag_name: '2026-12-13.1-rc', body, draft: false },
          { id: 2, tag_name: '2026-12-13', body: 'Hand-written notes.', draft: false },
          { id: 1, tag_name: '2026-12-12', body, draft: true },
        ]),
      );
      const latest = (id?: number) =>
        id === undefined
          ? rmSync(join(gh, 'latest.json'), { force: true })
          : writeFileSync(join(gh, 'latest.json'), JSON.stringify({ id }));
      latest(5);
      const env = (extra: Record<string, string> = {}) => {
        writeFileSync(join(gh, 'calls'), '');
        return { PATH: `${bin}${delimiter}${process.env.PATH}`, GH_DIR: gh, GH_FAIL: '', GH_LATEST_FOLLOWS: '', ...extra };
      };
      const written = () => JSON.parse(readFileSync(join(gh, 'patch-4.json'), 'utf8')) as unknown;
      const calls = () => readFileSync(join(gh, 'calls'), 'utf8').trim().split('\n');

      // Without --apply: nothing written, the new notes in --out, and the newest in the run's summary.
      const out = join(dir, 'out');
      const summary = join(dir, 'summary.md');
      const dry = run(['--out', out], env({ GITHUB_STEP_SUMMARY: summary }));
      expect(dry.code).toBe(0);
      expect(dry.out).toContain('2026-12-14: has notes for users already');
      expect(dry.out).toMatch(/^2026-12-13\.1: 2 changes, \d+ characters$/m);
      expect(dry.out).toContain("1 release's notes to write (run with --apply to write them); 1 had notes for users already.");
      expect(dry.err).toContain('! 2026-12-13 is left as it is: its notes have no "## What\'s Changed" list.');
      expect(dry.out + dry.err).not.toContain('-rc');
      expect(dry.out + dry.err).not.toContain('2026-12-12');
      expect(calls()).toEqual(['api repos/o/r/releases?per_page=100&page=1']);
      expect(readdirSync(out)).toEqual(['2026-12-13.1.md']);
      expect(readFileSync(join(out, '2026-12-13.1.md'), 'utf8')).toBe(done.body);
      expect(readFileSync(summary, 'utf8')).toContain(`The newest, as it would read now:\n\n### 2026-12-13.1\n\n${done.body}`);

      // With --apply: only that release's notes written, and read back; whether it is the latest said
      // with each write, and the latest the same after.
      const applied = run(['--apply'], env());
      expect(applied.code).toBe(0);
      expect(applied.out).toContain('2026-12-13.1: written (2 changes)');
      expect(applied.out).toContain("1 release's notes written; 1 had notes for users already.");
      expect(calls()).toEqual([
        'api repos/o/r/releases/latest',
        'api repos/o/r/releases?per_page=100&page=1',
        'api -X PATCH repos/o/r/releases/4 --input -',
        'api repos/o/r/releases/4',
        'api repos/o/r/releases/latest',
      ]);
      expect(written()).toEqual({ body: done.body, make_latest: 'false' });
      expect(existsSync(join(gh, 'patch-3.json'))).toBe(false);
      // The latest stays the latest; and without one, none becomes it.
      latest(4);
      expect(run(['--apply'], env()).code).toBe(0);
      expect(written()).toEqual({ body: done.body, make_latest: 'true' });
      latest(undefined);
      expect(run(['--apply'], env()).code).toBe(0);
      expect(written()).toEqual({ body: done.body, make_latest: 'false' });
      // Should GitHub make a release written the latest all the same, the run fails and says so.
      latest(5);
      const moved = run(['--apply'], env({ GH_LATEST_FOLLOWS: '1' }));
      expect(moved.code).toBe(1);
      expect(moved.err).toContain('✗ The latest release was 5 and is now 4: set it back on GitHub (Edit, Set as the latest release).');
      latest(5);

      // A write GitHub refuses fails the run, in GitHub Actions' words there, its message one command.
      const refused = run(['--apply'], env({ GH_FAIL: '1', GITHUB_ACTIONS: 'true' }));
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(
        '::error title=Backfill release notes::2026-12-13.1: gh api -X PATCH repos/o/r/releases/4: gh: Forbidden (HTTP 403)%0A::warning::not a command',
      );
      expect(refused.err).not.toMatch(/^::warning::not a command/m);
      expect(refused.out).toContain("0 releases' notes written; 1 had notes for users already; 1 failed.");
    },
  );

  // gh as the script calls it with --pulls: a pull request (GH_DIR/pull-<n>.json, or else
  // pull-default.json, merged with a release note already), its description written (by
  // GH_DIR/patch.mjs into pull-<n>.json, still merged; GitHub may hand it back with CRLF lines,
  // GH_CRLF, or changed, GH_ALTER, or refuse it, GH_FAIL) and read back. A shell script started by
  // its #! line, which Windows does not do.
  it.skipIf(process.platform === 'win32')(
    "with --pulls, shows and writes the notes of the merged pull requests' descriptions that need them",
    () => {
      const gh = join(dir, 'gh-pulls');
      const bin = join(dir, 'bin-pulls');
      mkdirSync(gh, { recursive: true });
      mkdirSync(bin, { recursive: true });
      writeFileSync(
        join(bin, 'gh'),
        [
          '#!/bin/sh',
          `printf '%s\\n' "$*" >> "$GH_DIR/calls"`,
          'if [ "$2" = "-X" ]; then',
          `  if [ -n "$GH_FAIL" ]; then echo 'gh: Forbidden (HTTP 403)' >&2; exit 1; fi`,
          `  "${process.execPath}" "$GH_DIR/patch.mjs" "$GH_DIR/pull-\${4##*/}.json"`,
          `  echo '{}'`,
          '  exit 0',
          'fi',
          'n=${2##*/}',
          'if [ -f "$GH_DIR/pull-$n.json" ]; then cat "$GH_DIR/pull-$n.json"; else cat "$GH_DIR/pull-default.json"; fi',
          '',
        ].join('\n'),
      );
      chmodSync(join(bin, 'gh'), 0o755);
      writeFileSync(
        join(gh, 'patch.mjs'),
        `import { readFileSync, writeFileSync } from 'node:fs';
let body = JSON.parse(readFileSync(0, 'utf8')).body;
if (process.env.GH_CRLF) body = body.replace(/\\r?\\n/g, '\\r\\n');
body += process.env.GH_ALTER ?? '';
writeFileSync(process.argv[2], JSON.stringify({ number: 1, merged_at: '2026-12-13T00:00:00Z', body }));
`,
      );
      const kept = readBackfillNotes();
      const site = 'https://github.com/Agentic-System-Lab/harness-relay/pull/';
      const numbers = Object.keys(kept)
        .filter((u) => u.startsWith(site))
        .map((u) => Number(u.slice(site.length)))
        .sort((a, b) => a - b);
      const [first, second] = numbers as [number, number];
      writeFileSync(
        join(gh, 'pull-default.json'),
        JSON.stringify({ number: 0, merged_at: '2026-12-01T00:00:00Z', body: releaseNoteBlock(note('fix', 1)) }),
      );
      const original = 'What it does.\r\nAnd why.\r\n';
      const start = () =>
        writeFileSync(join(gh, `pull-${first}.json`), JSON.stringify({ number: first, merged_at: '2026-12-01T00:00:00Z', body: original }));
      start();
      writeFileSync(join(gh, `pull-${second}.json`), JSON.stringify({ number: second, merged_at: null, body: 'Closed.' }));
      // The repository's name as GitHub matches it, whatever its case.
      const repo = 'agentic-system-lab/Harness-Relay';
      const env = (extra: Record<string, string> = {}) => {
        writeFileSync(join(gh, 'calls'), '');
        return {
          PATH: `${bin}${delimiter}${process.env.PATH}`,
          GH_DIR: gh,
          GITHUB_REPOSITORY: repo,
          GH_CRLF: '',
          GH_ALTER: '',
          GH_FAIL: '',
          ...extra,
        };
      };
      const calls = () => readFileSync(join(gh, 'calls'), 'utf8').trim().split('\n');
      const want = describePull(original, kept[`${site}${first}`]!);
      if (want.kind !== 'rewrite') throw new Error(want.kind);

      // Without --apply: every pull request read, none written; the new descriptions in --out, the
      // first in the summary.
      const out = join(dir, 'out-pulls');
      const summary = join(dir, 'summary-pulls.md');
      const dry = run(['--pulls', '--out', out], env({ GITHUB_STEP_SUMMARY: summary }));
      expect(dry.code).toBe(0);
      expect(dry.out).toContain(`#${first}: ${want.changes} note`);
      expect(dry.err).toContain(`! #${second} is left as it is: it was not merged.`);
      expect(dry.out).toContain(
        `1 pull request's release notes to write (run with --apply to write them); ${numbers.length - 2} had one already.`,
      );
      expect(calls()).toEqual(numbers.map((n) => `api repos/${repo}/pulls/${n}`));
      expect(readdirSync(out)).toEqual([`pull-${first}.md`]);
      expect(readFileSync(join(out, `pull-${first}.md`), 'utf8')).toBe(want.body);
      expect(readFileSync(summary, 'utf8')).toContain(`The first, as its description would read now:\n\n### #${first}\n\n${want.body}`);

      // A write refused, or read back changed, fails the run.
      const refused = run(['--pulls', '--apply'], env({ GH_FAIL: '1' }));
      expect(refused.code).toBe(1);
      expect(refused.err).toContain(`✗ #${first}: gh api -X PATCH repos/${repo}/pulls/${first}: gh: Forbidden (HTTP 403)`);
      const changed = run(['--pulls', '--apply'], env({ GH_ALTER: 'x' }));
      expect(changed.code).toBe(1);
      expect(changed.err).toContain(`✗ #${first}: its description read back differs from what was written`);
      expect(changed.out).toContain(`0 pull requests' release notes written; ${numbers.length - 2} had one already; 1 failed.`);
      start();

      // With --apply: only that one written, and read back (in CRLF lines); a second run changes nothing.
      const applied = run(['--pulls', '--apply'], env({ GH_CRLF: '1' }));
      expect(applied.code).toBe(0);
      expect(applied.out).toContain(`#${first}: ${want.changes} note${want.changes === 1 ? '' : 's'} written`);
      expect(applied.out).toContain(`1 pull request's release notes written; ${numbers.length - 2} had one already.`);
      expect(calls().filter((c) => c.includes('-X'))).toEqual([`api -X PATCH repos/${repo}/pulls/${first} --input -`]);
      expect(JSON.parse(readFileSync(join(gh, `pull-${first}.json`), 'utf8')).body).toBe(want.body.replace(/\r?\n/g, '\r\n'));
      const again = run(['--pulls', '--apply'], env());
      expect(again.code).toBe(0);
      expect(again.out).toContain(`0 pull requests' release notes written; ${numbers.length - 1} had one already.`);

      // A repository none of whose pull requests has notes fails the run.
      const none = run(['--pulls'], env({ GITHUB_REPOSITORY: 'o/r' }));
      expect(none.code).toBe(1);
      expect(none.err).toContain('✗ No pull request of o/r has notes in the backfill.');
    },
    // Each run reads every pull request the backfill has notes for: some 1,100 starts of the stand-in.
    stuck(30_000),
  );
});

describe('the Backfill release notes workflow', () => {
  const workflow = readFileSync('.github/workflows/release-notes-backfill.yml', 'utf8');
  const code = workflow
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');
  it('runs only by hand, and only shows what would change unless told to write', () => {
    expect(code).toMatch(/^on:\n {2}workflow_dispatch:\n/m);
    expect(code).not.toMatch(/^ {2}(push|pull_request|pull_request_target|schedule|release|workflow_run):/m);
    expect(code).toMatch(/ {6}apply:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/);
    expect(code).toMatch(/ {6}pulls:\n(?: {8}.*\n)*? {8}type: boolean\n {8}default: false\n/);
    expect(code).toContain(
      'args=()\n          if [ "$PULLS" = true ]; then args+=(--pulls); fi\n          if [ "$APPLY" = true ]; then args+=(--apply); fi\n          node scripts/release-notes-backfill.ts "${args[@]}"\n',
    );
  });
  it("may write releases and pull requests' descriptions only, with the run token, and no value in a script", () => {
    expect(code).toMatch(/^permissions:\n {2}contents: write\n {2}pull-requests: write\n\n/m);
    expect(code).not.toMatch(/secrets\./);
    expect(code).not.toMatch(/npm (ci|install)/);
    expect([...code.matchAll(/\$\{\{([^}]*)\}\}/g)].map((m) => m[1]!.trim())).toEqual(['github.token', 'inputs.apply', 'inputs.pulls']);
    expect(code).toContain('persist-credentials: false');
  });
});

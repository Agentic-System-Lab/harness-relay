/**
 * The rules for a release's version (`npm run release:next`, `npm run release:check`, and the Release
 * workflow, .github/workflows/release.yml), and the list of changes in its notes (`npm run
 * release:notes`, and the same workflow).
 *
 * A version is the date the release is made, in RELEASE_TIME_ZONE:
 *
 *   YYYY-MM-DD        a release                    YYYY-MM-DD.N        its Nth patch, made the same day
 *   YYYY-MM-DD-rc     a release candidate of it    YYYY-MM-DD.N-rc     a release candidate of its Nth patch
 *   YYYY-MM-DD-rc.M   the candidate's Mth patch    YYYY-MM-DD.N-rc.M   that candidate's Mth patch
 *
 * Patches count up from .1 without gaps: a release's patches, and each release candidate's own. The
 * git tag is the version itself. A version must be today's date: a fix on a later day is that day's
 * release. A release candidate comes before the release it is a candidate of, and is for the day's
 * next release only, the release itself or its next patch. A release needs one: it is made only once
 * its newest release candidate is out (published on GitHub), as the end-to-end tests run for a
 * release candidate only (the Release workflow runs them before it publishes one), and a newer one
 * whose run failed must not be passed over for an older one that passed.
 *
 * Usage:
 *   tsx scripts/release.ts next                       today's next release and release candidate
 *   tsx scripts/release.ts check <version> [--remote] [--today YYYY-MM-DD] [--own-tag]
 *   tsx scripts/release.ts notes <version> [--target <commit>] [--remote]
 *
 * `--remote` reads the tags from origin (`git ls-remote`) instead of the local repository, and
 * `--today` checks against a given day (the workflow's publish step re-checks against the day it
 * started). `--own-tag` (the workflow's) takes the version's tag, when GitHub has no release of it,
 * as the one the Release workflow made at a run's start, not as a version that is out: that run's,
 * or one's that failed after it (asked of GitHub through `gh api`, in the repository
 * GITHUB_REPOSITORY names, else origin's). With `--remote`, a release's newest candidate's tag is
 * asked about the same way: it counts only once GitHub has a release of it (a run that failed after
 * it tagged the commit published none); without it, its tag here counts. `check` also says which
 * version the release's notes start from (previousVersion()), and which release candidate a release
 * comes after. In GitHub Actions, it refuses a run on another branch than main, warns when a release
 * is made on another commit than that candidate's tag (with `--remote`: the end-to-end tests ran on
 * the candidate's), and writes the version's tag, title, semver, whether it is a pre-release and the
 * version its notes start from to $GITHUB_OUTPUT.
 *
 * `notes` prints the part of a release's notes that lists its changes (releaseChanges()): every
 * commit that came into main since the version its notes start from, up to `--target` (the commit the
 * release is made on; the version's own tag by default, for a release that is out), whether pushed to
 * main or merged from a pull request, as GitHub's comparison of the two lists them (through `gh api`,
 * in the repository GITHUB_REPOSITORY names, else origin's). For a release (never a release
 * candidate), the notes for its users come first (scripts/release-notes.ts: each change's release-note
 * blocks, from its pull request's description, else its commit message), and the commits are folded
 * away below them; each change without a note is warned about (in GitHub Actions, as a warning).
 *
 * Only erasable TypeScript here: the workflow runs it with plain `node`.
 */
import { execFile, execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { codeMentions, codeSpans, joinCode, parseReleaseNotes, userNotesMarkdown, type UserNote } from './release-notes.ts';

/** The day of a release is the day in Taiwan, where the maintainers are. */
export const RELEASE_TIME_ZONE = 'Asia/Taipei';

export interface ReleaseVersion {
  /** As written, such as 2026-11-10.1-rc.2. It is also the tag. */
  version: string;
  /** YYYY-MM-DD */
  date: string;
  /** The release, or the one a release candidate comes before: 0 for the day's release, N for its Nth patch. */
  patch: number;
  /** A release candidate. */
  rc: boolean;
  /** A release candidate's own patch: 0 for the candidate itself (and for a release), M for its Mth patch. */
  rcPatch: number;
}

export type Parsed = { ok: true; value: ReleaseVersion } | { ok: false; error: string };

export const RULES =
  'YYYY-MM-DD for a release and .1, .2, … after it for the same day’s patches (2026-11-10, 2026-11-10.1), each with -rc after it for a release candidate of it and .1, .2, … after that for the candidate’s patches (2026-11-10-rc, 2026-11-10-rc.1, 2026-11-10.1-rc)';

const VERSION = /^(\d{4})-(\d{2})-(\d{2})(?:\.(\d+))?(?:(-rc)(?:\.(\d+))?)?$/;

/** Whether YYYY-MM-DD is a day of the calendar. */
function realDate(y: number, m: number, d: number): boolean {
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

/** Reads a version, saying as precisely as it can what is wrong with one that breaks the rules. */
export function parseVersion(input: string): Parsed {
  const v = input.trim();
  const fail = (error: string): Parsed => ({ ok: false, error });
  if (!v) return fail(`No version given. Use ${RULES}.`);
  if (/[^\x21-\x7e]/.test(v)) {
    return fail(
      /\s/.test(v)
        ? `"${v}" has spaces in it. Use ${RULES}.`
        : `"${v}" has a character that is not plain ASCII (a full-width digit, or a typographic dash such as – or —?). Type it with the digits 0–9 and "-".`,
    );
  }
  if (/^v\d/i.test(v)) return fail(`Drop the "${v[0]}": the version is the date itself, such as ${v.slice(1)}.`);
  if (/-rc/i.test(v) && !v.includes('-rc')) return fail(`Write "-rc" in lower case: ${v.replace(/-rc/i, '-rc')}.`);
  const m = VERSION.exec(v);
  if (!m) {
    if (/^\d{4}-\d{1,2}-\d{1,2}(?:\.\d+)?(?:-rc(?:\.\d+)?)?$/.test(v))
      return fail(`Write the month and the day with two digits each: YYYY-MM-DD, such as 2026-01-05.`);
    if (/-rc\d/.test(v) || /-rc-\d/.test(v)) return fail(`Put a dot between "-rc" and the patch number: YYYY-MM-DD-rc.N.`);
    return fail(`"${v}" does not follow the rules: ${RULES}.`);
  }
  const [, y, mo, d, patch, rc, rcPatch] = m;
  if (!realDate(Number(y), Number(mo), Number(d))) return fail(`${y}-${mo}-${d} is not a day of the calendar.`);
  for (const [n, what] of [
    [patch, 'release'],
    [rcPatch, 'release candidate'],
  ] as const) {
    if (n === undefined) continue;
    if (/^0+$/.test(n)) return fail(`Patches start at .1: the ${what} itself has no number.`);
    if (n.startsWith('0')) return fail(`Write the patch number without leading zeros: .${Number(n)}, not .${n}.`);
  }
  const value = { version: v, date: `${y}-${mo}-${d}`, patch: Number(patch ?? 0), rc: !!rc, rcPatch: Number(rcPatch ?? 0) };
  return { ok: true, value };
}

/** The day `now` is in `timeZone`, as YYYY-MM-DD. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

/** The released versions among git tags (anything else is left out). */
export function releasedVersions(tags: readonly string[]): ReleaseVersion[] {
  return tags.map((t) => (VERSION.test(t) ? parseVersion(t) : undefined)).flatMap((p) => (p?.ok ? [p.value] : []));
}

/** The day's next release: 0 when none is out yet, else the number of its next patch. */
export function nextPatch(tags: readonly string[], date: string): number {
  const made = releasedVersions(tags).filter((v) => v.date === date && !v.rc);
  return made.length === 0 ? 0 : Math.max(...made.map((v) => v.patch)) + 1;
}

/** A day's release (patch 0) or its patch, as written. */
function releaseName(date: string, patch: number): string {
  return patch ? `${date}.${patch}` : date;
}

/**
 * The version a day's next release must have, or its next release candidate: one of that next
 * release (the day's release itself, or its next patch once it is out).
 */
export function nextVersion(tags: readonly string[], date: string, rc: boolean): string {
  const patch = nextPatch(tags, date);
  const release = releaseName(date, patch);
  if (!rc) return release;
  const made = releasedVersions(tags).filter((v) => v.date === date && v.rc && v.patch === patch);
  if (made.length === 0) return `${release}-rc`;
  return `${release}-rc.${Math.max(...made.map((v) => v.rcPatch)) + 1}`;
}

/** A release's candidates among the tags (its day's, of the same patch), newest first. */
export function candidatesOf(tags: readonly string[], v: ReleaseVersion): ReleaseVersion[] {
  return releasedVersions(tags)
    .filter((t) => t.rc && t.date === v.date && t.patch === v.patch)
    .sort((a, b) => b.rcPatch - a.rcPatch);
}

/**
 * The version a release's notes start from (the changes listed are those since it): for a release,
 * the newest release before it, so that they hold everything since that release, its release
 * candidates' changes included; for a release candidate, the newest version before it of either kind,
 * release or release candidate. None when there is no such version.
 */
export function previousVersion(tags: readonly string[], v: ReleaseVersion): string | undefined {
  const own = semverOf(v);
  const before = releasedVersions(tags).filter((t) => (v.rc || !t.rc) && compareSemver(semverOf(t), own) < 0);
  before.sort((a, b) => compareSemver(semverOf(b), semverOf(a)));
  return before[0]?.version;
}

/** The year, then the month and day as one number (1110 for November 10). */
function semverCore(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return `${y}.${m! * 100 + d!}`;
}

/**
 * The version as semver, which electron-builder and the operating systems need: the year, then the
 * month and day as one number (1110 for November 10), then the patch; a release candidate is a
 * pre-release of the release it comes before (2026-11-10.1-rc.2 is 2026.1110.1-rc.2, after
 * 2026.1110.0 and before 2026.1110.1). Each number stays below 65536, as Windows requires, and later
 * dates and patches sort later.
 */
export function semverOf(v: ReleaseVersion): string {
  const release = `${semverCore(v.date)}.${v.patch}`;
  if (!v.rc) return release;
  return `${release}-rc${v.rcPatch ? `.${v.rcPatch}` : ''}`;
}

/**
 * A build that is not a release (`npm run desktop`, `npm run desktop:dist`): shown as the day it was
 * built with `-dev`, and the commit when known (2026-11-10-dev (30f3d4f)); as semver, a pre-release
 * of that day that sorts before its release candidates (`dev` < `rc`), so that any release of that
 * day or later counts as newer.
 */
export function devVersion(date: string, commit?: string): { shown: string; semver: string } {
  return { shown: `${date}-dev${commit ? ` (${commit})` : ''}`, semver: `${semverCore(date)}.0-dev` };
}

/**
 * Semver precedence (semver.org, section 11), for the versions above: below zero when `a` comes
 * before `b`, above zero after, zero when they are the same. Build metadata (`+…`) is ignored.
 */
export function compareSemver(a: string, b: string): number {
  const split = (v: string) => {
    const [core = '', ...pre] = v.split('+')[0]!.split('-');
    return { nums: core.split('.').map(Number), pre: pre.length ? pre.join('-').split('.') : [] };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return Math.sign(d);
  }
  // A pre-release comes before the version itself.
  if (!x.pre.length || !y.pre.length) return Math.sign(y.pre.length - x.pre.length);
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) {
      const d = Number(p) - Number(q);
      if (d) return Math.sign(d);
    } else if (pn !== qn) return pn ? -1 : 1;
    else if (p !== q) return p < q ? -1 : 1;
  }
  return 0;
}

export interface ReleaseCheck {
  /** What was typed in. */
  version: string;
  /** Today, YYYY-MM-DD, in RELEASE_TIME_ZONE. */
  today: string;
  /** The repository's tags. */
  tags: readonly string[];
  /** The branch the release is made from (GITHUB_REF), when known. */
  ref?: string;
  timeZone?: string;
  /**
   * The version's tag is on GitHub without a release (`--own-tag`): the Release workflow made it at a
   * run's start (this run's, or one's that failed after it), so it is not a version that is out.
   */
  ownTag?: boolean;
  /**
   * Of a release's candidates' tags, those GitHub has no release of (`--remote`: its newest, the one
   * that counts): a run of it failed or was stopped after it tagged the commit, so it is not a release
   * candidate that is out. Without this, each candidate's tag counts as one that is out.
   */
  unreleased?: readonly string[];
}

export type CheckResult =
  | {
      ok: true;
      release: ReleaseVersion;
      tag: string;
      title: string;
      prerelease: boolean;
      semver: string;
      /** The version its notes start from (previousVersion()); none when there is no earlier one. */
      previous: string | undefined;
      /** For a release, its newest release candidate, which is out; none for a release candidate. */
      candidate: string | undefined;
    }
  | { ok: false; errors: string[] };

/** Why a release needs its newest release candidate out first, at the end of the errors that say it is not. */
const CANDIDATE_FIRST =
  'A release is made only once its newest release candidate is out: the end-to-end tests run for a release candidate only, before it is published.';

/** Everything wrong with releasing `version` now; nothing when it may be released. */
export function checkRelease(c: ReleaseCheck): CheckResult {
  const errors: string[] = [];
  const zone = c.timeZone ?? RELEASE_TIME_ZONE;
  const parsed = parseVersion(c.version);
  // The version's own tag, made by the Release workflow and not released, takes no version.
  const tags = c.ownTag && parsed.ok ? c.tags.filter((t) => t !== parsed.value.version) : c.tags;
  const nextOnes = `next release candidate is ${nextVersion(tags, c.today, true)}, and its next release ${nextVersion(tags, c.today, false)}`;
  const hint = `Today's ${nextOnes}.`;
  if (c.ref !== undefined && c.ref !== 'refs/heads/main') {
    errors.push(
      `Releases are made from main, and this run is on ${c.ref.replace(/^refs\/heads\//, '')}. Choose main under "Use workflow from".`,
    );
  }
  if (!parsed.ok) return { ok: false, errors: [...errors, parsed.error, hint] };
  const v = parsed.value;
  let candidate: string | undefined;
  if (v.date !== c.today) {
    errors.push(`${v.date} is not today: today is ${c.today} (${zone}). A version is the day it is released. ${hint}`);
  } else {
    const expected = nextVersion(tags, v.date, v.rc);
    const patch = nextPatch(tags, v.date);
    const target = releaseName(v.date, v.patch);
    if (releasedVersions(tags).some((t) => t.version === v.version)) {
      errors.push(`${v.version} has already been released. The next one is ${expected}.`);
    } else if (v.rc && v.patch < patch) {
      // It would sort before the release it is a candidate of, and so before the newest release.
      errors.push(`${v.version} is a release candidate of ${target}, which is out already: today's ${nextOnes}.`);
    } else if (v.rc && v.patch > patch) {
      errors.push(
        `${v.version} is a release candidate of ${target}, but today's next release is ${releaseName(v.date, patch)}: its next release candidate is ${expected}.`,
      );
    } else if (v.version !== expected) {
      const first = v.rc ? `${target}-rc` : v.date;
      errors.push(
        expected === first
          ? `${v.version} is a patch, but there is no ${v.rc ? `release candidate of ${target}` : 'release today'} to patch yet: release ${expected} first.`
          : `${v.version} skips a number: patches count up by one, so the next is ${expected}.`,
      );
    } else if (!v.rc) {
      // The next release, as the rules go: it still needs its newest release candidate out. Not an
      // older one: a newer one whose run failed (its end-to-end tests, say) tested what main is now.
      const newest = candidatesOf(tags, v)[0]?.version;
      const next = nextVersion(tags, v.date, true);
      if (!newest) {
        errors.push(`${v.version} has no release candidate yet: release ${next} first, then ${v.version}. ${CANDIDATE_FIRST}`);
      } else if (c.unreleased?.includes(newest)) {
        errors.push(
          `${v.version}'s newest release candidate, ${newest}, has its tag on GitHub without a release (a run that failed or was stopped, its end-to-end tests perhaps). Release ${newest} again or ${next}, then ${v.version}. ${CANDIDATE_FIRST}`,
        );
      } else candidate = newest;
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    release: v,
    tag: v.version,
    title: `Harness Relay ${v.version}`,
    prerelease: v.rc,
    semver: semverOf(v),
    previous: previousVersion(tags, v),
    candidate,
  };
}

/**
 * The warning for a release made on another commit than its release candidate's tag (`at`): the
 * end-to-end tests ran on the candidate's commit, not on what came into main since. None when they
 * are the same commit, or the candidate's commit is not known.
 */
export function candidateCommitWarning(w: {
  tag: string;
  candidate: string;
  /** The commit the candidate's tag is on, when known. */
  at: string | undefined;
  /** The commit the release is made on. */
  sha: string;
  /** The next release candidate of it. */
  next: string;
}): string | undefined {
  if (!w.at || w.at === w.sha) return undefined;
  return `${w.tag} is made on ${w.sha.slice(0, 7)}, and its release candidate ${w.candidate} on ${w.at.slice(0, 7)}: the end-to-end tests ran on the candidate's commit, not on what came into main since. To have them run on this one, release ${w.next} first.`;
}

/**
 * Whether GitHub has a release of `tag` (`releases/tags/<tag>`, which leaves out drafts): false only
 * when GitHub says there is none (Not Found); any other failure is thrown, never taken as none.
 */
export async function hasRelease(api: GitHubApi, repo: string, tag: string): Promise<boolean> {
  try {
    await api(`repos/${repo}/releases/tags/${encodeURIComponent(tag)}`);
    return true;
  } catch (e) {
    if (/\(HTTP 404\)/.test((e as Error).message)) return false;
    throw e;
  }
}

/**
 * A message as the data of a GitHub Actions command (`::error::…`): `%`, CR and LF escaped, so that
 * what was typed in cannot start a command of its own on a new line.
 */
export function actionsData(message: string): string {
  return message.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

/** Whether `--today` is a day of the calendar, YYYY-MM-DD. */
export function validDay(day: string | undefined): day is string {
  const m = day === undefined ? null : /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  return !!m && realDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

/** Tag names from `git ls-remote --tags` output (peeled `^{}` lines are the same tags). */
export function tagsFromLsRemote(output: string): string[] {
  return [...tagCommitsFromLsRemote(output).keys()];
}

/**
 * Each tag's commit from `git ls-remote --tags` output: a lightweight tag's own object, an annotated
 * one's peeled `^{}` line (its commit, not the tag object), in the order the tags are listed.
 */
export function tagCommitsFromLsRemote(output: string): Map<string, string> {
  const commits = new Map<string, string>();
  for (const line of output.split('\n')) {
    const m = /^([0-9a-f]+)\trefs\/tags\/(.+?)(\^\{\})?$/.exec(line.trim());
    if (m && (m[3] || !commits.has(m[2]!))) commits.set(m[2]!, m[1]!);
  }
  return commits;
}

/** A commit as GitHub's REST API gives it, with the fields the notes use. */
export interface ApiCommit {
  sha: string;
  parents: readonly { sha: string }[];
  /** The GitHub account of the commit's author; null when its address belongs to none. */
  author: { login: string } | null;
  commit: { message: string; author: { name: string; email?: string } | null };
}

/** One line of a release's notes: a pull request merged into main, or a commit pushed to it. */
export interface Change {
  title: string;
  /** The author's GitHub account, when GitHub knows it. */
  login?: string;
  /** The author's name in git, for an author without one. */
  name: string;
  /** The author's address in git, when it is that account's: GitHub finds a bot's commits by it alone. */
  email?: string;
  /** The pull request, or the commit. */
  url: string;
  /**
   * What it means for the people who use Harness Relay (scripts/release-notes.ts): the release-note
   * blocks of its pull request's description, else of its commit message; none when neither has one.
   */
  notes?: readonly UserNote[];
  /** What is wrong with the release-note blocks it has that gave no note. */
  noteErrors?: readonly string[];
  /** A commit a pull request's merge commit brought in: that pull request's line covers it for users. */
  broughtIn?: boolean;
}

/** A pull request: its number, its title, who opened it, and its description. */
export interface Pull {
  number: number;
  title: string;
  author?: string;
  body?: string;
}

/** The pull request a commit merged into main (GitHub's record of that pull request's merge commit), if any. */
export type PullOf = (sha: string) => Pull | undefined;

/** GitHub's own merge commit of a pull request: its body holds the pull request's title. */
const MERGED_PULL = /^Merge pull request #(\d+) from \S/;

/**
 * A change's notes for users: the release-note blocks of the first of these texts that has a complete
 * one (its pull request's description, then its commit message), and, when none has, what is wrong
 * with the blocks they have.
 */
function notesOf(...texts: (string | undefined)[]): Pick<Change, 'notes' | 'noteErrors'> {
  const errors: string[] = [];
  for (const text of texts) {
    const read = parseReleaseNotes(text);
    if (read.notes.length) return { notes: read.notes, ...(read.errors.length ? { noteErrors: read.errors } : {}) };
    errors.push(...read.errors);
  }
  return errors.length ? { noteErrors: errors } : {};
}

/**
 * The commits each pull request's merge commit brought in, among these: those its merged branch
 * reaches and main before it (its first parent) does not.
 */
function broughtInBy(commits: readonly ApiCommit[], merges: ReadonlySet<string>): Set<string> {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const reach = (from: readonly string[]) => {
    const seen = new Set<string>();
    const stack = [...from];
    while (stack.length) {
      const sha = stack.pop()!;
      const c = bySha.get(sha);
      if (!c || seen.has(sha)) continue;
      seen.add(sha);
      stack.push(...c.parents.map((p) => p.sha));
    }
    return seen;
  };
  const out = new Set<string>();
  for (const sha of merges) {
    const [main, ...merged] = bySha.get(sha)!.parents.map((p) => p.sha);
    const before = reach(main ? [main] : []);
    for (const s of reach(merged)) if (!before.has(s)) out.add(s);
  }
  return out;
}

/**
 * The lines of a release's notes for the commits that came into main, oldest first, one for each
 * commit: its subject, linked to the pull request it merged (squashed, rebased or fast-forwarded:
 * the subject without the " (#N)" GitHub ends a squash's with), by whoever opened that pull request;
 * or else linked to the commit itself, by its author. A merge commit in git's words ("Merge pull
 * request …", "Merge branch …", "Merge main into …") says nothing of its own: one that merged a pull
 * request is listed as that pull request's title; any other has no line, since the commits it
 * brought in have theirs. Each with its notes for users (notesOf()), and the commits a pull request's
 * merge commit brought in marked as such.
 */
export function changesOf(commits: readonly ApiCommit[], repo: string, pullOf: PullOf): Change[] {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const merges = new Set(
    commits.filter((c) => c.parents.length > 1 && /^Merge\s/.test(c.commit.message.trim()) && pullOrOwn(c, pullOf)).map((c) => c.sha),
  );
  const brought = broughtInBy(commits, merges);
  const mark = (c: ApiCommit, change: Change): Change => (brought.has(c.sha) ? { ...change, broughtIn: true } : change);
  const site = `https://github.com/${repo}`;
  /** Credited to `login` when given (a pull request's author), else to the commit's author. */
  const by = (c: ApiCommit, login?: string) => {
    const own = c.author?.login || undefined;
    const email = c.commit.author?.email?.trim() || undefined;
    return {
      login: login || own,
      name: c.commit.author?.name?.trim() || login || own || c.sha.slice(0, 7),
      email: !login || login === own ? email : undefined,
    };
  };
  return commits.flatMap((c): Change[] => {
    const [first = '', ...body] = c.commit.message.split('\n');
    const subject = first.trim();
    const pull = pullOf(c.sha);
    if (c.parents.length > 1 && /^Merge\s/.test(subject)) {
      const merged = pullOrOwn(c, pullOf);
      if (!merged) return [];
      // Without GitHub's record of who opened it, the author of the branch it merged.
      const tip = bySha.get(c.parents[c.parents.length - 1]!.sha) ?? c;
      return [
        mark(c, {
          title: merged.title.trim() || subject,
          ...by(tip, merged.author),
          url: `${site}/pull/${merged.number}`,
          ...notesOf(merged.body, body.join('\n')),
        }),
      ];
    }
    if (pull) {
      const title = subject.endsWith(`(#${pull.number})`) ? subject.slice(0, -`(#${pull.number})`.length).trim() : subject;
      return [
        mark(c, {
          title: title || pull.title.trim() || subject,
          ...by(c, pull.author),
          url: `${site}/pull/${pull.number}`,
          ...notesOf(pull.body, body.join('\n')),
        }),
      ];
    }
    return [mark(c, { title: subject || c.sha.slice(0, 7), ...by(c), url: `${site}/commit/${c.sha}`, ...notesOf(body.join('\n')) })];
  });
}

/** The pull request a merge commit in git's words merged: GitHub's record of it, else the number its message names. */
function pullOrOwn(c: ApiCommit, pullOf: PullOf): Pull | undefined {
  const [first = '', ...body] = c.commit.message.split('\n');
  const own = MERGED_PULL.exec(first.trim());
  return pullOf(c.sha) ?? (own ? { number: Number(own[1]), title: body.map((l) => l.trim()).find(Boolean) ?? first.trim() } : undefined);
}

/** GitHub's REST API: the parsed answer for a path such as `repos/<owner>/<name>/commits`. */
export type GitHubApi = (path: string) => unknown;

const PAGE = 100;

/** How many requests to GitHub run at once. */
const AT_ONCE = 8;

/** `fn` for each item, `limit` at a time, the results in the items' order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => R | Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * The commits that came into `target` since `since` (`git log since..target`: pushed to main or
 * merged from a pull request, the commits a merge brought in included), oldest first, as GitHub's
 * comparison of the two lists them; without `since`, every commit of `target`'s history. GitHub
 * lists them a page at a time; fewer than it counts is an error, never a shorter list.
 */
export async function commitsSince(api: GitHubApi, repo: string, since: string | undefined, target: string): Promise<ApiCommit[]> {
  const out: ApiCommit[] = [];
  const at = encodeURIComponent(target);
  if (since) {
    for (let page = 1; ; page++) {
      const r = (await api(`repos/${repo}/compare/${encodeURIComponent(since)}...${at}?per_page=${PAGE}&page=${page}`)) as {
        total_commits: number;
        commits: ApiCommit[];
      };
      out.push(...r.commits);
      if (out.length >= r.total_commits) return out;
      if (r.commits.length === 0)
        throw new Error(`GitHub listed ${out.length} of the ${r.total_commits} commits from ${since} to ${target}.`);
    }
  }
  for (let page = 1; ; page++) {
    const r = (await api(`repos/${repo}/commits?sha=${at}&per_page=${PAGE}&page=${page}`)) as ApiCommit[];
    out.push(...r);
    if (r.length < PAGE) return out.reverse();
  }
}

/** The pull request GitHub records `sha` as the merge commit of, if any (not one it is merely part of). */
export async function pullMergedBy(api: GitHubApi, repo: string, sha: string): Promise<Pull | undefined> {
  const pulls = (await api(`repos/${repo}/commits/${encodeURIComponent(sha)}/pulls?per_page=100`)) as {
    number: number;
    title: string;
    merged_at: string | null;
    merge_commit_sha: string | null;
    user: { login: string } | null;
    body?: string | null;
  }[];
  const p = pulls.find((p) => p.merged_at && p.merge_commit_sha === sha);
  return p && { number: p.number, title: p.title, author: p.user?.login || undefined, ...(p.body ? { body: p.body } : {}) };
}

/**
 * The authors of these changes who had no commit before `since`, each with their first pull request
 * here (else their first change), in the order they first appear; without `since` the changes start at the repository's first commit, so
 * every author with a GitHub account is new. An author counts as having one when GitHub finds a
 * commit before `since` by their account or by an address of theirs in these changes: it never finds
 * a bot's (`…[bot]`) by its account.
 */
export async function newContributors(
  api: GitHubApi,
  repo: string,
  since: string | undefined,
  changes: readonly Change[],
): Promise<Change[]> {
  const first = new Map<string, Change>();
  const emails = new Map<string, Set<string>>();
  const isPull = (c: Change) => /\/pull\/\d+$/.test(c.url);
  for (const c of changes) {
    if (!c.login) continue;
    const had = first.get(c.login);
    // Their first pull request, as GitHub's notes name it, else their first change.
    if (!had || (!isPull(had) && isPull(c))) first.set(c.login, c);
    if (c.email) emails.set(c.login, (emails.get(c.login) ?? new Set()).add(c.email));
  }
  // A Map keeps the order its keys first came in, also when one is set again.
  const logins = [...first.keys()];
  if (!since) return logins.map((l) => first.get(l)!);
  const before = async (author: string) =>
    ((await api(`repos/${repo}/commits?sha=${encodeURIComponent(since)}&author=${encodeURIComponent(author)}&per_page=1`)) as unknown[])
      .length > 0;
  const isNew = await mapLimit(logins, AT_ONCE, async (login) => {
    for (const author of [login, ...(emails.get(login) ?? [])]) if (await before(author)) return false;
    return true;
  });
  return logins.filter((_, i) => isNew[i]).map((l) => first.get(l)!);
}

/** An account as GitHub's notes name it: a bot without its `[bot]`. */
function mention(login: string): string {
  return `@${login.replace(/\[bot\]$/, '')}`;
}

/**
 * A commit's subject as one line of Markdown inside a list item: a leading `#`, `>`, `-`, `+`, `*` or
 * `1.` that would make it a heading, a quote or a list escaped, each `@name` outside code and links
 * put in code, so that the notes notify nobody a subject merely names (the authors are named by the
 * notes), and each `<` outside code and links, and each backtick that opens no code span, shown as
 * one, so that no HTML of a subject (a pull request's title can be edited after it is merged) can
 * show or end the fold the list is in.
 */
export function subjectMarkdown(subject: string): string {
  const escaped = subject.replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2').replace(/^(#{1,6}(?=\s|$)|>|[-+*](?=\s|$))/, '\\$1');
  return joinCode(
    codeSpans(escaped).flatMap((part) =>
      part.code
        ? [part.text]
        : part.text.split(/(https?:\/\/[^\s<]+)/).map((p, i) => (i % 2 ? p : codeMentions(p.replace(/</g, '&lt;').replace(/`/g, '&#96;')))),
    ),
  );
}

/**
 * Below GitHub's limit for a release's notes (125,000 characters), with room for the install notes
 * before the changes.
 */
export const CHANGES_LIMIT = 100_000;

/** What the commits' list is folded in, below the notes for users of a release. */
export const COMMITS_FOLD = {
  open: ['<details>', '<summary>Every commit, for developers · 所有提交（給開發者）</summary>', ''],
  close: ['', '</details>', ''],
} as const;

/**
 * The part of a release's notes that lists its changes, in the form GitHub's own notes take: What's
 * Changed (none without changes), New Contributors (when there are), and the Full Changelog link to
 * the comparison the list is made from. A list longer than `limit` characters ends with how many more
 * changes there are, linked to the history up to the tag (GitHub's comparison page shows 250 commits
 * at most), rather than make notes GitHub would refuse. `forUsers` (a release, never a release
 * candidate): the notes for its users first (userNotesMarkdown(): every change but the commits a pull
 * request's merge commit brought in), and What's Changed folded away below them (COMMITS_FOLD), in
 * whatever room the notes leave it.
 */
export function changesMarkdown(n: {
  repo: string;
  tag: string;
  since: string | undefined;
  changes: readonly Change[];
  newContributors: readonly Change[];
  limit?: number;
  forUsers?: boolean;
}): string {
  const site = `https://github.com/${n.repo}`;
  const tail: string[] = [];
  if (n.newContributors.length) {
    tail.push(
      '## New Contributors',
      ...n.newContributors.map((c) => `* ${mention(c.login!)} made their first contribution in ${c.url}`),
      '',
    );
  }
  tail.push(`**Full Changelog**: ${n.since ? `${site}/compare/${n.since}...${n.tag}` : `${site}/commits/${n.tag}`}`);
  const items = n.changes.map((c) => `* ${subjectMarkdown(c.title)} by ${c.login ? mention(c.login) : codeMentions(c.name)} in ${c.url}`);
  if (!items.length) return `${tail.join('\n')}\n`;
  /** As many lines as there are, each with its line break. */
  const size = (lines: readonly string[]) => lines.reduce((sum, l) => sum + l.length + 1, 0);
  const heading = "## What's Changed";
  const moreLine = (more: number) =>
    `* … and ${more} more change${more === 1 ? '' : 's'}, in the history up to ${n.tag}: ${site}/commits/${n.tag}`;
  /** What's Changed in at most `budget` characters: every change, else as many as fit with how many more there are. */
  const list = (budget: number): string[] => {
    if (size([heading, ...items]) <= budget) return [heading, ...items];
    let room = budget - size([heading, moreLine(items.length)]);
    let shown = 0;
    while (shown < items.length && room - (items[shown]!.length + 1) >= 0) room -= items[shown++]!.length + 1;
    return [heading, ...items.slice(0, shown), moreLine(items.length - shown)];
  };
  const limit = n.limit ?? CHANGES_LIMIT;
  if (!n.forUsers) return `${[...list(limit - size(['', ...tail])), '', ...tail].join('\n')}\n`;
  const { open, close } = COMMITS_FOLD;
  const around = size([...open, ...close, ...tail]);
  // The notes first, leaving room for the folded list's heading and the line that says how many more
  // there are; a line break between them.
  const notes = userNotesMarkdown(
    n.changes.filter((c) => !c.broughtIn).map((c) => ({ url: c.url, title: c.title, notes: c.notes ?? [] })),
    limit - around - size([heading, moreLine(items.length)]) - 1,
  );
  const folded = [...open, ...list(limit - around - (notes ? notes.length + 1 : 0)), ...close, ...tail].join('\n');
  return notes ? `${notes}\n${folded}\n` : `${folded}\n`;
}

/**
 * A release's list of changes: every commit into `target` since `since`, read from GitHub, with the
 * notes for users first when `forUsers` (a release; changesMarkdown()).
 */
export async function releaseChanges(o: {
  api: GitHubApi;
  repo: string;
  tag: string;
  since: string | undefined;
  target: string;
  forUsers?: boolean;
}): Promise<{ markdown: string; changes: Change[] }> {
  const commits = await commitsSince(o.api, o.repo, o.since, o.target);
  const pulls = await mapLimit(commits, AT_ONCE, (c) => pullMergedBy(o.api, o.repo, c.sha));
  const bySha = new Map(commits.map((c, i) => [c.sha, pulls[i]]));
  const changes = changesOf(commits, o.repo, (sha) => bySha.get(sha));
  const markdown = changesMarkdown({
    repo: o.repo,
    tag: o.tag,
    since: o.since,
    changes,
    newContributors: await newContributors(o.api, o.repo, o.since, changes),
    forUsers: o.forUsers,
  });
  return { markdown, changes };
}

/**
 * What a release's notes say of each change that has no note for users (listed under Other by its
 * subject), and of each that has one beside a block with a problem (left out of the notes): none for
 * the commits a pull request's merge commit brought in, which its note covers.
 */
export function missingNotes(changes: readonly Change[]): string[] {
  return changes
    .filter((c) => !c.broughtIn && (!c.notes?.length || c.noteErrors?.length))
    .map((c) =>
      c.notes?.length
        ? `${c.url} (${c.title}) has a release note with a problem, which the notes leave out: ${c.noteErrors!.join(' ')} Edit the release's notes on GitHub if it should say more.`
        : `${c.url} (${c.title}) ${c.noteErrors?.length ? `has a release note with a problem: ${c.noteErrors.join(' ')}` : 'has no release note.'} The notes list it under Other by its subject: edit the release's notes on GitHub to say what it means for users.`,
    );
}

/** Whether `gh api` failed with Not Found on the list of commits itself: GitHub does not know where it ends. */
export function notFoundTarget(message: string): boolean {
  return /^gh api repos\/[^/\s]+\/[^/\s]+\/(compare\/|commits\?)\S*: .*\(HTTP 404\)/.test(message);
}

/** `owner/name` from a GitHub remote's URL (HTTPS or SSH), if it is one. */
export function repoOfRemote(url: string): string | undefined {
  return /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url.trim())?.[1];
}

const execFileAsync = promisify(execFile);

/** GitHub's REST API through `gh api` (signed in as gh is, or with GH_TOKEN). */
const ghApi: GitHubApi = async (path) => {
  try {
    const { stdout } = await execFileAsync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    return JSON.parse(stdout);
  } catch (e) {
    const err = e as { stderr?: string; message: string };
    throw new Error(`gh api ${path}: ${err.stderr?.trim() || err.message}`);
  }
};

/** The repository on GitHub: GITHUB_REPOSITORY, else origin's (undefined when origin is not on GitHub). */
function githubRepo(): string | undefined {
  return process.env.GITHUB_REPOSITORY?.trim() || repoOfRemote(execFileSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' }));
}

/** The tags, and with `remote` (origin's) the commit each one is on. */
function readTags(remote: boolean): { tags: string[]; commits?: Map<string, string> } {
  if (remote) {
    const commits = tagCommitsFromLsRemote(execFileSync('git', ['ls-remote', '--tags', 'origin'], { encoding: 'utf8' }));
    return { tags: [...commits.keys()], commits };
  }
  const tags = execFileSync('git', ['tag', '--list'], { encoding: 'utf8' })
    .split('\n')
    .map((t) => t.trim())
    .filter(Boolean);
  return { tags };
}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  const flag = (name: string) => rest.includes(name);
  const option = (name: string) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  const zone = process.env.RELEASE_TIME_ZONE?.trim() || RELEASE_TIME_ZONE;
  const todayOption = option('--today');
  if (flag('--today') && !validDay(todayOption)) {
    console.error(`--today takes a day of the calendar, YYYY-MM-DD; got ${todayOption === undefined ? 'nothing' : `"${todayOption}"`}.`);
    return 2;
  }
  const today = todayOption ?? todayIn(zone);
  const { tags, commits } = readTags(flag('--remote'));

  if (command === 'next') {
    const release = nextVersion(tags, today, false);
    console.log(`Today (${today}, ${zone}):`);
    console.log(`  release candidate  ${nextVersion(tags, today, true)}`);
    console.log(`  release            ${release}`);
    const parsed = parseVersion(release);
    const newest = parsed.ok ? candidatesOf(tags, parsed.value)[0]?.version : undefined;
    console.log(
      newest
        ? `  ${release} needs its newest release candidate, ${newest}, out first (published, not only tagged).`
        : `  ${release} needs a release candidate of it out first: ${nextVersion(tags, today, true)}.`,
    );
    return 0;
  }
  if ((command !== 'check' && command !== 'notes') || rest.length === 0 || rest[0]!.startsWith('--')) {
    console.error(
      'Usage: tsx scripts/release.ts next | check <version> [--remote] [--today YYYY-MM-DD] [--own-tag] | notes <version> [--target <commit>] [--remote]',
    );
    return 2;
  }
  if (command === 'notes') {
    const parsed = parseVersion(rest[0]!);
    if (!parsed.ok) {
      console.error(`✗ ${parsed.error}`);
      return 1;
    }
    const target = option('--target');
    if (flag('--target') && (!target || target.startsWith('--'))) {
      console.error('--target takes the commit the release is made on (a SHA, a tag or a branch).');
      return 2;
    }
    const repo = githubRepo();
    if (!repo) {
      console.error('origin is not a GitHub repository: set GITHUB_REPOSITORY to owner/name.');
      return 2;
    }
    const tag = parsed.value.version;
    const since = previousVersion(tags, parsed.value);
    const forUsers = !parsed.value.rc;
    try {
      const { markdown, changes } = await releaseChanges({ api: ghApi, repo, tag, since, target: target ?? tag, forUsers });
      process.stdout.write(markdown);
      console.error(
        `${changes.length} change${changes.length === 1 ? '' : 's'} ${since ? `since ${since}` : 'since the first commit'}, up to ${target ?? tag}.`,
      );
      // On stderr: stdout is the notes. GitHub Actions reads its commands on both.
      if (forUsers) {
        const inActions = process.env.GITHUB_ACTIONS === 'true';
        for (const m of missingNotes(changes)) console.error(inActions ? `::warning title=Release notes::${actionsData(m)}` : `! ${m}`);
      }
      return 0;
    } catch (e) {
      const message = (e as Error).message;
      console.error(`✗ ${message}`);
      // Not Found from the list of commits: GitHub does not know where the list ends.
      if (notFoundTarget(message)) {
        console.error(
          target
            ? `  GitHub must know ${target}: a commit's SHA, a tag or a branch on GitHub (main, not origin/main).`
            : `  ${tag} has no tag on GitHub yet: give the commit it will be made on with --target <commit>.`,
        );
      }
      return 1;
    }
  }
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const fail = (e: string) => console.error(inActions ? `::error title=Release version::${actionsData(e)}` : `✗ ${e}`);
  const asked = parseVersion(rest[0]!);
  // GitHub's releases: whether the version's tag is the Release workflow's own (--own-tag), and whether
  // a release's newest candidate is out (--remote). Only for today's version: another day's is refused
  // whatever GitHub says, and GitHub failing must not hide why.
  const ofToday = asked.ok && asked.value.date === today;
  const askOwn = flag('--own-tag') && ofToday && asked.ok && tags.includes(asked.value.version);
  const newest = flag('--remote') && ofToday && asked.ok && !asked.value.rc ? candidatesOf(tags, asked.value)[0]?.version : undefined;
  let ownTag = false;
  const unreleased: string[] = [];
  if (askOwn || newest) {
    const repo = githubRepo();
    if (!repo) {
      fail('origin is not a GitHub repository: set GITHUB_REPOSITORY to owner/name.');
      return 2;
    }
    const released = async (tag: string) => {
      try {
        return await hasRelease(ghApi, repo, tag);
      } catch (e) {
        throw new Error(`Could not ask GitHub whether ${tag} has a release: ${(e as Error).message}`);
      }
    };
    try {
      if (askOwn && asked.ok) ownTag = !(await released(asked.value.version));
      if (newest && !(await released(newest))) unreleased.push(newest);
    } catch (e) {
      fail((e as Error).message);
      return 1;
    }
  }
  const result = checkRelease({
    version: rest[0]!,
    today,
    tags,
    ref: inActions ? process.env.GITHUB_REF : undefined,
    timeZone: zone,
    ownTag,
    unreleased,
  });
  if (!result.ok) {
    for (const e of result.errors) fail(e);
    return 1;
  }
  const out = {
    tag: result.tag,
    title: result.title,
    prerelease: String(result.prerelease),
    semver: result.semver,
    today,
    previous: result.previous ?? '',
  };
  console.log(
    `✓ ${result.tag} may be released (${result.prerelease ? 'a release candidate, published as a pre-release' : 'a release'}; app version ${result.semver}).`,
  );
  console.log(
    result.previous
      ? `  Its notes list the changes since ${result.previous}${result.prerelease ? '' : ', the release before it'}.`
      : `  There is no ${result.prerelease ? 'version' : 'release'} before it: its notes list every commit up to it.`,
  );
  if (result.candidate) {
    console.log(
      `  It comes after its release candidate ${result.candidate}${flag('--remote') ? ', which is out' : ' (its tag here: --remote asks GitHub whether it is out)'}.`,
    );
    const sha = process.env.GITHUB_SHA?.trim();
    const warning =
      inActions && sha
        ? candidateCommitWarning({
            tag: result.tag,
            candidate: result.candidate,
            at: commits?.get(result.candidate),
            sha,
            // Without the version's own tag, as the check counts them.
            next: nextVersion(ownTag ? tags.filter((t) => t !== result.tag) : tags, today, true),
          })
        : undefined;
    if (warning) console.log(`::warning title=Release candidate::${actionsData(warning)}`);
  }
  if (ownTag) console.log(`  Its tag is on GitHub without a release: the Release workflow made it at a run's start.`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(out)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(''),
    );
  return 0;
}

// No top-level await: the desktop app bundles this file as CommonJS (desktop/src/update.ts). And
// process.exitCode rather than process.exit(), which could cut off output still on its way to a pipe.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (e: unknown) => {
      console.error(e);
      process.exitCode = 1;
    },
  );
}

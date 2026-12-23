/**
 * The CLI versions workflow's checks (`.github/workflows/cli-versions.yml`), in three steps:
 *
 *   npx tsx scripts/cli-check/ci.ts matrix                which new versions to check: each CLI that is
 *                                                         behind and not yet checked (settled versions are
 *                                                         remembered), and whose open issue, if it has one,
 *                                                         holds no report of that version yet (on a pull
 *                                                         request: every CLI's newest, reported nowhere)
 *   npx tsx scripts/cli-check/ci.ts seen-run              which previous run holds that memory: the newest
 *                                                         success that was not a pull request, from the
 *                                                         JSON of `gh run list` on stdin
 *   npx tsx scripts/cli-check/ci.ts check <cli> <version> gets that version and the one checked apart
 *                                                         (`obtain.ts`), records what the one checked says
 *                                                         here (`--record`), checks the new one against it
 *                                                         (`--against`), and writes the report
 *   npx tsx scripts/cli-check/ci.ts report <folder>       opens (or comments on) an issue for every new
 *                                                         version of a CLI with readable release notes,
 *                                                         and for the others only when a check found a
 *                                                         failed check or something removed, posting the
 *                                                         report there once. A clean check for one of the
 *                                                         others opens none
 *
 * Both versions run on the same system in the same way, so what differs between them is the CLI's,
 * not the system's: the shapes this repository keeps were recorded on another (docs/developer-guide.md,
 * "Checking a CLI's new version"). Only `report` writes anything on GitHub; `check`, which runs what it
 * downloads, gets no token, and each CLI runs in scratch folders with none of the job's variables.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHECKED_VERSIONS } from '../../src/shared/cliVersions';
import { PROVIDERS, PROVIDER_LABEL, type BuiltinProvider as Provider } from '../../src/shared/types';
import { NOTES_SOURCES } from './changelog';
import { cuaRow, parseCuaMarker } from './cua';
import { runGh, type Gh } from './issues';
import { obtain } from './obtain';
import { ollamaRow, parseOllamaMarker } from './ollama';
import { checkedToolVersion, isExternalTool, obtainTool, TOOL_CONTRACTS } from './toolProbe';
import { allPinnedToolRows, compareToolVersions, parseToolMarker, PINNED_TOOL_SPECS, type ExternalTool } from './tools';
import {
  ISSUE_LABEL,
  compareVersions,
  issueBody,
  issueTitle,
  parseMarker,
  versionCore,
  versionRows,
  type OpenIssue,
  type VersionRow,
} from './versions';

export interface MatrixEntry {
  cli: Provider;
  version: string;
}

/**
 * High-risk coding-agent CLIs also checked on macOS in `.github/workflows/cli-versions.yml`:
 * their macOS sandbox (Seatbelt), launcher, or Relay-sandbox behavior differs meaningfully from Linux.
 */
export const MACOS_CHECK_CLIS: readonly Provider[] = ['claude', 'codex', 'copilot', 'opencode', 'goose', 'pi'];

/** Filters a CLI check matrix down to the high-risk CLIs that also run on `macos-latest`. */
export function macosMatrix(entries: readonly MatrixEntry[]): MatrixEntry[] {
  return entries.filter((e) => MACOS_CHECK_CLIS.includes(e.cli));
}

export interface ToolMatrixEntry {
  tool: ExternalTool;
  version: string;
}

export interface ToolReport {
  tool: ExternalTool;
  version: string;
  checked: string;
  against: boolean;
  exit?: number;
  text: string;
  error?: string;
  againstError?: string;
  system: string;
}

/** An open issue of the workflow's, with its comments (`gh issue list --json number,title,body,comments`). */
export interface IssueWithComments extends OpenIssue {
  comments: { body: string }[];
}

/** What marks a comment as the report of one version's check (Linux default omits `os=` for compatibility). */
export const reportMarker = (p: Provider, version: string, os?: 'linux' | 'macos') =>
  os === 'macos'
    ? `<!-- cli-check-report provider=${p} version=${version} os=macos -->`
    : `<!-- cli-check-report provider=${p} version=${version} -->`;

/** Parses a CLI report comment marker (both Linux default and `os=macos` markers). */
export function parseReportMarker(body: string): { provider: Provider; version: string; os?: 'macos' } | undefined {
  const m = /<!-- cli-check-report provider=([a-z]+) version=(\S+?)(?: os=(macos))? -->/.exec(body);
  if (!m) return undefined;
  const p = m[1]!;
  if (!(PROVIDERS as readonly string[]).includes(p)) return undefined;
  return { provider: p as Provider, version: m[2]!, ...(m[3] === 'macos' ? { os: 'macos' } : {}) };
}

/** What marks a comment as the Layer 2 probe report of an external non-agent tool. */
export const toolReportMarker = (tool: ExternalTool, version: string) => `<!-- cli-check-tool-report tool=${tool} version=${version} -->`;

/** Whether an issue holds the report of this version's check (on the given OS). */
export function reported(issue: IssueWithComments, p: Provider, version: string, os?: 'linux' | 'macos'): boolean {
  return issue.comments.some((c) => c.body.includes(reportMarker(p, version, os)));
}

/** Whether an external tool's open issue already holds this version's Layer 2 probe report. */
export function toolReported(issue: IssueWithComments, tool: ExternalTool, version: string): boolean {
  return issue.comments.some((c) => c.body.includes(toolReportMarker(tool, version)));
}

/** Finds an open `cli-check` issue belonging to an external non-agent tool (`cua`, `ollama`, `whisper`, …), plus the version it tells of. */
export function findToolIssue(issues: readonly IssueWithComments[], tool: ExternalTool): IssueWithComments | undefined {
  return issues.find((i) => toolIssueVersion(i.body, tool) !== undefined);
}

function toolIssueVersion(body: string, tool: ExternalTool): string | undefined {
  if (tool === 'cua') return parseCuaMarker(body);
  if (tool === 'ollama') return parseOllamaMarker(body);
  return parseToolMarker(body, tool);
}

function toolVersionNewer(tool: ExternalTool, a: string, b: string): boolean {
  if (tool === 'cua' || tool === 'ollama') return compareVersions(a, b) > 0;
  return compareToolVersions(PINNED_TOOL_SPECS[tool].tagKind, a, b) > 0;
}

/**
 * Which external tools to run Layer 2 binary probes for: on a PR, every tool whose newest release was
 * resolved; on scheduled/manual runs, only behind tools that currently have an open `cli-check` issue
 * (respecting manually closed issues so they are not re-probed every day) whose version has not been
 * probed yet and is not older than what the open issue already tells of.
 */
export function ciToolMatrix(
  rows: readonly { tool: ExternalTool; latest?: string; status: string }[],
  issues: readonly IssueWithComments[] | 'pull_request',
): ToolMatrixEntry[] {
  if (issues === 'pull_request') return rows.filter((r) => r.latest).map((r) => ({ tool: r.tool, version: r.latest! }));
  return rows
    .filter((r) => r.status === 'behind' && r.latest)
    .filter((r) => {
      const issue = findToolIssue(issues, r.tool);
      if (!issue) return false;
      const told = toolIssueVersion(issue.body, r.tool);
      if (told && toolVersionNewer(r.tool, told, r.latest!)) return false;
      return !toolReported(issue, r.tool, r.latest!);
    })
    .map((r) => ({ tool: r.tool, version: r.latest! }));
}

/** A version whose check already settled: clean or a problem, so it is not checked again. */
export interface Seen {
  cli: Provider;
  version: string;
}

/**
 * Which versions to check: on a schedule or by hand, each CLI that is behind, except one already
 * settled (`seen`, the previous run) or whose open issue already holds that version's report, so that
 * a version is checked once, whether or not it got an issue. On a pull request that changes the check,
 * every CLI's newest, to try the check itself.
 */
export function ciMatrix(
  rows: readonly VersionRow[],
  issues: readonly IssueWithComments[] | 'pull_request',
  seen: readonly Seen[] = [],
): MatrixEntry[] {
  if (issues === 'pull_request') return rows.filter((r) => r.latest).map((r) => ({ cli: r.provider, version: r.latest! }));
  const settled = new Map<Provider, string>();
  for (const s of seen) settled.set(s.cli, s.version);
  return rows
    .filter((r) => r.status === 'behind' && r.latest)
    .filter((r) => {
      const latest = r.latest!;
      const kept = settled.get(r.provider);
      // The same version, or an older one than a version already settled (a source that still names
      // the one before): nothing to check. Another build of the same numbers is still checked.
      if (kept === latest || (kept !== undefined && newerCore(kept, latest))) return false;
      const issue = issues.find((i) => parseMarker(i.body)?.provider === r.provider);
      if (!issue) return true;
      const told = parseMarker(issue.body)?.latest;
      // The issue tells of a newer version than the source names now: leave it, as planIssues does.
      if (told && newerCore(told, latest)) return false;
      return !reported(issue, r.provider, latest);
    })
    .map((r) => ({ cli: r.provider, version: r.latest! }));
}

/** Whether `a`'s numbers are newer than `b`'s. Another build of the same numbers is not. */
function newerCore(a: string, b: string): boolean {
  return compareVersions(versionCore(a), versionCore(b)) > 0;
}

/**
 * The run whose `cli-check-seen` artifact is the memory. `runs` is newest first, as `gh run list`
 * prints them. A pull request posts nothing and uploads no artifact, so its success is not that run;
 * the first other success is. Anything that is not a run list remembers nothing, and the next day
 * checks again.
 */
export function previousSeenRun(runs: unknown): number | undefined {
  if (!Array.isArray(runs)) return undefined;
  for (const r of runs) {
    if (!r || typeof r !== 'object') continue;
    const event = (r as { event?: unknown }).event;
    const id = (r as { databaseId?: unknown }).databaseId;
    if (event === 'pull_request') continue;
    if (typeof id === 'number' && Number.isInteger(id) && id > 0) return id;
  }
  return undefined;
}

/**
 * Whether layer 4 can read this CLI's release notes (`NOTES_SOURCES[p].kind !== 'none'`).
 * For these CLIs, every new version opens (or appends to) its issue so its notes are read and its
 * checked version can move forward; the others (Grok, Cursor, Muse Code) open one only when layers 2
 * and 3 find a failed check or something removed.
 */
export function hasReadableNotes(p: Provider): boolean {
  return NOTES_SOURCES[p].kind !== 'none';
}

/**
 * Bumped when what counts as worthy of an issue changes: an older `seen.json` without this policy
 * drops entries whose policy widened (`hasReadableNotes`), so the next run checks them once and
 * opens their issues, while keeping entries whose policy did not change.
 */
export const SEEN_POLICY = 2;

/** The versions a previous run settled (`CLI_CHECK_SEEN`), or nothing when the file is missing or not one. */
export function readSeen(path: string | undefined): Seen[] {
  if (!path || !existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { policy?: unknown; seen?: unknown };
    if (!Array.isArray(parsed?.seen)) return [];
    const legacy = parsed.policy !== SEEN_POLICY;
    const out: Seen[] = [];
    for (const s of parsed.seen) {
      if (!s || typeof s !== 'object') continue;
      const cli = (s as { cli?: unknown }).cli;
      const version = (s as { version?: unknown }).version;
      if (typeof cli === 'string' && (PROVIDERS as readonly string[]).includes(cli) && typeof version === 'string' && version) {
        if (legacy && hasReadableNotes(cli as Provider)) continue;
        out.push({ cli: cli as Provider, version });
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** `seen` written for the next run, one entry per CLI, in the providers' order. */
export function seenText(seen: readonly Seen[]): string {
  const byCli = new Map<Provider, string>();
  for (const s of seen) if ((PROVIDERS as readonly string[]).includes(s.cli)) byCli.set(s.cli, s.version);
  const entries = PROVIDERS.filter((p) => byCli.has(p)).map((cli) => ({ cli, version: byCli.get(cli)! }));
  return `${JSON.stringify({ policy: SEEN_POLICY, seen: entries }, null, 2)}\n`;
}

/** What `check` writes, and `report` posts. */
export interface Report {
  cli: Provider;
  version: string;
  checked: string;
  /** Whether the version checked could be had and run here, to compare with. */
  against: boolean;
  /** cli-check's exit code: 0 nothing found, 1 something found; undefined when it could not run. */
  exit?: number;
  text: string;
  /** Why the new version could not be checked at all. */
  error?: string;
  /** Why the version checked could not be compared with. */
  againstError?: string;
  system: string;
  /** Runner OS (`macos` gets its own marker so macOS and Linux reports do not suppress each other). */
  os?: 'linux' | 'macos';
}

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
/** GitHub takes a comment of up to 65,536 characters. */
const MAX_TEXT = 55_000;

/**
 * A code fence longer than any run of backticks in `text`, so that nothing in the report ends it.
 * Inside it, GitHub neither notifies an `@name` (release notes name their authors) nor links `#123`.
 */
export function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}

/** What layers 2 and 3 of a report say, before the release notes (`== 4`). */
export interface ReportTriage {
  /** A failed scenario (`FAIL`, `✗`, `SECURITY:`) or a check that stopped (`STOPPED:`). */
  failures: string[];
  /** Shape lines that describe something gone: a flag, a message, or a key. */
  removed: string[];
  /** How many shape lines describe something new. */
  added: number;
  /** No saved shape to compare with (`none saved`). */
  unsaved: boolean;
  /** `describeDiff` cut its own list (`… and N more`). */
  diffCut: boolean;
  /** Layer 3 printed `N of N scenarios passed` with N above zero. */
  scenariosPassed: boolean;
}

/** Layers 2 and 3, read for the comment: the release notes are not a failure of the check. */
export function triageReport(text: string): ReportTriage {
  const pre = text.replace(ANSI, '').split('\n== 4.')[0] ?? '';
  const failures: string[] = [];
  const removed: string[] = [];
  const added = new Set<string>();
  let unsaved = false;
  let diffCut = false;
  for (const raw of pre.split('\n')) {
    const s = raw.trim();
    if (s.startsWith('FAIL ') || s.startsWith('✗ ') || s.startsWith('STOPPED:') || s.includes('SECURITY:')) failures.push(s);
    else if (s.startsWith('- ')) removed.push(s.slice(2));
    else if (s.startsWith('+ ')) added.add(s.slice(2));
    else if (s.includes('none saved')) unsaved = true;
    else if (s.startsWith('… and ')) diffCut = true;
  }
  const passed = pre.match(/(\d+) of (\d+) scenarios passed/);
  return {
    failures: [...new Set(failures)],
    removed: [...new Set(removed)],
    added: added.size,
    unsaved,
    diffCut,
    scenariosPassed: !!passed && passed[1] === passed[2] && passed[2] !== '0',
  };
}

const NEXT = "Read the release notes' lines in the report and run the live tests before moving it forward.";

function fields(n: number): string {
  return `${n} new field${n === 1 ? '' : 's'}`;
}

/** The lines the comment quotes, in a fence, so an `@name` in one notifies nobody. At most `max` of them. */
function quoted(lines: string[], max = 20): string {
  const shown = lines.slice(0, max);
  if (lines.length > max) shown.push(`… and ${lines.length - max} more in the report`);
  return fenced(shown.join('\n'));
}

/**
 * What the comment says before the folded report. Exit 0 is layers 2 and 3 with nothing new. Exit 1
 * is a failed check, something removed, no saved shape, or only new fields: the release notes never
 * decide it (`changelog` returns 0).
 */
function verdictFor(r: Report, text: string): { lead: string; extra: string[] } {
  if (r.error) return { lead: `It could not be checked: ${r.error}`, extra: [] };
  if (r.exit === 0) return { lead: `Layers 2 and 3 found nothing new. ${NEXT}`, extra: [] };
  if (r.exit !== 1) return { lead: `The check did not finish (exit ${r.exit ?? 'none'}): the report shows how far it got.`, extra: [] };
  const t = triageReport(text);
  const passed = t.scenariosPassed ? ' Every scenario that ran passed.' : '';
  const cut = t.diffCut ? ' The shape diff in the report was cut.' : '';
  if (t.failures.length) {
    const stopped = t.failures.some((l) => l.startsWith('STOPPED:'));
    return {
      lead: stopped ? 'The check stopped before it finished.' : 'Layers 2 and 3 found a failed check.',
      extra: ['', quoted([...t.failures, ...t.removed.map((l) => `- ${l}`)]), '', 'The report below has the rest.'],
    };
  }
  if (t.removed.length) {
    const more = t.added ? `, and ${fields(t.added)}` : '';
    return {
      lead: `Layers 2 and 3 found something removed${more}.${passed}${cut}`,
      extra: [
        '',
        quoted(t.removed.map((l) => `- ${l}`)),
        '',
        `Look at what was removed, then ${NEXT.charAt(0).toLowerCase()}${NEXT.slice(1)}`,
      ],
    };
  }
  if (t.unsaved) {
    return { lead: `Layers 2 and 3 had no saved shape to compare with, so this version's shape is all new.${passed} ${NEXT}`, extra: [] };
  }
  if (t.added) return { lead: `Layers 2 and 3 found only new fields (${t.added}).${passed}${cut} ${NEXT}`, extra: [] };
  return { lead: 'It found something to look at: the report says what, layer by layer.', extra: [] };
}

/**
 * Whether a report is worth an issue. Every new version of a CLI with readable release notes
 * (`hasReadableNotes`) gets one so its notes are read and its checked version moves forward. For the
 * others (Grok, Cursor, Muse Code), a failed check, something removed, a check that could not run or
 * did not finish, or an exit 1 the report does not explain: yes; nothing new, only new fields, or no
 * saved shape: no.
 */
export function reportIsWorthy(r: Pick<Report, 'error' | 'exit' | 'text'> & { cli?: Provider }): boolean {
  if (r.cli && hasReadableNotes(r.cli)) return true;
  if (r.error) return true;
  if (r.exit === 0) return false;
  if (r.exit !== 1) return true;
  const t = triageReport(r.text);
  if (t.failures.length || t.removed.length) return true;
  if (t.unsaved || t.added) return false;
  return true;
}

/** The first fenced block a comment quotes (` ```text ` … the same backticks), when it has one. */
export function fencedText(body: string): string | undefined {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const fence = /^(`+)text$/.exec(lines[i]!)?.[1];
    if (!fence) continue;
    const end = lines.findIndex((line, j) => j > i && line === fence);
    if (end < 0) return undefined;
    return lines.slice(i + 1, end).join('\n');
  }
  return undefined;
}

/**
 * Whether a report comment already posted is worth leaving its issue open. A CLI with readable
 * release notes (`hasReadableNotes`) always stays open until its checked version catches up (or it
 * is closed by hand). For the others, the lines before the first fence decide a comment this
 * workflow wrote; an older comment is read from that fence. A marker with no report stays open:
 * there is nothing to classify it by.
 */
export function commentIsWorthy(body: string, cli?: Provider): boolean {
  const provider = cli ?? parseReportMarker(body)?.provider;
  if (provider && hasReadableNotes(provider)) return true;
  const head = body.split(/\n`+text\n/)[0] ?? body;
  if (/found nothing new|found only new fields|no saved shape/.test(head)) return false;
  if (/could not be checked|did not finish|stopped before it finished/.test(head)) return true;
  const text = fencedText(body);
  if (text === undefined) return true;
  return reportIsWorthy({ exit: 1, text });
}

/** The comment a report is posted as. */
export function reportComment(r: Report): string {
  const label = `${PROVIDER_LABEL[r.cli]} ${r.version}`;
  const how = r.against
    ? `against ${r.checked}, which it ran there too, the same way`
    : `against the shapes this repository keeps for ${r.checked}, recorded on another system${r.againstError ? ` (${r.checked} could not be compared with here: ${r.againstError})` : ''}`;
  let text = r.text.replace(ANSI, '').trimEnd();
  const verdict = verdictFor(r, text);
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n… (cut: the whole report is in the workflow run's artifacts)`;
  return [
    `### ${label}, checked on ${r.system}`,
    '',
    `Checked by the CLI versions workflow ${how}. ${verdict.lead}`,
    ...verdict.extra,
    '',
    ...(text ? ['<details><summary>The report</summary>', '', fenced(text), '', '</details>', ''] : []),
    reportMarker(r.cli, r.version, r.os),
  ].join('\n');
}

/** Comment posted on an external tool's open `cli-check` issue with its Layer 2 binary probe results. */
export function toolReportComment(r: ToolReport): string {
  const label = `${TOOL_CONTRACTS[r.tool].label} ${r.version}`;
  const how = r.against
    ? `against ${r.checked}, probed on the same runner`
    : `without a live baseline of ${r.checked}${r.againstError ? ` (${r.againstError})` : ''}`;
  let text = r.text.replace(ANSI, '').trimEnd();
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT)}\n… (cut: the whole report is in the workflow run's artifacts)`;
  const lead = r.error
    ? `Layer 2 probe could not run: ${r.error}`
    : r.exit === 0
      ? 'Layer 2 real-binary probe passed with no contract or shape regressions.'
      : 'Layer 2 real-binary probe reported failures or shape differences (review below before bumping the pinned version).';
  return [
    `### ${label}, probed on ${r.system}`,
    '',
    `Probed by the CLI versions workflow ${how}. ${lead}`,
    '',
    ...(text ? ['<details><summary>The probe report</summary>', '', fenced(text), '', '</details>', ''] : []),
    toolReportMarker(r.tool, r.version),
  ].join('\n');
}

/** Posts Layer 2 probe comments onto each external tool's open `cli-check` issue once per version. */
export async function postToolReports(reports: readonly ToolReport[], gh: Gh): Promise<string[]> {
  if (!reports.length) return [];
  const issues = JSON.parse(
    await gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', 'open', '--json', 'number,title,body,comments', '--limit', '200']),
  ) as IssueWithComments[];
  const lines: string[] = [];
  for (const r of reports) {
    const label = `${TOOL_CONTRACTS[r.tool].label} ${r.version}`;
    const issue = findToolIssue(issues, r.tool);
    if (!issue) {
      lines.push(`${label}: no open issue to post probe report to`);
      continue;
    }
    if (toolReported(issue, r.tool, r.version)) {
      lines.push(`${label}: already reported in #${issue.number}`);
      continue;
    }
    const comment = toolReportComment(r);
    await gh(['issue', 'comment', String(issue.number), '--body-file', '-'], comment);
    issue.comments.push({ body: comment });
    lines.push(`${label}: reported in #${issue.number}`);
  }
  return lines;
}

/** Fixed: a clean check closes an issue that was opened before the check could say. */
const CLEAN_CLOSE = 'Layers 2 and 3 found nothing that needs a change, so this issue is closed.';

/**
 * What `report` does with each check. Every new version of a CLI with readable release notes, and any
 * problem for the others, opens an issue (or appends a comment to the CLI's open issue) and posts the
 * report, once. A clean check for a CLI without readable release notes opens none, and closes an open
 * issue for that CLI without posting the report. An open issue for such a CLI whose posted report is
 * not a problem is closed too. `seen` is every version this settled, with `prevSeen` kept where this
 * run did not settle a newer one.
 */
export async function postReports(
  reports: readonly Report[],
  gh: Gh,
  prevSeen: readonly Seen[] = [],
): Promise<{ lines: string[]; seen: Seen[] }> {
  const issues = JSON.parse(
    await gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', 'open', '--json', 'number,title,body,comments', '--limit', '200']),
  ) as IssueWithComments[];
  const lines: string[] = [];
  const seen = new Map<Provider, string>(prevSeen.map((s) => [s.cli, s.version]));
  const fresh = new Set<Provider>();
  const closed = new Set<number>();
  // An older core never replaces a newer one (a source still naming the version before). The same
  // numbers with another build do: that build is the one just settled.
  const settleVersion = (cli: Provider, version: string) => {
    const prev = seen.get(cli);
    if (prev !== undefined && newerCore(prev, version)) return;
    seen.set(cli, version);
  };
  const remember = (cli: Provider, version: string) => {
    settleVersion(cli, version);
    fresh.add(cli);
  };
  // Pre-compute (CLI, version) pairs that have at least one worthy report in this batch (across Linux & macOS),
  // so a clean report on one OS never closes an issue when another OS found a problem for the same version.
  const worthyKeys = new Set<string>(reports.filter((r) => reportIsWorthy(r)).map((r) => `${r.cli}\0${r.version}`));
  for (const r of reports) {
    const label = `${PROVIDER_LABEL[r.cli]} ${r.version}${r.os === 'macos' ? ' (macOS)' : ''}`;
    const issue = issues.find((i) => !closed.has(i.number) && parseMarker(i.body)?.provider === r.cli);
    if (issue && reported(issue, r.cli, r.version, r.os)) {
      lines.push(`${label}: already reported in #${issue.number}`);
      if (!r.os) settleVersion(r.cli, r.version);
      continue;
    }
    if (!reportIsWorthy(r)) {
      const told = issue && parseMarker(issue.body)?.latest;
      // The issue tells of a newer version than this report (a source that lagged), or another OS in
      // this batch found a problem for this CLI. Never close the issue in either case.
      const tellsOfNewer = Boolean(told && newerCore(told, r.version));
      const worthyOnOtherOs = worthyKeys.has(`${r.cli}\0${r.version}`);
      if (issue && !closed.has(issue.number) && !tellsOfNewer && !worthyOnOtherOs) {
        await gh(['issue', 'close', String(issue.number), '--comment', CLEAN_CLOSE]);
        closed.add(issue.number);
        lines.push(`${label}: closed #${issue.number}`);
      } else if (issue && worthyOnOtherOs) lines.push(`${label}: kept #${issue.number} open (another OS report is worthy)`);
      else if (issue && tellsOfNewer) lines.push(`${label}: left #${issue.number}, which tells of ${told}`);
      else if (!issue) lines.push(`${label}: no issue opened`);
      // Only settle `seen` from the primary Linux check so a macOS report alone cannot mask a crashed Linux job.
      if (!r.os) remember(r.cli, r.version);
      else fresh.add(r.cli);
      continue;
    }
    const comment = reportComment(r);
    if (!issue) {
      const row: VersionRow = { provider: r.cli, checked: r.checked, latest: r.version, status: 'behind' };
      const title = issueTitle(row);
      const body = issueBody(row);
      const url = await gh(['issue', 'create', '--title', title, '--label', ISSUE_LABEL, '--body-file', '-'], body);
      const created = /\/issues\/(\d+)/.exec(url);
      if (!created) throw new Error(`gh issue create for ${label} did not print an issue number`);
      const number = Number(created[1]);
      await gh(['issue', 'comment', String(number), '--body-file', '-'], comment);
      issues.push({ number, title, body, comments: [{ body: comment }] });
      lines.push(`${label}: opened #${number}`);
    } else {
      await gh(['issue', 'comment', String(issue.number), '--body-file', '-'], comment);
      issue.comments.push({ body: comment });
      lines.push(`${label}: reported in #${issue.number}`);
    }
    if (!r.os) remember(r.cli, r.version);
    else fresh.add(r.cli);
  }
  // Issues opened before a check could say, whose posted report is not worthy, are closed. A comment
  // this call just posted is not in `issues` yet: `fresh` keeps that decision.
  for (const issue of issues) {
    if (closed.has(issue.number)) continue;
    const parsed = parseMarker(issue.body);
    if (!parsed || fresh.has(parsed.provider)) continue;
    const reportComments = issue.comments.filter((c) => c.body.includes('cli-check-report'));
    const last = reportComments.at(-1);
    if (!last) continue;
    const lastParsed = parseReportMarker(last.body);
    const version = lastParsed?.version;
    // A comment about an older version than the issue tells of is not a verdict on that version.
    const commentOlder = Boolean(version && newerCore(parsed.latest, version));
    // Keep the issue open if ANY report comment for this version (across Linux/macOS) is worthy.
    const anyWorthyForVersion = version
      ? reportComments.some((c) => parseReportMarker(c.body)?.version === version && commentIsWorthy(c.body, parsed.provider))
      : commentIsWorthy(last.body, parsed.provider);
    if (!anyWorthyForVersion && !commentOlder) {
      await gh(['issue', 'close', String(issue.number), '--comment', CLEAN_CLOSE]);
      lines.push(`${PROVIDER_LABEL[parsed.provider]}${version ? ` ${version}` : ''}: closed #${issue.number}`);
    }
    if (version && !lastParsed?.os) settleVersion(parsed.provider, version);
  }
  return { lines, seen: PROVIDERS.filter((p) => seen.has(p)).map((cli) => ({ cli, version: seen.get(cli)! })) };
}

// ---------------------------------------------------------------------------

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** A line for the step's output (`$GITHUB_OUTPUT`), or the terminal outside GitHub. */
function output(name: string, value: string): void {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
  else console.log(`${name}=${value}`);
}

/** Runs scripts/cli-check.ts with these arguments, its output passed on as it comes and kept. */
async function cliCheck(args: string[]): Promise<{ code: number | null; text: string }> {
  const { runProcess } = await import('../../src/server/process');
  let text = '';
  const r = await runProcess({
    bin: 'npx',
    args: ['tsx', join(root, 'scripts', 'cli-check.ts'), ...args],
    cwd: root,
    env: process.env,
    timeoutMs: 60 * 60_000,
    onLine: (line) => {
      console.log(line);
      text += `${line}\n`;
    },
  });
  if (r.stderr.trim()) text += r.stderr;
  return { code: r.code, text };
}

/** Runs `scripts/mcp-headers-check.ts` in an isolated scratch home for `GATEWAY_OVER_HTTP` CLIs. */
async function runMcpHeadersCheck(p: Provider, bin: string): Promise<{ code: number | null; text: string }> {
  const { runProcess } = await import('../../src/server/process');
  const scratchHome = mkdtempSync(join(tmpdir(), `relay-mcp-hdr-${p}-`));
  const xdg = join(scratchHome, 'xdg');
  mkdirSync(xdg, { recursive: true });
  let text = '';
  try {
    const r = await runProcess({
      bin: 'npx',
      args: ['tsx', join(root, 'scripts', 'mcp-headers-check.ts'), p, '--bin', bin, '--allow-unconnected'],
      cwd: root,
      env: {
        PATH: process.env.PATH ?? '/usr/bin:/bin',
        HOME: scratchHome,
        XDG_CONFIG_HOME: join(xdg, 'config'),
        XDG_DATA_HOME: join(xdg, 'data'),
        XDG_CACHE_HOME: join(xdg, 'cache'),
        TMPDIR: scratchHome,
        LANG: 'en_US.UTF-8',
      },
      timeoutMs: 5 * 60_000,
      onLine: (line) => {
        console.log(line);
        text += `${line}\n`;
      },
    });
    if (r.stderr.trim()) text += r.stderr;
    return { code: r.code, text };
  } finally {
    rmSync(scratchHome, { recursive: true, force: true });
  }
}

async function check(p: Provider, version: string): Promise<void> {
  const runnerOs: 'linux' | 'macos' = process.platform === 'darwin' ? 'macos' : 'linux';
  const dir = join(process.env.RUNNER_TEMP || tmpdir(), `cli-check-${p}`);
  mkdirSync(dir, { recursive: true });
  const os = process.platform === 'linux' ? 'Linux' : process.platform === 'darwin' ? 'macOS' : process.platform;
  const system = `${os} (${process.arch})${process.env.ImageOS ? `, GitHub's ${process.env.ImageOS} runner` : ''}`;
  const report: Report = {
    cli: p,
    version,
    checked: CHECKED_VERSIONS[p],
    against: false,
    text: '',
    system,
    ...(runnerOs === 'macos' ? { os: 'macos' } : {}),
  };
  try {
    const bin = await obtain(p, version, join(dir, 'new'));
    let checkedBin: string | undefined;
    try {
      checkedBin = await obtain(p, CHECKED_VERSIONS[p], join(dir, 'checked'));
    } catch (err) {
      report.againstError = (err as Error).message;
    }
    const recorded = join(dir, 'checked.json');
    if (checkedBin) {
      console.log(`\n######## ${PROVIDER_LABEL[p]} ${CHECKED_VERSIONS[p]}, the version checked, recorded here to compare with`);
      await cliCheck([p, '--bin', checkedBin, '--record', recorded]);
      report.against = existsSync(recorded);
      if (!report.against) report.againstError = 'it could not be recorded here';
    }
    console.log(`\n######## ${PROVIDER_LABEL[p]} ${version}`);
    const r = await cliCheck([p, '--bin', bin, ...(report.against ? ['--against', recorded] : [])]);
    report.text = r.text;
    if (r.code !== null) report.exit = r.code;

    // For GATEWAY_OVER_HTTP CLIs, also run the MCP header leak check in an isolated scratch home.
    const { GATEWAY_OVER_HTTP } = await import('../../src/server/gateway');
    if (GATEWAY_OVER_HTTP.includes(p)) {
      console.log(`\n== 3b. ${PROVIDER_LABEL[p]}: MCP headers memory-only check (GATEWAY_OVER_HTTP)`);
      const hdr = await runMcpHeadersCheck(p, bin);
      const section = `\n== 3b. ${PROVIDER_LABEL[p]}: MCP headers memory-only check\n${hdr.text}`;
      // Place before `== 4.` so triageReport() inspects any FAIL SECURITY line.
      const idx = report.text.indexOf('\n== 4.');
      report.text = idx >= 0 ? `${report.text.slice(0, idx)}${section}${report.text.slice(idx)}` : `${report.text}${section}`;
      if (hdr.code !== 0) report.exit = 1;
    }
  } catch (err) {
    report.error = (err as Error).message;
  }
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${reportComment(report)}\n`);
  output('report', join(dir, 'report.json'));
}

async function toolCheck(tool: ExternalTool, version: string): Promise<void> {
  const dir = join(process.env.RUNNER_TEMP || tmpdir(), `tool-check-${tool}`);
  mkdirSync(dir, { recursive: true });
  const os = process.platform === 'linux' ? 'Linux' : process.platform === 'darwin' ? 'macOS' : process.platform;
  const system = `${os} (${process.arch})${process.env.ImageOS ? `, GitHub's ${process.env.ImageOS} runner` : ''}`;
  const checked = checkedToolVersion(tool);
  const report: ToolReport = { tool, version, checked, against: false, text: '', system };
  try {
    const bin = await obtainTool(tool, version, join(dir, 'new'));
    let checkedBin: string | undefined;
    try {
      checkedBin = await obtainTool(tool, checked, join(dir, 'checked'));
    } catch (err) {
      report.againstError = (err as Error).message;
    }
    const recorded = join(dir, 'checked.json');
    if (checkedBin) {
      console.log(`\n######## ${TOOL_CONTRACTS[tool].label} ${checked}, recorded here to compare with`);
      await cliCheck(['tool', tool, '--bin', checkedBin, '--record', recorded]);
      report.against = existsSync(recorded);
      if (!report.against) report.againstError = 'it could not be recorded here';
    }
    console.log(`\n######## ${TOOL_CONTRACTS[tool].label} ${version}`);
    const r = await cliCheck(['tool', tool, '--bin', bin, ...(report.against ? ['--against', recorded] : [])]);
    report.text = r.text;
    if (r.code !== null) report.exit = r.code;
  } catch (err) {
    report.error = (err as Error).message;
  }
  writeFileSync(join(dir, 'tool-report.json'), JSON.stringify(report, null, 2));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${toolReportComment(report)}\n`);
  output('report', join(dir, 'tool-report.json'));
}

/** Every JSON report file with `filename` in a folder and the folders in it (downloaded artifacts). */
function findJsonFiles<T>(dir: string, filename: string): T[] {
  const out: T[] = [];
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, e.name);
    if (e.isDirectory()) out.push(...findJsonFiles<T>(path, filename));
    else if (e.name === filename) out.push(JSON.parse(readFileSync(path, 'utf8')) as T);
  }
  return out;
}

const findReports = (dir: string) => findJsonFiles<Report>(dir, 'report.json');
const findToolReports = (dir: string) => findJsonFiles<ToolReport>(dir, 'tool-report.json');

async function allExternalToolRows(): Promise<{ tool: ExternalTool; latest?: string; status: string }[]> {
  const [cua, ollama, pinned] = await Promise.all([cuaRow(), ollamaRow(), allPinnedToolRows()]);
  return [
    { tool: 'cua', ...(cua.latest ? { latest: cua.latest } : {}), status: cua.status },
    { tool: 'ollama', ...(ollama.latest ? { latest: ollama.latest } : {}), status: ollama.status },
    ...pinned.map((r) => ({ tool: r.tool as ExternalTool, ...(r.latest ? { latest: r.latest } : {}), status: r.status })),
  ];
}

async function main(argv: string[]): Promise<void> {
  const [command, a, b] = argv;
  if (command === 'matrix') {
    const rows = await versionRows(PROVIDERS);
    const pr = process.env.GITHUB_EVENT_NAME === 'pull_request';
    const issues = pr
      ? ('pull_request' as const)
      : (JSON.parse(
          await runGh([
            'issue',
            'list',
            '--label',
            'cli-check',
            '--state',
            'open',
            '--json',
            'number,title,body,comments',
            '--limit',
            '200',
          ]),
        ) as IssueWithComments[]);
    const matrix = ciMatrix(rows, issues, pr ? [] : readSeen(process.env.CLI_CHECK_SEEN));
    const macMatrix = macosMatrix(matrix);
    const extRows = await allExternalToolRows();
    const tMatrix = ciToolMatrix(extRows, issues);
    console.log(matrix.length ? matrix.map((m) => `${m.cli} ${m.version}`).join('\n') : 'Nothing new to check.');
    if (tMatrix.length) console.log(`External tools to probe: ${tMatrix.map((m) => `${m.tool} ${m.version}`).join(', ')}`);
    output('matrix', JSON.stringify(matrix));
    output('count', String(matrix.length));
    output('macos_matrix', JSON.stringify(macMatrix));
    output('macos_count', String(macMatrix.length));
    output('tool_matrix', JSON.stringify(tMatrix));
    output('tool_count', String(tMatrix.length));
  } else if (command === 'seen-run') {
    const raw = readFileSync(0, 'utf8').trim();
    if (!raw) return;
    try {
      const id = previousSeenRun(JSON.parse(raw));
      if (id !== undefined) console.log(String(id));
    } catch {
      // Not a run list: the next day checks again, as a missing artifact does.
    }
  } else if (command === 'check' && a && b && (PROVIDERS as readonly string[]).includes(a)) {
    await check(a as Provider, b);
  } else if (command === 'tool-check' && a && b && isExternalTool(a)) {
    await toolCheck(a, b);
  } else if (command === 'report' && a) {
    const { lines, seen } = await postReports(findReports(a), runGh, readSeen(process.env.CLI_CHECK_SEEN));
    for (const line of lines) console.log(line);
    const toolLines = await postToolReports(findToolReports(a), runGh);
    for (const line of toolLines) console.log(line);
    const out = process.env.CLI_CHECK_SEEN_OUT;
    if (out) {
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, seenText(seen));
    }
  } else {
    console.error(
      'Usage: npx tsx scripts/cli-check/ci.ts matrix | seen-run | check <cli> <version> | tool-check <tool> <version> | report <folder>',
    );
    process.exit(2);
  }
}

// Run as a script only: the tests import the functions above.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main(process.argv.slice(2));

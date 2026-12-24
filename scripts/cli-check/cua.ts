/**
 * Cua in layer 1 of `scripts/cli-check.ts` and the CLI versions workflow (`.github/workflows/cli-versions.yml`):
 * not an agent CLI but the program the computer tools start, which Settings installs at `CUA_VERSION` with
 * its archives' sizes and checksums (`src/server/computer/release.ts`), and never updates by itself. Layer 1
 * only: no other layer has scenarios for it (its computers need a VM or Docker), so an open issue does not
 * wait for a check to find a problem. The workflow opens one as soon as a newer release is out, quoting that
 * release's sizes and checksums. It updates the issue when a newer one comes out, and closes it once
 * `CUA_VERSION` caught up. One closed by hand is not opened again for the version it told of, only for a
 * newer one.
 *
 * Its newest version is read where Cua's own installer reads it (`scripts/install/install.sh` in trycua/cua):
 * the manifest of its rolling `cua-install-latest` release, whose `versions.cli` is the newest command-line
 * tool, listed with its archives. Every value of it that goes into an issue is checked first: a version of
 * numbers, the six archives' names, sizes and SHA-256 as Cua writes them.
 */
import { CUA_SIZES, CUA_SUMS, CUA_TARGETS, CUA_VERSION, type CuaTarget } from '../../src/server/computer/release';
import type { Gh } from './issues';
import { compareVersions, ISSUE_LABEL, type Fetch, type OpenIssue, type VersionStatus } from './versions';

/** Where Cua's installer reads its newest release: the rolling release's manifest. */
export const CUA_MANIFEST = 'https://github.com/trycua/cua/releases/download/cua-install-latest/release-artifacts.json';

/** One archive of the command-line tool, for one system. */
export interface CuaArchive {
  target: CuaTarget;
  size: number;
  sha256: string;
}

export interface CuaRow {
  /** The version Settings installs (`CUA_VERSION`). */
  checked: string;
  latest?: string;
  /** The newest version's archives, one for each system, when the manifest lists all six. */
  archives?: CuaArchive[];
  /** Why the newest could not be read. */
  error?: string;
  status: VersionStatus;
}

const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * The newest command-line tool a manifest names (`versions.cli`, a version of numbers only), with its six
 * archives when it lists each once, as Cua names them (`cua-cli-<version>-<target>.tar.gz`, `.zip` on
 * Windows), with a size and a SHA-256; undefined when it names no such version.
 */
export function readCuaManifest(body: string): { latest: string; archives?: CuaArchive[] } | undefined {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return undefined;
  }
  if (!j || typeof j !== 'object') return undefined;
  const m = j as { schema?: unknown; versions?: { cli?: unknown }; artifacts?: unknown };
  const latest = m.versions?.cli;
  if (m.schema !== 1 || typeof latest !== 'string' || !VERSION.test(latest)) return undefined;
  const found = new Map<CuaTarget, CuaArchive>();
  let twice = false;
  for (const a of Array.isArray(m.artifacts) ? m.artifacts : []) {
    if (!a || typeof a !== 'object') continue;
    const e = a as Record<string, unknown>;
    if (e.component !== 'cli' || e.version !== latest || !(CUA_TARGETS as readonly unknown[]).includes(e.platform)) continue;
    const target = e.platform as CuaTarget;
    const ext = target.startsWith('windows-') ? 'zip' : 'tar.gz';
    if (e.kind !== ext || e.name !== `cua-cli-${latest}-${target}.${ext}`) continue;
    if (typeof e.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(e.sha256)) continue;
    if (typeof e.size !== 'number' || !Number.isSafeInteger(e.size) || e.size <= 0) continue;
    if (found.has(target)) twice = true;
    found.set(target, { target, size: e.size, sha256: e.sha256 });
  }
  const archives = CUA_TARGETS.map((t) => found.get(t)).filter((a): a is CuaArchive => Boolean(a));
  return { latest, ...(archives.length === CUA_TARGETS.length && !twice ? { archives } : {}) };
}

/** Where the version Settings installs stands against the newest (numbers only: no build, no prerelease). */
export function cuaStatus(checked: string, latest: string | undefined): VersionStatus {
  if (!latest) return 'unknown';
  if (latest === checked) return 'current';
  return compareVersions(latest, checked) > 0 ? 'behind' : 'ahead';
}

/** Cua's row: the version Settings installs, and the newest Cua's installer would install. */
export async function cuaRow(fetchImpl: Fetch = fetch, checked = CUA_VERSION): Promise<CuaRow> {
  try {
    const res = await fetchImpl(CUA_MANIFEST, {
      headers: { 'user-agent': 'harness-relay-cli-check' },
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { checked, error: `${CUA_MANIFEST}: HTTP ${res.status}`, status: 'unknown' };
    const read = readCuaManifest(await res.text());
    if (!read) return { checked, error: `${CUA_MANIFEST}: no version in the answer`, status: 'unknown' };
    return { checked, latest: read.latest, ...(read.archives ? { archives: read.archives } : {}), status: cuaStatus(checked, read.latest) };
  } catch (err) {
    return { checked, error: `${CUA_MANIFEST}: ${(err as Error).message}`, status: 'unknown' };
  }
}

/** Cua's line under the CLIs' table. */
export function cuaLine(r: CuaRow): string {
  return `Cua (computer tools): installs ${r.checked}, newest ${r.latest ?? '?'}, ${r.error ? `unknown (${r.error})` : r.status}`;
}

// ---------------------------------------------------------------------------
// Its issue

/** What marks an issue as the workflow's for Cua, and the newest version it told of (apart from a CLI's). */
export function cuaMarker(latest: string): string {
  return `<!-- cli-check app=cua latest=${latest} -->`;
}

export function parseCuaMarker(body: string): string | undefined {
  return /<!-- cli-check app=cua latest=(\d+\.\d+\.\d+) -->/.exec(body)?.[1];
}

export function cuaIssueTitle(r: Pick<CuaRow, 'checked' | 'latest'>): string {
  return `Move Cua to ${r.latest} (Settings installs ${r.checked})`;
}

/** The new release's sizes and checksums as `release.ts` writes them, ready to paste. */
export function cuaTables(archives: readonly CuaArchive[]): string {
  const size = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, '_');
  return [
    'export const CUA_SIZES: Record<CuaTarget, number> = {',
    ...archives.map((a) => `  '${a.target}': ${size(a.size)},`),
    '};',
    'export const CUA_SUMS: Record<CuaTarget, string> = {',
    ...archives.map((a) => `  '${a.target}': '${a.sha256}',`),
    '};',
  ].join('\n');
}

export function cuaIssueBody(r: CuaRow): string {
  const unchanged = r.archives?.filter((a) => CUA_SIZES[a.target] === a.size && CUA_SUMS[a.target] === a.sha256).length ?? 0;
  return [
    `Cua ${r.latest} is out; Settings installs ${r.checked} (\`CUA_VERSION\` in \`src/server/computer/release.ts\`), and the copy it installed stays at that version until a Harness Relay with a newer one offers to update it.`,
    '',
    'The CLI versions workflow probes the new `cua` binary in Layer 2 (`scripts/cli-check.ts tool cua`, checking `--version`, `--help`, `sb`, and `mcp` flags without a VM) and posts the probe report here, while VM/Docker end-to-end tests stay manual. To move to it:',
    '',
    `1. Read Cua's release notes since ${r.checked} (the \`cua-sdk-v*\` releases of https://github.com/trycua/cua/releases) for what the computer tools use: \`cua mcp\`'s tools, the \`sb\` commands, the images and the Linux runtimes; raise \`CUA_MIN_VERSION\` when they come to need the new version.`,
    `2. In \`src/server/computer/release.ts\`, set \`CUA_VERSION\` to \`${r.latest}\`, and the sizes and checksums to the release's, checked against its \`checksums.txt\` (https://github.com/trycua/cua/releases/download/cua-sdk-v${r.latest}/checksums.txt).${r.archives ? " Cua's manifest lists them as:" : " Cua's manifest did not list all six archives: take them from the release."}`,
    ...(r.archives
      ? [
          '',
          '```ts',
          cuaTables(r.archives),
          '```',
          ...(unchanged ? ['', `(${unchanged} of them are the same as now: check that the release did change them.)`] : []),
        ]
      : []),
    '',
    "3. Try the computer tools with the new `cua` on macOS, Linux and Windows: a computer made, woken and deleted, the agents' tools and the panel, the desktop image's download, and Settings' Update over the version before.",
    `4. Change every other place that names ${r.checked} (\`git grep -nF '${r.checked}'\`): the user guide and the architecture's Computer section in both languages, the end-to-end tests' fake \`cua\` (\`e2e/fake-cli/fake-cua.cjs\`, \`e2e/support/fake-cli.ts\`, \`e2e/specs/computer.spec.ts\`, \`e2e/README.md\` and \`e2e/README.zh-TW.md\`) and the tests' stand-ins. \`test/computer.test.ts\` fails while the user guide or the fake names another version than \`CUA_VERSION\`.`,
    '',
    'The CLI versions workflow (`.github/workflows/cli-versions.yml`) says so here when a newer version comes out, and closes this issue once the version Settings installs is the newest. Closed by hand, it is opened again only for a newer version than it told of.',
    '',
    cuaMarker(r.latest!),
  ].join('\n');
}

export type CuaIssueAction =
  | { kind: 'create'; title: string; body: string }
  | { kind: 'update'; number: number; title: string; body: string; comment?: string }
  | { kind: 'close'; number: number; comment: string };

/** An issue with the label, open or closed (`gh issue list --state all`: `OPEN`, `CLOSED`; open without one). */
export interface LabelledIssue extends OpenIssue {
  state?: string;
}

/**
 * What the workflow does with Cua's issues (those with its marker): none read, nothing done; behind, one
 * opened, unless one told of this version or a newer one already (open, or closed by hand: the maintainers
 * chose to wait), or the open one updated when a newer version came out (with a comment) or the version
 * installed moved (without), a second open one closed; caught up (or past), each open one that told of a
 * version no newer than the one installed closed. A manifest that names an older version again than the
 * issue told of (a cache still serving the one before) changes nothing.
 */
export function planCuaIssue(r: CuaRow, issues: readonly LabelledIssue[]): CuaIssueAction[] {
  if (r.status === 'unknown' || !r.latest) return [];
  const isOpen = (i: LabelledIssue) => (i.state ?? 'OPEN').toUpperCase() === 'OPEN';
  const latest = r.latest;
  const closedFor = issues.some((i) => {
    const told = isOpen(i) ? undefined : parseCuaMarker(i.body);
    return told !== undefined && compareVersions(told, latest) >= 0;
  });
  const mine = issues
    .filter(isOpen)
    .map((issue) => ({ issue, told: parseCuaMarker(issue.body) }))
    .filter((x): x is { issue: OpenIssue; told: string } => x.told !== undefined)
    .sort((a, b) => a.issue.number - b.issue.number);
  if (r.status !== 'behind') {
    return mine
      .filter(({ told }) => compareVersions(r.checked, told) >= 0)
      .map(({ issue }) => ({
        kind: 'close' as const,
        number: issue.number,
        comment: `Settings installs Cua ${r.checked} now, the newest${r.status === 'ahead' ? ' or newer' : ''}.`,
      }));
  }
  const [first, ...extra] = mine;
  const actions: CuaIssueAction[] = [];
  const title = cuaIssueTitle(r);
  if (!first) {
    if (!closedFor) actions.push({ kind: 'create', title, body: cuaIssueBody(r) });
  } else {
    const order = compareVersions(r.latest, first.told);
    if (order > 0)
      actions.push({
        kind: 'update',
        number: first.issue.number,
        title,
        body: cuaIssueBody(r),
        comment: `Cua ${r.latest} is out now (this issue told of ${first.told}).`,
      });
    else if (order === 0 && first.issue.title !== title)
      actions.push({ kind: 'update', number: first.issue.number, title, body: cuaIssueBody(r) });
  }
  for (const { issue } of extra) actions.push({ kind: 'close', number: issue.number, comment: `Kept in #${first!.issue.number}.` });
  return actions;
}

export function describeCuaIssue(a: CuaIssueAction): string {
  if (a.kind === 'create') return `Opened an issue: ${a.title}`;
  if (a.kind === 'update') return `Updated #${a.number}: ${a.title}`;
  return `Closed #${a.number} (Cua)`;
}

/**
 * Keeps Cua's issue through gh (after `keepIssues()`, which makes the label), and says what it did, a line
 * each; `dryRun`: it reads the issues and changes nothing. Bodies and comments go on gh's stdin. The closed
 * ones are read too: one closed by hand is not opened again for its version.
 */
export async function keepCuaIssue(r: CuaRow, dryRun: boolean, gh: Gh): Promise<string[]> {
  const issues = JSON.parse(
    await gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', 'all', '--json', 'number,title,body,state', '--limit', '200']),
  ) as LabelledIssue[];
  const actions = planCuaIssue(r, issues);
  if (!dryRun)
    for (const a of actions) {
      if (a.kind === 'create') await gh(['issue', 'create', '--title', a.title, '--label', ISSUE_LABEL, '--body-file', '-'], a.body);
      else if (a.kind === 'update') {
        await gh(['issue', 'edit', String(a.number), '--title', a.title, '--body-file', '-'], a.body);
        if (a.comment) await gh(['issue', 'comment', String(a.number), '--body-file', '-'], a.comment);
      } else await gh(['issue', 'close', String(a.number), '--comment', a.comment]);
    }
  if (!actions.length) return ["Cua's issue: nothing to change."];
  return actions.map((a) => (dryRun ? `Would have: ${describeCuaIssue(a)}` : describeCuaIssue(a)));
}

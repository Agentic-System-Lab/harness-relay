/**
 * Ollama in layer 1 of `scripts/cli-check.ts` and the CLI versions workflow (`.github/workflows/cli-versions.yml`):
 * not an agent CLI but the local model server Settings installs in one click at `OLLAMA_VERSION` with its
 * pinned archives' sizes and SHA-256 checksums (`src/shared/toolVersions.ts` + `src/server/ollamaRelease.ts`), and never updates by itself.
 * Layer 1 only: no other layer has scenarios for it (its models need gigabytes of downloads and GPU/RAM),
 * so an open issue does not wait for a check to find a problem. The workflow opens one as soon as a newer
 * official Ollama release is out, quoting that release's sizes and SHA-256 checksums from its GitHub release
 * and `sha256sum.txt`. It updates the issue when a newer release comes out, and closes it once
 * `OLLAMA_VERSION` catches up. One closed by hand is not opened again for the version it told of, only for
 * a newer one.
 */
import { OLLAMA_ASSETS, OLLAMA_ASSET_TARGETS, OLLAMA_VERSION, type OllamaAssetTarget } from '../../src/server/ollamaRelease';
import type { LabelledIssue } from './cua';
import type { Gh } from './issues';
import { compareVersions, ISSUE_LABEL, type Fetch, type OpenIssue, type VersionStatus } from './versions';

/** Where Ollama publishes its latest official GitHub release. */
export const OLLAMA_LATEST_RELEASE = 'https://api.github.com/repos/ollama/ollama/releases/latest';

export interface OllamaArchiveInfo {
  target: OllamaAssetTarget;
  filename: string;
  archive: 'tgz' | 'tar.zst' | 'zip';
  size: number;
  sha256: string;
}

export interface OllamaRow {
  /** The version Settings installs (`OLLAMA_VERSION`, without leading `v`). */
  checked: string;
  latest?: string;
  /** The newest version's six archives, when the release lists all six with valid sizes and SHA-256 sums. */
  archives?: OllamaArchiveInfo[];
  /** Why the newest could not be read. */
  error?: string;
  status: VersionStatus;
}

const VERSION = /^\d+\.\d+\.\d+$/;
const SHA256_LINE = /^([0-9a-f]{64})\s+(?:\.\/|\*)?(\S+)$/i;

/** Parses Ollama's `sha256sum.txt` (`<hex>  ./<filename>` or `<hex>  <filename>`) into a filename -> sha256 map. */
export function parseOllamaChecksums(body: string): Map<string, string> {
  const sums = new Map<string, string>();
  const duplicates = new Set<string>();
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const m = SHA256_LINE.exec(line);
    if (!m) continue;
    const name = m[2]!;
    if (sums.has(name) || duplicates.has(name)) {
      sums.delete(name);
      duplicates.add(name);
    } else {
      sums.set(name, m[1]!.toLowerCase());
    }
  }
  return sums;
}

/**
 * Reads Ollama's GitHub `/releases/latest` JSON and optional `sha256sum.txt` body.
 * Returns `{ latest, archives }` when `tag_name` is `vX.Y.Z` (excluding prereleases/drafts);
 * `archives` is populated only when all six pinned targets are present once with valid sizes and checksums.
 */
export function readOllamaRelease(
  releaseBody: string,
  checksumsBody?: string,
): { latest: string; sha256Url?: string; archives?: OllamaArchiveInfo[] } | undefined {
  let j: unknown;
  try {
    j = JSON.parse(releaseBody);
  } catch {
    return undefined;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return undefined;
  const r = j as { tag_name?: unknown; prerelease?: unknown; draft?: unknown; assets?: unknown };
  if (r.prerelease === true || r.draft === true) return undefined;
  if (typeof r.tag_name !== 'string') return undefined;
  const latest = r.tag_name.replace(/^v/, '');
  if (!VERSION.test(latest)) return undefined;

  const assetSizes = new Map<string, number>();
  const duplicateAssets = new Set<string>();
  let sha256Url: string | undefined;
  for (const a of Array.isArray(r.assets) ? r.assets : []) {
    if (!a || typeof a !== 'object') continue;
    const e = a as { name?: unknown; size?: unknown; browser_download_url?: unknown };
    if (typeof e.name !== 'string') continue;
    if (e.name === 'sha256sum.txt' && typeof e.browser_download_url === 'string' && e.browser_download_url.startsWith('https://')) {
      sha256Url = e.browser_download_url;
    }
    if (typeof e.size === 'number' && Number.isSafeInteger(e.size) && e.size > 0) {
      if (assetSizes.has(e.name) || duplicateAssets.has(e.name)) {
        assetSizes.delete(e.name);
        duplicateAssets.add(e.name);
      } else {
        assetSizes.set(e.name, e.size);
      }
    }
  }

  let archives: OllamaArchiveInfo[] | undefined;
  if (checksumsBody) {
    const sums = parseOllamaChecksums(checksumsBody);
    const list: OllamaArchiveInfo[] = [];
    for (const target of OLLAMA_ASSET_TARGETS) {
      const spec = OLLAMA_ASSETS[target];
      const size = assetSizes.get(spec.filename);
      const sha256 = sums.get(spec.filename);
      if (size && sha256) {
        list.push({ target, filename: spec.filename, archive: spec.archive, size, sha256 });
      }
    }
    if (list.length === OLLAMA_ASSET_TARGETS.length) archives = list;
  }

  return { latest, ...(sha256Url ? { sha256Url } : {}), ...(archives ? { archives } : {}) };
}

/** Where the version Settings installs stands against the newest official Ollama release. */
export function ollamaStatus(checked: string, latest: string | undefined): VersionStatus {
  if (!latest) return 'unknown';
  if (latest === checked) return 'current';
  return compareVersions(latest, checked) > 0 ? 'behind' : 'ahead';
}

/** Ollama's row: the version Settings installs, and the newest official GitHub release. */
export async function ollamaRow(fetchImpl: Fetch = fetch, checked = OLLAMA_VERSION): Promise<OllamaRow> {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const headers: Record<string, string> = {
    'user-agent': 'harness-relay-cli-check',
    accept: 'application/vnd.github+json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  try {
    const res = await fetchImpl(OLLAMA_LATEST_RELEASE, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) return { checked, error: `${OLLAMA_LATEST_RELEASE}: HTTP ${res.status}`, status: 'unknown' };
    const releaseText = await res.text();
    const initial = readOllamaRelease(releaseText);
    if (!initial) return { checked, error: `${OLLAMA_LATEST_RELEASE}: no version in the answer`, status: 'unknown' };

    let checksumsText: string | undefined;
    const sumUrl = initial.sha256Url ?? `https://github.com/ollama/ollama/releases/download/v${initial.latest}/sha256sum.txt`;
    if (compareVersions(initial.latest, checked) > 0) {
      try {
        const sumRes = await fetchImpl(sumUrl, {
          headers: { 'user-agent': 'harness-relay-cli-check' },
          redirect: 'follow',
          signal: AbortSignal.timeout(20_000),
        });
        if (sumRes.ok) checksumsText = await sumRes.text();
      } catch {
        /* best-effort checksum fetch; issue still opens with a link to sha256sum.txt */
      }
    }
    const read = readOllamaRelease(releaseText, checksumsText) ?? initial;
    return {
      checked,
      latest: read.latest,
      ...(read.archives ? { archives: read.archives } : {}),
      status: ollamaStatus(checked, read.latest),
    };
  } catch (err) {
    return { checked, error: `${OLLAMA_LATEST_RELEASE}: ${(err as Error).message}`, status: 'unknown' };
  }
}

/** Ollama's line under the CLIs' table. */
export function ollamaLine(r: OllamaRow): string {
  return `Ollama (local models): installs ${r.checked}, newest ${r.latest ?? '?'}, ${r.error ? `unknown (${r.error})` : r.status}`;
}

// ---------------------------------------------------------------------------
// Its issue

/** What marks an issue as the workflow's for Ollama, and the newest version it told of (apart from a CLI's or Cua's). */
export function ollamaMarker(latest: string): string {
  return `<!-- cli-check app=ollama latest=${latest} -->`;
}

export function parseOllamaMarker(body: string): string | undefined {
  return /<!-- cli-check app=ollama latest=(\d+\.\d+\.\d+) -->/.exec(body)?.[1];
}

export function ollamaIssueTitle(r: Pick<OllamaRow, 'checked' | 'latest'>): string {
  return `Move Ollama to ${r.latest} (Settings installs ${r.checked})`;
}

/** The new release's archives, sizes and checksums as `src/server/ollamaRelease.ts` writes them, ready to paste. */
export function ollamaTables(archives: readonly OllamaArchiveInfo[]): string {
  const size = (n: number) => String(n).replace(/\B(?=(\d{3})+$)/g, '_');
  const key = (t: OllamaAssetTarget) => (t.includes('-') ? `'${t}'` : t);
  return [
    "export const OLLAMA_ASSETS: Record<OllamaAssetTarget, Omit<OllamaReleaseAsset, 'url'>> = {",
    ...archives.flatMap((a) => [
      `  ${key(a.target)}: {`,
      `    filename: '${a.filename}',`,
      `    archive: '${a.archive}',`,
      `    sha256: '${a.sha256}',`,
      `    size: ${size(a.size)},`,
      '  },',
    ]),
    '};',
  ].join('\n');
}

export function ollamaIssueBody(r: OllamaRow): string {
  const unchanged =
    r.archives?.filter((a) => OLLAMA_ASSETS[a.target].size === a.size && OLLAMA_ASSETS[a.target].sha256 === a.sha256).length ?? 0;
  return [
    `Ollama ${r.latest} is out; Settings installs ${r.checked} (\`OLLAMA_PINNED_VERSION\` in \`src/shared/toolVersions.ts\`, \`OLLAMA_ASSETS\` in \`src/server/ollamaRelease.ts\`), and the copy it installed stays at that version until Harness Relay moves forward.`,
    '',
    'The CLI versions workflow probes the new `ollama` binary in Layer 2 (`scripts/cli-check.ts tool ollama`, verifying `--version`, `--help`, and loopback `ollama serve` `/api/version`, `/api/tags`, `/api/ps`, `/v1/models` without downloading models) and posts the probe report here, while multi-GB model pull/GPU tests stay manual. To move to it:',
    '',
    `1. Read Ollama's release notes since v${r.checked} (https://github.com/ollama/ollama/releases/tag/v${r.latest}) for any changes to \`ollama serve\`, \`/api/version\`, \`/api/tags\`, \`/api/ps\`, \`/api/pull\`, \`/api/show\`, \`/api/generate\`, or its OpenAI-compatible \`/v1\` endpoints.`,
    `2. Set \`OLLAMA_PINNED_VERSION\` in \`src/shared/toolVersions.ts\` to \`${r.latest}\`, and update \`OLLAMA_ASSETS\` sizes and checksums in \`src/server/ollamaRelease.ts\` against \`sha256sum.txt\` (https://github.com/ollama/ollama/releases/download/v${r.latest}/sha256sum.txt).${r.archives ? ' The release lists them as:' : ' The release did not list all six archives with checksums: take them from the release.'}`,
    ...(r.archives
      ? [
          '',
          '```ts',
          ollamaTables(r.archives),
          '```',
          ...(unchanged ? ['', `(${unchanged} of them are the same as now: check that the release did change them.)`] : []),
        ]
      : []),
    '',
    '3. Verify one-click install, quick-connect with memory check and warm-up, multi-model connect/disconnect, and uninstall in Settings → Members → Model connections → Ollama (local), and run `npm test`, `npm run bend:check`, and `npx playwright test e2e/specs/ollama.spec.ts`.',
    `4. Update any other references to ${r.checked} (\`git grep -nF '${r.checked}'\`) across docs and tests.`,
    '',
    'The CLI versions workflow (`.github/workflows/cli-versions.yml`) updates this issue when a newer version comes out, and closes it once `OLLAMA_VERSION` catches up. Closed by hand, it is opened again only for a newer version than it told of.',
    '',
    ollamaMarker(r.latest!),
  ].join('\n');
}

export type OllamaIssueAction =
  | { kind: 'create'; title: string; body: string }
  | { kind: 'update'; number: number; title: string; body: string; comment?: string }
  | { kind: 'close'; number: number; comment: string };

/**
 * Plans what the workflow does with Ollama's issues (those carrying `ollamaMarker`), following the
 * exact same idempotent rules as `planCuaIssue()`.
 */
export function planOllamaIssue(r: OllamaRow, issues: readonly LabelledIssue[]): OllamaIssueAction[] {
  if (r.status === 'unknown' || !r.latest) return [];
  const isOpen = (i: LabelledIssue) => (i.state ?? 'OPEN').toUpperCase() === 'OPEN';
  const latest = r.latest;
  const closedFor = issues.some((i) => {
    const told = isOpen(i) ? undefined : parseOllamaMarker(i.body);
    return told !== undefined && compareVersions(told, latest) >= 0;
  });
  const mine = issues
    .filter(isOpen)
    .map((issue) => ({ issue, told: parseOllamaMarker(issue.body) }))
    .filter((x): x is { issue: OpenIssue; told: string } => x.told !== undefined)
    .sort((a, b) => a.issue.number - b.issue.number);
  if (r.status !== 'behind') {
    return mine
      .filter(({ told }) => compareVersions(r.checked, told) >= 0)
      .map(({ issue }) => ({
        kind: 'close' as const,
        number: issue.number,
        comment: `Settings installs Ollama ${r.checked} now, the newest${r.status === 'ahead' ? ' or newer' : ''}.`,
      }));
  }
  const [first, ...extra] = mine;
  const actions: OllamaIssueAction[] = [];
  const title = ollamaIssueTitle(r);
  if (!first) {
    if (!closedFor) actions.push({ kind: 'create', title, body: ollamaIssueBody(r) });
  } else {
    const order = compareVersions(r.latest, first.told);
    if (order > 0)
      actions.push({
        kind: 'update',
        number: first.issue.number,
        title,
        body: ollamaIssueBody(r),
        comment: `Ollama ${r.latest} is out now (this issue told of ${first.told}).`,
      });
    else if (order === 0 && first.issue.title !== title)
      actions.push({ kind: 'update', number: first.issue.number, title, body: ollamaIssueBody(r) });
  }
  for (const { issue } of extra) actions.push({ kind: 'close', number: issue.number, comment: `Kept in #${first!.issue.number}.` });
  return actions;
}

export function describeOllamaIssue(a: OllamaIssueAction): string {
  if (a.kind === 'create') return `Opened an issue: ${a.title}`;
  if (a.kind === 'update') return `Updated #${a.number}: ${a.title}`;
  return `Closed #${a.number} (Ollama)`;
}

/** Keeps Ollama's issue through `gh` (after `keepIssues()` ensures the label exists). */
export async function keepOllamaIssue(r: OllamaRow, dryRun: boolean, gh: Gh): Promise<string[]> {
  const issues = JSON.parse(
    await gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', 'all', '--json', 'number,title,body,state', '--limit', '200']),
  ) as LabelledIssue[];
  const actions = planOllamaIssue(r, issues);
  if (!dryRun)
    for (const a of actions) {
      if (a.kind === 'create') await gh(['issue', 'create', '--title', a.title, '--label', ISSUE_LABEL, '--body-file', '-'], a.body);
      else if (a.kind === 'update') {
        await gh(['issue', 'edit', String(a.number), '--title', a.title, '--body-file', '-'], a.body);
        if (a.comment) await gh(['issue', 'comment', String(a.number), '--body-file', '-'], a.comment);
      } else await gh(['issue', 'close', String(a.number), '--comment', a.comment]);
    }
  if (!actions.length) return ["Ollama's issue: nothing to change."];
  return actions.map((a) => (dryRun ? `Would have: ${describeOllamaIssue(a)}` : describeOllamaIssue(a)));
}

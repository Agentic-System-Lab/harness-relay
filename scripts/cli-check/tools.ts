/**
 * Non-agent pinned external binaries in layer 1 of `scripts/cli-check.ts` and the CLI versions
 * workflow (`.github/workflows/cli-versions.yml`): `whisper.cpp`, `sherpa-onnx`, `ollaya`,
 * GitHub CLI (`gh`) and PowerShell (`pwsh`). Cua (`cua.ts`) and Ollama (`ollama.ts`) keep their
 * own richer checksum-table modules; this module tracks the remaining five with the same idempotent
 * GitHub issue lifecycle (`<!-- cli-check app=<tool> latest=<version> -->`).
 */
import {
  GITHUB_CLI_VERSION,
  OLLAYA_PINNED_TAG,
  POWERSHELL_VERSION,
  SHERPA_RELEASE_TAG,
  WHISPER_ENGINE_TAG,
} from '../../src/shared/toolVersions';
import { escapeRegExp } from '../../src/shared/search';
import type { LabelledIssue } from './cua';
import type { Gh } from './issues';
import { compareVersions, ISSUE_LABEL, type Fetch, type OpenIssue, type VersionStatus } from './versions';

export const PINNED_TOOLS = ['whisper', 'sherpa', 'ollaya', 'gh', 'pwsh'] as const;
export type PinnedTool = (typeof PINNED_TOOLS)[number];

/** Every external non-agent binary tracked by `scripts/cli-check.ts` (layer 1 + layer 2 probes). */
export const EXTERNAL_TOOLS = ['cua', 'ollama', ...PINNED_TOOLS] as const;
export type ExternalTool = (typeof EXTERNAL_TOOLS)[number];

export interface PinnedToolSpec {
  id: PinnedTool;
  label: string;
  purpose: string;
  repo: string;
  /** How `checked` is stored in source (`b5454`, `v2.0.3`, `2.105.0`, …). */
  checked: string;
  /** Source file naming the pinned version. */
  sourceFile: string;
  /** Tag format: `'build'` (`bNNNN`) or `'semver'` (`vX.Y.Z` / `X.Y.Z`). */
  tagKind: 'build' | 'semver';
  /** List recent releases (`releases?per_page=30`) instead of `releases/latest` (for repos that publish non-semver tags like `nightly` or model archives). */
  listReleases?: boolean;
  /** Release notes / upgrade guidance printed in the opened issue. */
  upgradeChecklist: (latest: string, checked: string) => string[];
}

export const PINNED_TOOL_SPECS: Record<PinnedTool, PinnedToolSpec> = {
  whisper: {
    id: 'whisper',
    label: 'whisper.cpp',
    purpose: 'local voice transcription',
    repo: 'ggml-org/whisper.cpp',
    checked: WHISPER_ENGINE_TAG,
    sourceFile: 'src/shared/toolVersions.ts (WHISPER_ENGINE_TAG) & src/server/voice.ts (ENGINE_BUILDS)',
    tagKind: 'build',
    upgradeChecklist: (latest, checked) => [
      `1. Read whisper.cpp's release notes since \`${checked}\` (https://github.com/ggml-org/whisper.cpp/releases/tag/${latest}) for changes to \`whisper-server\` flags (\`--model\`, \`--host\`, \`--port\`, \`--request-path\`, \`--public\`, \`--threads\`, \`--no-timestamps\`, \`--suppress-nst\`) or \`/inference\` response format.`,
      `2. Build/verify macOS arm64 Metal binary via \`.github/workflows/whisper-macos.yml\` for \`${latest}\`, and update \`WHISPER_ENGINE_TAG\` in \`src/shared/toolVersions.ts\` and \`ENGINE_BUILDS\` sizes/SHA-256 checksums in \`src/server/voice.ts\`.`,
      `3. Run \`npx tsx scripts/cli-check.ts tool whisper --bin <path>\`, \`npx vitest test/voice.test.ts\`, and \`npx playwright test e2e/specs/voice.spec.ts\`.`,
    ],
  },
  sherpa: {
    id: 'sherpa',
    label: 'sherpa-onnx',
    purpose: 'meeting speaker diarization & local neural voice output (TTS)',
    repo: 'k2-fsa/sherpa-onnx',
    checked: SHERPA_RELEASE_TAG,
    sourceFile:
      'src/shared/toolVersions.ts (SHERPA_RELEASE_TAG), src/server/diarization.ts (SHERPA_BUILDS), src/server/tts.ts (TTS_SHERPA_BUILDS & TTS_SHERPA_CUDA_BUILDS) & src/server/ttsWorker.ts (TTS_WORKER_SCRIPT C ABI)',
    tagKind: 'semver',
    listReleases: true,
    upgradeChecklist: (latest, checked) => [
      `1. Read sherpa-onnx's release notes since \`${checked}\` (https://github.com/k2-fsa/sherpa-onnx/releases/tag/${latest}) for changes to \`sherpa-onnx-offline-speaker-diarization\` flags/output format, \`sherpa-onnx-offline-tts\` Kokoro flags (\`--kokoro-model\`, \`--kokoro-voices\`, \`--kokoro-tokens\`, \`--kokoro-lexicon\`, \`--tts-rule-fsts\`, \`--kokoro-length-scale\`, \`--num-threads\`, \`--sid\`, \`--output-filename\`), and \`include/sherpa-onnx/c-api/c-api.h\` \`SherpaOnnxOfflineTts*\` / \`SherpaOnnxGenerationConfig\` struct layouts mirrored in \`src/server/ttsWorker.ts\`.`,
      `2. Update \`SHERPA_RELEASE_TAG\` in \`src/shared/toolVersions.ts\`, \`SHERPA_BUILDS\` in \`src/server/diarization.ts\`, \`TTS_SHERPA_BUILDS\` and \`TTS_SHERPA_CUDA_BUILDS\` in \`src/server/tts.ts\` (archive names, sizes, and SHA-256 checksums for all platforms), and re-verify \`TTS_WORKER_SCRIPT\` ctypes structs in \`src/server/ttsWorker.ts\` against the new \`c-api.h\`.`,
      `3. Run \`npx tsx scripts/cli-check.ts tool sherpa --bin <path>\`, \`npx vitest test/diarization.test.ts\`, and \`npx vitest test/tts.test.ts\`.`,
    ],
  },
  ollaya: {
    id: 'ollaya',
    label: 'ollaya',
    purpose: 'System 1 decision model runtime',
    repo: 'ollaya-dev/ollaya',
    checked: OLLAYA_PINNED_TAG,
    sourceFile: 'src/shared/toolVersions.ts (OLLAYA_PINNED_TAG) & src/server/decisionSetup.ts',
    tagKind: 'semver',
    upgradeChecklist: (latest, checked) => [
      `1. Read ollaya's release notes since \`${checked}\` (https://github.com/ollaya-dev/ollaya/releases/tag/${latest}) for changes to \`ollaya serve\`, archive layout (\`bin/ollaya\` + GPU overlay), or \`/api/version\` / OpenAI-compatible endpoints.`,
      `2. Update \`OLLAYA_PINNED_TAG\` in \`src/shared/toolVersions.ts\` and \`OLLAYA_ARCHIVE_SUMS\` SHA-256 digests and sizes in \`src/server/decisionSetup.ts\`.`,
      `3. Run \`npx tsx scripts/cli-check.ts tool ollaya --bin <path>\` and \`npx vitest test/decision-model.test.ts\`.`,
    ],
  },
  gh: {
    id: 'gh',
    label: 'GitHub CLI (gh)',
    purpose: 'GitHub connector and conversation sharing',
    repo: 'cli/cli',
    checked: GITHUB_CLI_VERSION,
    sourceFile: 'src/shared/toolVersions.ts (GITHUB_CLI_VERSION) & src/server/githubInstall.ts (SUMS)',
    tagKind: 'semver',
    upgradeChecklist: (latest, checked) => [
      `1. Read GitHub CLI's release notes since \`v${checked}\` (https://github.com/cli/cli/releases/tag/v${latest}) for changes to \`gh --version\`, \`gh auth\`, \`gh api\`, or \`gh gist\`.`,
      `2. Update \`GITHUB_CLI_VERSION\` in \`src/shared/toolVersions.ts\` and \`SUMS\` in \`src/server/githubInstall.ts\` from \`gh_${latest}_checksums.txt\`.`,
      `3. Run \`npx tsx scripts/cli-check.ts tool gh --bin <path>\`, \`npx vitest test/github-install.test.ts\`, and \`npx vitest test/share.test.ts\`.`,
    ],
  },
  pwsh: {
    id: 'pwsh',
    label: 'PowerShell (pwsh)',
    purpose: 'Microsoft Teams connector runtime',
    repo: 'PowerShell/PowerShell',
    checked: POWERSHELL_VERSION,
    sourceFile: 'src/shared/toolVersions.ts (POWERSHELL_VERSION) & src/server/connectors/teamsRuntime.ts (SUMS)',
    tagKind: 'semver',
    upgradeChecklist: (latest, checked) => [
      `1. Read PowerShell's release notes since \`v${checked}\` (https://github.com/PowerShell/PowerShell/releases/tag/v${latest}) for breaking changes affecting \`-NoProfile -NonInteractive\` execution or Microsoft.Graph modules.`,
      `2. Update \`POWERSHELL_VERSION\` in \`src/shared/toolVersions.ts\` and \`SUMS\` in \`src/server/connectors/teamsRuntime.ts\`.`,
      `3. Run \`npx tsx scripts/cli-check.ts tool pwsh --bin <path>\`, \`npx vitest test/teams-runtime.test.ts\`, and \`npx vitest test/teams-graph.test.ts\`.`,
    ],
  },
};

export interface PinnedToolRow {
  tool: PinnedTool;
  checked: string;
  latest?: string;
  error?: string;
  status: VersionStatus;
}

const BUILD_TAG = /^b(\d+)$/;
const SEMVER_TAG = /^v?(\d+\.\d+\.\d+)$/;

/** Compares two tool tags (`b5454` vs `b5500`, or `v2.0.3` / `2.105.0`). */
export function compareToolVersions(kind: 'build' | 'semver', a: string, b: string): number {
  if (kind === 'build') {
    const ma = BUILD_TAG.exec(a);
    const mb = BUILD_TAG.exec(b);
    if (ma && mb) return Number(ma[1]) - Number(mb[1]);
  }
  return compareVersions(a.replace(/^v/, ''), b.replace(/^v/, ''));
}

/** Extracts the normalized tag/version from a GitHub release object (or list of releases for `build` tags). */
export function readPinnedRelease(tool: PinnedTool, body: string): string | undefined {
  const spec = PINNED_TOOL_SPECS[tool];
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return undefined;
  }
  const acceptTag = (raw: unknown): string | undefined => {
    if (typeof raw !== 'string') return undefined;
    if (spec.tagKind === 'build') return BUILD_TAG.test(raw) ? raw : undefined;
    const m = SEMVER_TAG.exec(raw);
    if (!m) return undefined;
    return spec.checked.startsWith('v') ? `v${m[1]}` : m[1];
  };
  if (Array.isArray(parsed)) {
    const matches: string[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const r = item as { tag_name?: unknown; prerelease?: unknown; draft?: unknown; assets?: unknown };
      if (r.draft === true) continue;
      // whisper.cpp publishes its binary `bNNNN` builds as `prerelease: true` (while `v1.x.y` releases have no binary assets).
      if (spec.tagKind !== 'build' && r.prerelease === true) continue;
      if ((spec.tagKind === 'build' || spec.listReleases) && Array.isArray(r.assets) && r.assets.length === 0) continue;
      const tag = acceptTag(r.tag_name);
      if (tag) matches.push(tag);
    }
    matches.sort((a, b) => compareToolVersions(spec.tagKind, b, a));
    return matches[0];
  }
  if (!parsed || typeof parsed !== 'object') return undefined;
  const r = parsed as { tag_name?: unknown; prerelease?: unknown; draft?: unknown; assets?: unknown };
  if (r.draft === true) return undefined;
  if (spec.tagKind !== 'build' && r.prerelease === true) return undefined;
  if ((spec.tagKind === 'build' || spec.listReleases) && Array.isArray(r.assets) && r.assets.length === 0) return undefined;
  return acceptTag(r.tag_name);
}

export function pinnedToolStatus(tool: PinnedTool, checked: string, latest: string | undefined): VersionStatus {
  if (!latest) return 'unknown';
  if (latest === checked) return 'current';
  const cmp = compareToolVersions(PINNED_TOOL_SPECS[tool].tagKind, latest, checked);
  return cmp > 0 ? 'behind' : cmp < 0 ? 'ahead' : 'current';
}

export function pinnedToolApiUrl(tool: PinnedTool): string {
  const spec = PINNED_TOOL_SPECS[tool];
  // whisper.cpp mixes `v1.x.y` and `bNNNN` tags, and sherpa-onnx publishes `nightly` / `*-models` tags ahead of `vX.Y.Z`:
  // list recent releases so matching release tags are always found.
  return spec.tagKind === 'build' || spec.listReleases
    ? `https://api.github.com/repos/${spec.repo}/releases?per_page=30`
    : `https://api.github.com/repos/${spec.repo}/releases/latest`;
}

export async function pinnedToolRow(
  tool: PinnedTool,
  fetchImpl: Fetch = fetch,
  checked = PINNED_TOOL_SPECS[tool].checked,
): Promise<PinnedToolRow> {
  const url = pinnedToolApiUrl(tool);
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  const headers: Record<string, string> = {
    'user-agent': 'harness-relay-cli-check',
    accept: 'application/vnd.github+json',
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  try {
    const res = await fetchImpl(url, { headers, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return { tool, checked, error: `${url}: HTTP ${res.status}`, status: 'unknown' };
    const latest = readPinnedRelease(tool, await res.text());
    if (!latest) return { tool, checked, error: `${url}: no matching release tag in the answer`, status: 'unknown' };
    return { tool, checked, latest, status: pinnedToolStatus(tool, checked, latest) };
  } catch (err) {
    return { tool, checked, error: `${url}: ${(err as Error).message}`, status: 'unknown' };
  }
}

export async function allPinnedToolRows(fetchImpl: Fetch = fetch): Promise<PinnedToolRow[]> {
  return Promise.all(PINNED_TOOLS.map((t) => pinnedToolRow(t, fetchImpl)));
}

export function pinnedToolLine(r: PinnedToolRow): string {
  const spec = PINNED_TOOL_SPECS[r.tool];
  return `${spec.label} (${spec.purpose}): installs ${r.checked}, newest ${r.latest ?? '?'}, ${r.error ? `unknown (${r.error})` : r.status}`;
}

// ---------------------------------------------------------------------------
// Idempotent issue lifecycle (same rules as cua.ts and ollama.ts)

export function toolMarker(tool: PinnedTool, latest: string): string {
  return `<!-- cli-check app=${tool} latest=${latest} -->`;
}

export function parseToolMarker(body: string, tool: PinnedTool): string | undefined {
  const m = new RegExp(`<!-- cli-check app=${escapeRegExp(tool)} latest=([A-Za-z0-9._-]+) -->`).exec(body);
  return m?.[1];
}

export function toolIssueTitle(r: Pick<PinnedToolRow, 'tool' | 'checked' | 'latest'>): string {
  return `Move ${PINNED_TOOL_SPECS[r.tool].label} to ${r.latest} (installs ${r.checked})`;
}

export function toolIssueBody(r: PinnedToolRow): string {
  const spec = PINNED_TOOL_SPECS[r.tool];
  return [
    `${spec.label} \`${r.latest}\` is out; Harness Relay currently pins \`${r.checked}\` in \`${spec.sourceFile}\`.`,
    '',
    'To move forward safely:',
    '',
    ...spec.upgradeChecklist(r.latest!, r.checked),
    '',
    'The CLI versions workflow (`.github/workflows/cli-versions.yml`) posts automated layer 2 binary probe results here when available, updates this issue if a newer release appears, and closes it once the pinned version catches up. Closed by hand, it is opened again only for a newer version than it told of.',
    '',
    toolMarker(r.tool, r.latest!),
  ].join('\n');
}

export type ToolIssueAction =
  | { kind: 'create'; title: string; body: string }
  | { kind: 'update'; number: number; title: string; body: string; comment?: string }
  | { kind: 'close'; number: number; comment: string };

export function planToolIssue(r: PinnedToolRow, issues: readonly LabelledIssue[]): ToolIssueAction[] {
  if (r.status === 'unknown' || !r.latest) return [];
  const spec = PINNED_TOOL_SPECS[r.tool];
  const isOpen = (i: LabelledIssue) => (i.state ?? 'OPEN').toUpperCase() === 'OPEN';
  const latest = r.latest;
  const closedFor = issues.some((i) => {
    const told = isOpen(i) ? undefined : parseToolMarker(i.body, r.tool);
    return told !== undefined && compareToolVersions(spec.tagKind, told, latest) >= 0;
  });
  const mine = issues
    .filter(isOpen)
    .map((issue) => ({ issue, told: parseToolMarker(issue.body, r.tool) }))
    .filter((x): x is { issue: OpenIssue; told: string } => x.told !== undefined)
    .sort((a, b) => a.issue.number - b.issue.number);
  if (r.status !== 'behind') {
    return mine
      .filter(({ told }) => compareToolVersions(spec.tagKind, r.checked, told) >= 0)
      .map(({ issue }) => ({
        kind: 'close' as const,
        number: issue.number,
        comment: `Harness Relay pins ${spec.label} ${r.checked} now, the newest${r.status === 'ahead' ? ' or newer' : ''}.`,
      }));
  }
  const [first, ...extra] = mine;
  const actions: ToolIssueAction[] = [];
  const title = toolIssueTitle(r);
  if (!first) {
    if (!closedFor) actions.push({ kind: 'create', title, body: toolIssueBody(r) });
  } else {
    const order = compareToolVersions(spec.tagKind, r.latest, first.told);
    if (order > 0)
      actions.push({
        kind: 'update',
        number: first.issue.number,
        title,
        body: toolIssueBody(r),
        comment: `${spec.label} ${r.latest} is out now (this issue told of ${first.told}).`,
      });
    else if (order === 0 && first.issue.title !== title)
      actions.push({ kind: 'update', number: first.issue.number, title, body: toolIssueBody(r) });
  }
  for (const { issue } of extra) actions.push({ kind: 'close', number: issue.number, comment: `Kept in #${first!.issue.number}.` });
  return actions;
}

export function describeToolIssue(tool: PinnedTool, a: ToolIssueAction): string {
  if (a.kind === 'create') return `Opened an issue: ${a.title}`;
  if (a.kind === 'update') return `Updated #${a.number}: ${a.title}`;
  return `Closed #${a.number} (${PINNED_TOOL_SPECS[tool].label})`;
}

export async function keepToolIssue(r: PinnedToolRow, dryRun: boolean, gh: Gh): Promise<string[]> {
  const issues = JSON.parse(
    await gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', 'all', '--json', 'number,title,body,state', '--limit', '200']),
  ) as LabelledIssue[];
  const actions = planToolIssue(r, issues);
  if (!dryRun)
    for (const a of actions) {
      if (a.kind === 'create') await gh(['issue', 'create', '--title', a.title, '--label', ISSUE_LABEL, '--body-file', '-'], a.body);
      else if (a.kind === 'update') {
        await gh(['issue', 'edit', String(a.number), '--title', a.title, '--body-file', '-'], a.body);
        if (a.comment) await gh(['issue', 'comment', String(a.number), '--body-file', '-'], a.comment);
      } else await gh(['issue', 'close', String(a.number), '--comment', a.comment]);
    }
  if (!actions.length) return [`${PINNED_TOOL_SPECS[r.tool].label}'s issue: nothing to change.`];
  return actions.map((a) => (dryRun ? `Would have: ${describeToolIssue(r.tool, a)}` : describeToolIssue(r.tool, a)));
}

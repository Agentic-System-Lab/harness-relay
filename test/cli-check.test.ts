import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  NOTES_SOURCES,
  notesFromMarkdown,
  notesFromReleases,
  notesFromText,
  pickLines,
  releaseNotes,
} from '../scripts/cli-check/changelog';
import { parseArgs } from '../scripts/cli-check/args';
import { cloudVar, envKeysOf, keptByOpenAgents, piEnvKeysFile } from '../scripts/cli-check/envKeys';
import {
  SEEN_POLICY,
  MACOS_CHECK_CLIS,
  ciMatrix,
  ciToolMatrix,
  commentIsWorthy,
  fenced,
  findToolIssue,
  hasReadableNotes,
  macosMatrix,
  parseReportMarker,
  postReports,
  postToolReports,
  previousSeenRun,
  readSeen,
  reportComment,
  reportIsWorthy,
  reportMarker,
  seenText,
  toolReportComment,
  toolReportMarker,
  triageReport,
  type Report,
  type ToolReport,
} from '../scripts/cli-check/ci';
import {
  PINNED_TOOLS,
  PINNED_TOOL_SPECS,
  compareToolVersions,
  keepToolIssue,
  parseToolMarker,
  pinnedToolApiUrl,
  pinnedToolLine,
  pinnedToolRow,
  pinnedToolStatus,
  planToolIssue,
  readPinnedRelease,
  toolIssueBody,
  toolIssueTitle,
  toolMarker,
  type PinnedToolRow,
} from '../scripts/cli-check/tools';
import {
  SHERPA_TTS_REQUIRED_FLAGS,
  TOOL_CONTRACTS,
  checkedToolVersion,
  evaluateSherpaTtsContract,
  evaluateToolContract,
  formatToolProbeReport,
  obtainTool,
  probeExternalTool,
  probeOllamaServer,
  readRecordedTool,
  toolArtifactFor,
  toolFlagsOf,
} from '../scripts/cli-check/toolProbe';
import { MUSE_BUILDS, artifactFor, manifestDownload, obtain, thisSystem } from '../scripts/cli-check/obtain';
import { jobsIn } from './workflow-steps';
import {
  CUA_MANIFEST,
  cuaIssueBody,
  cuaIssueTitle,
  cuaLine,
  cuaMarker,
  cuaRow,
  cuaStatus,
  cuaTables,
  keepCuaIssue,
  parseCuaMarker,
  planCuaIssue,
  readCuaManifest,
  type CuaRow,
} from '../scripts/cli-check/cua';
import { keepIssues, runGh } from '../scripts/cli-check/issues';
import { CUA_SIZES, CUA_SUMS, CUA_TARGETS, CUA_VERSION } from '../src/server/computer/release';
import {
  OLLAMA_LATEST_RELEASE,
  keepOllamaIssue,
  ollamaIssueBody,
  ollamaIssueTitle,
  ollamaLine,
  ollamaMarker,
  ollamaRow,
  ollamaStatus,
  ollamaTables,
  parseOllamaChecksums,
  parseOllamaMarker,
  planOllamaIssue,
  readOllamaRelease,
  type OllamaRow,
} from '../scripts/cli-check/ollama';
import { OLLAMA_ASSETS, OLLAMA_ASSET_TARGETS, OLLAMA_VERSION } from '../src/server/ollama';
import { LIVE_CLOUD_CLIS, LIVE_ENDPOINT_CLIS, NO_SHAPES, SHAPES_DIR, liveCommands, verdict } from '../scripts/cli-check/layers';
import {
  MUSE_MODEL,
  callsOf,
  decide,
  marker,
  scenarioOf,
  shellArgs,
  shellTool,
  startModel,
  toolsOf,
  type ScriptedModel,
  writeCall,
} from '../scripts/cli-check/model';
import { HELP_ARGS } from '../scripts/cli-check/probe';
import { NO_RUN, SCENARIOS, guardsShell, guardsTool, type Check, type Ctx, type Outcome } from '../scripts/cli-check/scenarios';
import { KEPT, cliEnv, makeScratch } from '../scripts/cli-check/scratch';
import {
  describeDiff,
  diffShapes,
  flagsIn,
  flagsOf,
  kindsOf,
  memoryRecorder,
  messagesOf,
  pathsOf,
  sameShape,
  shapeOf,
  type Shape,
} from '../scripts/cli-check/shape';
import {
  ISSUE_LABEL,
  VERSION_SOURCES,
  compareVersions,
  fetchLatest,
  githubRepo,
  issueBody,
  issueMarker,
  issueTitle,
  latestFrom,
  normalizeVersion,
  npmName,
  parseMarker,
  planIssues,
  sourceUrl,
  versionCore,
  versionStatus,
  versionTable,
  type VersionRow,
} from '../scripts/cli-check/versions';
import { CLI_RECIPES } from '../src/server/cliInstall';
import { CHECKED_VERSIONS } from '../src/shared/cliVersions';
import { PROVIDERS, isOpenProvider, type BuiltinProvider as Provider } from '../src/shared/types';

const root = join(import.meta.dirname, '..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');

/** A fetch that answers each address from a table, and keeps what it was asked. */
function fakeFetch(answers: Record<string, { status?: number; body: string }>) {
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const f = async (url: string, init?: RequestInit) => {
    asked.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
    const a = answers[url];
    return new Response(a?.body ?? 'not here', { status: a ? (a.status ?? 200) : 404 });
  };
  return { f, asked };
}

/** A version `n` past the one `p` was checked with (its last number moved on): newer, whatever CHECKED_VERSIONS says. */
const past = (p: Provider, n = 1) => {
  const parts = CHECKED_VERSIONS[p].split('.');
  parts[parts.length - 1] = String(Number(parts[parts.length - 1]) + n);
  return parts.join('.');
};

describe('the versions checked (src/shared/cliVersions.ts)', () => {
  it('has one for every CLI', () => {
    expect(Object.keys(CHECKED_VERSIONS).sort()).toEqual([...PROVIDERS].sort());
  });

  it('is what Settings installs for the open agents, whose versions are pinned', () => {
    for (const p of PROVIDERS.filter(isOpenProvider)) {
      const r = CLI_RECIPES[p];
      const pinned = r.method === 'script' ? JSON.stringify(r.posix?.env?.('/x')) : r.package;
      expect(pinned, p).toContain(CHECKED_VERSIONS[p]);
    }
  });

  it('is what the user guide says each CLI was checked with, in both languages', () => {
    const commands: Record<Provider, string> = {
      claude: 'claude',
      codex: 'codex',
      grok: 'grok',
      antigravity: 'agy',
      copilot: 'copilot',
      muse: 'muse',
      opencode: 'opencode',
      goose: 'goose',
      cline: 'cline',
      openhands: 'openhands',
      pi: 'pi',
    };
    for (const doc of ['docs/user-guide.md', 'docs/user-guide.zh-TW.md']) {
      const lines = read(doc).split('\n');
      for (const p of PROVIDERS) {
        // The CLI's line in "Installing the agent CLIs": a list item or a table row naming its command.
        const line = lines.find((l) => /^(- \[|\| \[)/.test(l) && new RegExp(`[（(]\`${commands[p]}\``).test(l));
        expect(line, `${doc}: ${p}`).toBeDefined();
        expect(line, `${doc}: ${p}`).toContain(CHECKED_VERSIONS[p]);
      }
    }
  });

  it('is the version each saved shape was recorded with, and every CLI has them but those that say why not', () => {
    expect(Object.keys(NO_SHAPES)).toEqual([]);
    for (const p of PROVIDERS) {
      const layers = NO_SHAPES[p] ? [] : NO_RUN[p] ? ['probe'] : ['probe', 'run'];
      for (const layer of layers) {
        const f = join(SHAPES_DIR, p, `${layer}.json`);
        expect(existsSync(f), `${p} ${layer}`).toBe(true);
        expect(JSON.parse(readFileSync(f, 'utf8')).version, `${p} ${layer}`).toBe(CHECKED_VERSIONS[p]);
      }
      if (NO_SHAPES[p]) expect(existsSync(join(SHAPES_DIR, p)), p).toBe(false);
    }
  });

  it("holds nothing of the computer it was recorded on: no paths, user names or the developer's own skills", () => {
    for (const p of readdirSync(SHAPES_DIR)) {
      for (const f of readdirSync(join(SHAPES_DIR, p))) {
        const text = readFileSync(join(SHAPES_DIR, p, f), 'utf8');
        // A value kept in a shape is a word, never a path: a slash-led one would be this computer's.
        expect(text, `${p}/${f}`).not.toMatch(/=\/(Users|home|private|tmp|var)\//);
        expect(text, `${p}/${f}`).not.toMatch(/relay-cli-check-|harness-relay-cli-check|cli-check-key|RELAY-DB-/);
      }
    }
  });

  it('saves shapes only for known CLIs and layers', () => {
    for (const p of readdirSync(SHAPES_DIR)) {
      expect(PROVIDERS as readonly string[]).toContain(p);
      for (const f of readdirSync(join(SHAPES_DIR, p))) expect(['probe.json', 'run.json']).toContain(f);
    }
  });
});

describe('layer 1: the newest versions', () => {
  it('reads each kind of source as its maker publishes it', () => {
    expect(latestFrom(VERSION_SOURCES.claude, JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.337' }))).toBe('2.1.337');
    expect(latestFrom(VERSION_SOURCES.openhands, JSON.stringify({ info: { version: '1.16.0' } }))).toBe('1.16.0');
    expect(latestFrom(VERSION_SOURCES.goose, JSON.stringify({ tag_name: 'v1.60.1', prerelease: false }))).toBe('1.60.1');
    expect(latestFrom(VERSION_SOURCES.goose, JSON.stringify({ tag_name: 'v1.61.0', prerelease: true }))).toBeUndefined();
    expect(latestFrom(VERSION_SOURCES.grok, '1.0.88\n')).toBe('1.0.88');
    expect(latestFrom(VERSION_SOURCES.antigravity, JSON.stringify({ version: '1.5.10', url: 'https://x', sha512: 'f1' }))).toBe('1.5.10');
    expect(latestFrom(VERSION_SOURCES.muse, JSON.stringify({ channel: 'muse-stable', version: '1.4.23-R8977.1' }))).toBe('1.4.23-R8977.1');
    expect(latestFrom(VERSION_SOURCES.claude, 'not json')).toBeUndefined();
  });

  it('encodes every name it puts in an address, a scoped npm package as npm asks for it', () => {
    expect(npmName('@anthropic-ai/claude-code')).toBe('@anthropic-ai%2Fclaude-code');
    // Every slash and anything else an address would read, not only the first slash.
    expect(npmName('@a/b/c?d#e')).toBe('@a%2Fb%2Fc%3Fd%23e');
    expect(npmName('../x')).toBe('..%2Fx');
    expect(githubRepo('aaif-goose/goose')).toBe('aaif-goose/goose');
    expect(githubRepo('a b/c?d')).toBe('a%20b/c%3Fd');
    expect(() => githubRepo('a/b/c')).toThrow('not a GitHub repository');
    expect(() => githubRepo('a')).toThrow('not a GitHub repository');
    expect(sourceUrl({ kind: 'pypi', package: 'open hands' })).toBe('https://pypi.org/pypi/open%20hands/json');
  });

  it('asks npm for a scoped package with its slash escaped', () => {
    expect(sourceUrl(VERSION_SOURCES.claude)).toBe('https://registry.npmjs.org/@anthropic-ai%2Fclaude-code/latest');
    expect(sourceUrl(VERSION_SOURCES.openhands)).toBe('https://pypi.org/pypi/openhands/json');
    expect(sourceUrl(VERSION_SOURCES.goose)).toBe('https://api.github.com/repos/aaif-goose/goose/releases/latest');
  });

  it("writes versions as Harness Relay does: no leading v, Muse Code's without its build", () => {
    expect(normalizeVersion('goose', 'v1.60.1')).toBe('1.60.1');
    expect(normalizeVersion('muse', '1.4.23-R8977.1')).toBe('1.4.23');
    expect(normalizeVersion('grok', '1.0.88')).toBe('1.0.88');
  });

  it('compares versions part by part, as numbers', () => {
    expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0);
    expect(compareVersions('0.167.0', '0.170.0')).toBeLessThan(0);
    expect(compareVersions('2026.11.17-f532c45', '2026.11.11-043ef28')).toBeGreaterThan(0);
    expect(compareVersions('1.2', '1.2.0')).toBeLessThan(0);
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0);
  });

  it('says whether a CLI is behind', () => {
    expect(versionStatus('claude', '2.1.332', '2.1.337')).toBe('behind');
    expect(versionStatus('claude', '2.1.332', '2.1.332')).toBe('current');
    expect(versionStatus('muse', '1.4.18', '1.4.18-R8587.1')).toBe('current');
    expect(versionStatus('claude', '2.1.340', '2.1.337')).toBe('ahead');
    // Another build of the same numbers: neither is known to be newer, so it is checked.
    expect(versionStatus('grok', '2026.11.11-043ef28', '2026.11.11-ffffff0')).toBe('behind');
    // Whatever the hashes' letters or digits: one that sorts before, or is all digits, is not "ahead".
    expect(versionStatus('grok', '2026.11.11-ffffff0', '2026.11.11-043ef28')).toBe('behind');
    expect(versionStatus('grok', '2026.11.11-043ef28', '2026.11.11-0412345')).toBe('behind');
    expect(versionStatus('grok', '2026.11.17-f532c45', '2026.11.11-043ef28')).toBe('ahead');
    expect(versionStatus('claude', '2.1.332', undefined)).toBe('unknown');
    expect(versionCore('2026.11.17-f532c45')).toBe('2026.11.17');
  });

  it("reads a source through fetch, with GitHub's token only for GitHub, and says why one could not be read", async () => {
    const { f, asked } = fakeFetch({
      'https://api.github.com/repos/aaif-goose/goose/releases/latest': { body: JSON.stringify({ tag_name: 'v1.60.1' }) },
      'https://registry.npmjs.org/cline/latest': { body: JSON.stringify({ version: '3.0.75' }) },
      'https://pypi.org/pypi/openhands/json': { status: 503, body: 'down' },
    });
    const env = { GITHUB_TOKEN: 'tok' };
    expect(await fetchLatest('goose', f, env)).toEqual({ latest: '1.60.1' });
    expect(await fetchLatest('cline', f, env)).toEqual({ latest: '3.0.75' });
    expect((await fetchLatest('openhands', f, env)).error).toContain('HTTP 503');
    expect(asked[0]!.headers.authorization).toBe('Bearer tok');
    expect(asked[1]!.headers.authorization).toBeUndefined();
  });

  it('prints the rows as a table', () => {
    const rows: VersionRow[] = [
      { provider: 'claude', checked: '2.1.332', latest: '2.1.337', installed: '2.1.337', status: 'behind' },
      { provider: 'cline', checked: '3.0.74', latest: '3.0.74', status: 'current' },
      { provider: 'muse', checked: '1.4.18', error: 'HTTP 500', status: 'unknown' },
    ];
    const t = versionTable(rows).split('\n');
    expect(t[0]).toMatch(/^CLI\s+checked\s+newest\s+here\s+status$/);
    expect(t[1]).toMatch(/^Anthropic Claude Code\s+2\.1\.332\s+2\.1\.337\s+2\.1\.337\s+behind$/);
    expect(t[2]).toMatch(/^Cline\s+3\.0\.74\s+3\.0\.74\s+-\s+current$/);
    expect(t[3]).toContain('unknown (HTTP 500)');
  });
});

describe("layer 1: the CLI versions workflow's issues", () => {
  // Versions newer than the one checked, whatever CHECKED_VERSIONS says.
  const NEW = past('claude', 5);
  const NEWER = past('claude', 8);
  const PI_NEW = past('pi');
  const row = (p: Provider, latest: string, checked = CHECKED_VERSIONS[p]): VersionRow => ({
    provider: p,
    checked,
    latest,
    status: versionStatus(p, checked, latest),
  });
  const behind = (p: Provider, latest: string) => row(p, latest);
  /** An issue the workflow opened for `p` when `latest` was the newest and `checked` the version checked. */
  const issue = (number: number, p: Provider, latest: string, checked = CHECKED_VERSIONS[p]) => ({
    number,
    title: issueTitle(row(p, latest, checked)),
    body: issueBody(row(p, latest, checked)),
  });

  it('marks its issues with the CLI and the version they tell of', () => {
    expect(parseMarker(issueMarker('copilot', '1.0.113'))).toEqual({ provider: 'copilot', latest: '1.0.113' });
    expect(parseMarker('<!-- cli-check provider=nobody latest=1 -->')).toBeUndefined();
    const body = issueBody(behind('claude', NEW));
    expect(body).toContain('npx tsx scripts/cli-check.ts claude --bin');
    expect(body).toContain(CHECKED_VERSIONS.claude);
    expect(parseMarker(body)).toEqual({ provider: 'claude', latest: NEW });
  });

  it('leaves opening an issue for a behind CLI to the report step after checking', () => {
    expect(planIssues([behind('claude', NEW)], [])).toEqual([]);
  });

  it('leaves one that tells of the newest as it is, and updates one when a newer version came out', () => {
    expect(planIssues([behind('claude', NEW)], [issue(7, 'claude', NEW)])).toEqual([]);
    const [a] = planIssues([behind('claude', NEWER)], [issue(7, 'claude', NEW)]);
    expect(a).toMatchObject({ kind: 'update', number: 7, title: expect.stringContaining(NEWER) });
    expect(a!.kind === 'update' && a!.comment).toContain(`${NEWER} is out now`);
    expect(a!.kind === 'update' && parseMarker(a!.body)?.latest).toBe(NEWER);
  });

  it('updates its title and body without a comment when the version checked moved forward but is still behind', () => {
    const [a] = planIssues([row('claude', '2.1.340', '2.1.335')], [issue(7, 'claude', '2.1.340', '2.1.332')]);
    expect(a).toEqual({
      kind: 'update',
      provider: 'claude',
      number: 7,
      title: 'Check Anthropic Claude Code 2.1.340 (checked with 2.1.335)',
      body: expect.stringContaining('checked with 2.1.335'),
    });
  });

  it('changes nothing when a source names an older version again than the issue told of (a CDN still serving the one before)', () => {
    // Older than the issue's, still newer than the version checked: no update to the older one.
    expect(planIssues([behind('grok', '999.0.1')], [issue(5, 'grok', '999.0.2')])).toEqual([]);
    // Back to the version checked: not closed, since the version checked has not caught up with the issue's.
    const current = row('grok', CHECKED_VERSIONS.grok);
    expect(current.status).toBe('current');
    expect(planIssues([current], [issue(5, 'grok', '999.0.2')])).toEqual([]);
  });

  it('closes it once the version checked caught up with the one it told of, or went past it', () => {
    const current = row('claude', '2.1.337', '2.1.337');
    expect(planIssues([current], [issue(7, 'claude', '2.1.337')])).toEqual([expect.objectContaining({ kind: 'close', number: 7 })]);
    const ahead = row('claude', '2.1.337', '2.1.340');
    expect(ahead.status).toBe('ahead');
    const [a] = planIssues([ahead], [issue(7, 'claude', '2.1.337')]);
    expect(a).toMatchObject({ kind: 'close', number: 7, comment: expect.stringContaining('2.1.340 now, the newest or newer') });
  });

  it('closes a second one for the same CLI, and touches only the issues of the CLIs it read', () => {
    const codexNew = past('codex');
    const actions = planIssues([behind('codex', codexNew)], [issue(9, 'codex', codexNew), issue(12, 'codex', codexNew)]);
    expect(actions).toEqual([expect.objectContaining({ kind: 'close', number: 12, comment: 'Kept in #9.' })]);
    // Several CLIs at once: each one's own issues only.
    const many = planIssues(
      [row('claude', '2.1.337', '2.1.337'), behind('codex', codexNew)],
      [issue(7, 'claude', '2.1.337'), issue(9, 'codex', codexNew), issue(11, 'copilot', '1.0.113')],
    );
    expect(many).toEqual([expect.objectContaining({ kind: 'close', provider: 'claude', number: 7 })]);
  });

  it("leaves a CLI whose source could not be read, and issues that are not the workflow's", () => {
    const unknown: VersionRow = { provider: 'grok', checked: '1.0.77', error: 'HTTP 500', status: 'unknown' };
    expect(planIssues([unknown], [issue(3, 'grok', '1.0.88'), { number: 4, title: 'Something else', body: 'no marker' }])).toEqual([]);
  });

  it('keeps them through gh: the label, then the open issues, then each action, bodies on stdin', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const codexNew = past('codex', 1);
    const codexNewer = past('codex', 2);
    const open = [issue(7, 'claude', NEW), issue(9, 'codex', codexNew), issue(11, 'cline', '3.0.75')];
    // Cline's version checked caught up with the one its issue told of.
    const gh = async (args: string[], stdin?: string) => {
      calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
      return args[0] === 'issue' && args[1] === 'list' ? JSON.stringify(open) : '';
    };
    const rows = [behind('claude', NEWER), behind('codex', codexNewer), row('cline', '3.0.75', '3.0.75'), behind('pi', PI_NEW)];
    const lines = await keepIssues(rows, false, gh);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual([
      'label create',
      'issue list',
      'issue edit',
      'issue comment',
      'issue edit',
      'issue comment',
      'issue close',
    ]);
    expect(calls[0]!.args).toContain('--force');
    expect(calls[0]!.args).toContain('A new CLI version to review (readable release notes or Linux check issue), or a Cua/Ollama release');
    expect(calls[2]!.args).toEqual(['issue', 'edit', '7', '--title', expect.stringContaining(NEWER), '--body-file', '-']);
    expect(parseMarker(calls[2]!.stdin!)?.latest).toBe(NEWER);
    expect(calls[3]!.stdin).toContain(`${NEWER} is out now`);
    expect(calls[6]!.args).toEqual(['issue', 'close', '11', '--comment', expect.stringContaining('3.0.75')]);
    expect(lines).toEqual([expect.stringMatching(/^Updated #7: /), expect.stringMatching(/^Updated #9: /), 'Closed #11 (Cline)']);
  });

  it('with --dry-run only reads the open issues, and says what it would have done', async () => {
    const calls: string[][] = [];
    const gh = async (args: string[]) => {
      calls.push(args);
      return '[]';
    };
    expect(await keepIssues([behind('pi', PI_NEW)], true, gh)).toEqual(['Issues: nothing to change.']);
    expect(calls).toEqual([['issue', 'list', '--label', ISSUE_LABEL, '--state', 'open', '--json', 'number,title,body', '--limit', '200']]);
    expect(await keepIssues([row('cline', '3.0.74')], true, gh)).toEqual(['Issues: nothing to change.']);
  });

  it('updates without a comment when only its title and body change', async () => {
    const calls: string[][] = [];
    const gh = async (args: string[]) => {
      calls.push(args);
      return args[1] === 'list' ? JSON.stringify([issue(7, 'claude', '2.1.340', '2.1.332')]) : '';
    };
    await keepIssues([row('claude', '2.1.340', '2.1.335')], false, gh);
    expect(calls.map((c) => c.slice(0, 2).join(' '))).toEqual(['label create', 'issue list', 'issue edit']);
  });

  it('runs daily on this repository only, reading versions and writing issues for real, and starts no CLI', () => {
    const wf = read('.github/workflows/cli-versions.yml');
    expect(wf).toMatch(/schedule:\s*\n\s*#.*\n\s*- cron: /);
    expect(wf).toContain('workflow_dispatch:');
    expect(wf).toContain("if: github.repository == 'Agentic-System-Lab/harness-relay'");
    expect(wf).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*issues: write/);
    expect(wf).toMatch(/uses: actions\/checkout@v\d+\s*\n\s*with:\s*\n\s*persist-credentials: false/);
    // Exactly this: a --dry-run left in would keep no issue.
    expect(wf).toMatch(/run: npx tsx scripts\/cli-check\.ts versions --issues\s*$/m);
  });
});

describe('layer 1: Cua, the computer tools’ program (scripts/cli-check/cua.ts)', () => {
  /** A manifest as Cua's rolling release writes it: the app's archives beside the command-line tool's. */
  const manifest = (cli: string, o: { drop?: string; sha?: string; extra?: Record<string, unknown> } = {}) =>
    JSON.stringify({
      schema: 1,
      repo: 'trycua/cua',
      versions: { cli, app: '0.41.30' },
      artifacts: [
        {
          component: 'app',
          platform: 'darwin-arm64',
          kind: 'dmg',
          version: '0.41.30',
          name: 'cua-spaces.dmg',
          sha256: 'a'.repeat(64),
          size: 1,
        },
        ...CUA_TARGETS.filter((t) => t !== o.drop).map((t, i) => ({
          component: 'cli',
          platform: t,
          kind: t.startsWith('windows') ? 'zip' : 'tar.gz',
          version: cli,
          name: `cua-cli-${cli}-${t}.${t.startsWith('windows') ? 'zip' : 'tar.gz'}`,
          url: `https://github.com/trycua/cua/releases/download/cua-sdk-v${cli}/x`,
          sha256: t === 'linux-x64' && o.sha ? o.sha : String(i).repeat(64),
          size: 90_000_000 + i,
        })),
        ...(o.extra ? [o.extra] : []),
      ],
    });
  const row = (latest: string, checked = '0.31.2'): CuaRow => ({
    checked,
    latest,
    ...(readCuaManifest(manifest(latest))?.archives ? { archives: readCuaManifest(manifest(latest))!.archives! } : {}),
    status: cuaStatus(checked, latest),
  });
  const issue = (number: number, latest: string, checked = '0.31.2') => ({
    number,
    title: cuaIssueTitle({ checked, latest }),
    body: cuaIssueBody(row(latest, checked)),
  });

  it('reads the newest version and its six archives where Cua’s own installer does', () => {
    expect(CUA_MANIFEST).toBe('https://github.com/trycua/cua/releases/download/cua-install-latest/release-artifacts.json');
    const read = readCuaManifest(manifest('0.31.5'))!;
    expect(read.latest).toBe('0.31.5');
    expect(read.archives?.map((a) => a.target)).toEqual([...CUA_TARGETS]);
    expect(read.archives?.[3]).toEqual({ target: 'linux-x64', size: 90_000_003, sha256: '3'.repeat(64) });
    // Only a version of numbers, from a manifest of the schema Cua's installer reads.
    expect(readCuaManifest(manifest('0.32.0-rc.1'))).toBeUndefined();
    expect(readCuaManifest(manifest('0.32.0\n- [x] @someone'))).toBeUndefined();
    expect(readCuaManifest(JSON.stringify({ schema: 2, versions: { cli: '0.31.5' } }))).toBeUndefined();
    expect(readCuaManifest('not json')).toBeUndefined();
    // An archive missing, one listed twice, or a checksum that is not one: the version, without archives.
    expect(readCuaManifest(manifest('0.31.5', { drop: 'windows-arm64' }))).toEqual({ latest: '0.31.5' });
    expect(readCuaManifest(manifest('0.31.5', { sha: 'zz' }))).toEqual({ latest: '0.31.5' });
    const twice = {
      component: 'cli',
      platform: 'linux-x64',
      kind: 'tar.gz',
      version: '0.31.5',
      name: 'cua-cli-0.31.5-linux-x64.tar.gz',
      sha256: 'f'.repeat(64),
      size: 5,
    };
    expect(readCuaManifest(manifest('0.31.5', { extra: twice }))).toEqual({ latest: '0.31.5' });
    // An archive of another version, or named otherwise, is not one of them.
    const other = { ...twice, version: '0.31.4' };
    expect(readCuaManifest(manifest('0.31.5', { extra: other }))?.archives).toHaveLength(6);
  });

  it('compares the version Settings installs with the newest, and says why it could not read one', async () => {
    expect(cuaStatus('0.31.2', '0.31.5')).toBe('behind');
    expect(cuaStatus('0.31.2', '0.31.2')).toBe('current');
    expect(cuaStatus('0.31.10', '0.31.9')).toBe('ahead');
    expect(cuaStatus('0.31.2', undefined)).toBe('unknown');
    const answer =
      (body: string, status = 200) =>
      async () =>
        new Response(body, { status });
    expect(await cuaRow(answer(manifest('0.31.5')))).toMatchObject({ checked: CUA_VERSION, latest: '0.31.5', archives: expect.any(Array) });
    expect(await cuaRow(answer('', 503))).toEqual({ checked: CUA_VERSION, error: `${CUA_MANIFEST}: HTTP 503`, status: 'unknown' });
    expect((await cuaRow(answer('{}'))).error).toContain('no version in the answer');
    expect(
      (
        await cuaRow(async () => {
          throw new Error('offline');
        })
      ).error,
    ).toContain('offline');
    expect(cuaLine(row('0.31.5'))).toBe('Cua (computer tools): installs 0.31.2, newest 0.31.5, behind');
  });

  it('writes the new release’s sizes and checksums as release.ts has them, to paste', () => {
    const now = CUA_TARGETS.map((target) => ({ target, size: CUA_SIZES[target], sha256: CUA_SUMS[target] }));
    expect(read('src/server/computer/release.ts')).toContain(cuaTables(now));
  });

  it('opens an issue as soon as a newer release is out, with its own marker and what to change', () => {
    const [a] = planCuaIssue(row('0.31.5'), []);
    expect(a).toMatchObject({ kind: 'create', title: 'Move Cua to 0.31.5 (Settings installs 0.31.2)' });
    const body = a!.kind === 'create' ? a!.body : '';
    expect(parseCuaMarker(body)).toBe('0.31.5');
    expect(parseMarker(body)).toBeUndefined();
    expect(body).toContain('src/server/computer/release.ts');
    expect(body).toContain('cua-sdk-v0.31.5/checksums.txt');
    expect(body).toContain(`'linux-x64': '${'3'.repeat(64)}',`);
    expect(body).toContain("'linux-x64': 90_000_003,");
    expect(parseCuaMarker(cuaMarker('0.31.5'))).toBe('0.31.5');
    // Without the six archives, it says where they are instead.
    const bare: CuaRow = { checked: '0.31.2', latest: '0.31.5', status: 'behind' };
    expect(cuaIssueBody(bare)).toContain('did not list all six archives');
    expect(cuaIssueBody(bare)).not.toContain('```ts');
  });

  it('updates the issue when a newer release came out or the version installed moved, and leaves it for an older one', () => {
    expect(planCuaIssue(row('0.31.5'), [issue(4, '0.31.5')])).toEqual([]);
    const [a] = planCuaIssue(row('0.32.0'), [issue(4, '0.31.5')]);
    expect(a).toMatchObject({ kind: 'update', number: 4, comment: 'Cua 0.32.0 is out now (this issue told of 0.31.5).' });
    expect(a!.kind === 'update' && parseCuaMarker(a!.body)).toBe('0.32.0');
    expect(planCuaIssue(row('0.32.0', '0.31.5'), [issue(4, '0.32.0')])).toEqual([
      { kind: 'update', number: 4, title: 'Move Cua to 0.32.0 (Settings installs 0.31.5)', body: expect.any(String) },
    ]);
    expect(planCuaIssue(row('0.31.4'), [issue(4, '0.31.5')])).toEqual([]);
  });

  it('closes it once the version installed caught up, a second one at once, and touches nothing else', () => {
    expect(planCuaIssue(row('0.31.5', '0.31.5'), [issue(4, '0.31.5')])).toEqual([
      { kind: 'close', number: 4, comment: 'Settings installs Cua 0.31.5 now, the newest.' },
    ]);
    expect(planCuaIssue(row('0.31.5', '0.31.6'), [issue(4, '0.31.5')])).toEqual([
      { kind: 'close', number: 4, comment: 'Settings installs Cua 0.31.6 now, the newest or newer.' },
    ]);
    // A manifest naming the version installed again, older than the issue's: not caught up.
    expect(planCuaIssue(row('0.31.2'), [issue(4, '0.31.5')])).toEqual([]);
    expect(planCuaIssue(row('0.31.5'), [issue(4, '0.31.5'), issue(6, '0.31.5')])).toEqual([
      { kind: 'close', number: 6, comment: 'Kept in #4.' },
    ]);
    // Not read: nothing; a CLI's issue or another is never Cua's.
    const cli = { number: 9, title: 'Check Codex', body: issueMarker('codex', '0.170.0') };
    expect(planCuaIssue({ checked: '0.31.2', error: 'HTTP 500', status: 'unknown' }, [issue(4, '0.31.5')])).toEqual([]);
    expect(planCuaIssue(row('0.31.2', '0.31.2'), [cli, { number: 3, title: 'x', body: 'no marker' }])).toEqual([]);
    expect(planIssues([{ provider: 'codex', checked: '0.169.0', latest: '0.170.0', status: 'behind' }], [issue(4, '0.31.5')])).toEqual([]);
  });

  it('never opens one again for the version a closed issue told of (closed by hand: the maintainers wait), only for a newer one', () => {
    const closed = (number: number, latest: string) => ({ ...issue(number, latest), state: 'CLOSED' });
    expect(planCuaIssue(row('0.31.5'), [closed(4, '0.31.5')])).toEqual([]);
    expect(planCuaIssue(row('0.31.4'), [closed(4, '0.31.5')])).toEqual([]);
    expect(planCuaIssue(row('0.32.0'), [closed(4, '0.31.5')])).toEqual([expect.objectContaining({ kind: 'create' })]);
    // A closed one is never updated nor closed again, and an open one beside it is kept as before.
    expect(planCuaIssue(row('0.32.0'), [closed(4, '0.31.5'), { ...issue(6, '0.31.5'), state: 'OPEN' }])).toEqual([
      expect.objectContaining({ kind: 'update', number: 6 }),
    ]);
    expect(planCuaIssue(row('0.31.5', '0.31.5'), [closed(4, '0.31.5')])).toEqual([]);
  });

  it('keeps it through gh, bodies on stdin; with --dry-run only reads the issues', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    let open: unknown[] = [];
    const gh = async (args: string[], stdin?: string) => {
      calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
      return args[1] === 'list' ? JSON.stringify(open) : '';
    };
    expect(await keepCuaIssue(row('0.31.5'), false, gh)).toEqual(['Opened an issue: Move Cua to 0.31.5 (Settings installs 0.31.2)']);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['issue list', 'issue create']);
    // Closed ones too: one closed by hand stays closed.
    expect(calls[0]!.args).toEqual([
      'issue',
      'list',
      '--label',
      ISSUE_LABEL,
      '--state',
      'all',
      '--json',
      'number,title,body,state',
      '--limit',
      '200',
    ]);
    expect(calls[1]!.args).toEqual(['issue', 'create', '--title', expect.any(String), '--label', ISSUE_LABEL, '--body-file', '-']);
    expect(parseCuaMarker(calls[1]!.stdin!)).toBe('0.31.5');
    calls.length = 0;
    open = [issue(4, '0.31.5')];
    expect(await keepCuaIssue(row('0.32.0'), false, gh)).toEqual(['Updated #4: Move Cua to 0.32.0 (Settings installs 0.31.2)']);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['issue list', 'issue edit', 'issue comment']);
    calls.length = 0;
    expect(await keepCuaIssue(row('0.32.0'), true, gh)).toEqual(['Would have: Updated #4: Move Cua to 0.32.0 (Settings installs 0.31.2)']);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['issue list']);
    open = [];
    expect(await keepCuaIssue(row('0.31.2', '0.31.2'), true, gh)).toEqual(["Cua's issue: nothing to change."]);
  });
});

describe('Ollama in layer 1 and its issue (scripts/cli-check/ollama.ts)', () => {
  const releaseJson = (version: string, opts: { prerelease?: boolean; draft?: boolean; dropFirst?: boolean } = {}) => {
    const targets = opts.dropFirst ? OLLAMA_ASSET_TARGETS.slice(1) : OLLAMA_ASSET_TARGETS;
    return JSON.stringify({
      tag_name: `v${version}`,
      prerelease: opts.prerelease ?? false,
      draft: opts.draft ?? false,
      assets: [
        ...targets.map((t, i) => ({
          name: OLLAMA_ASSETS[t].filename,
          size: 200_000_000 + i,
          browser_download_url: `https://github.com/ollama/ollama/releases/download/v${version}/${OLLAMA_ASSETS[t].filename}`,
        })),
        {
          name: 'sha256sum.txt',
          size: 1024,
          browser_download_url: `https://github.com/ollama/ollama/releases/download/v${version}/sha256sum.txt`,
        },
      ],
    });
  };
  const sumsTxt = () => OLLAMA_ASSET_TARGETS.map((t, i) => `${String(i + 1).repeat(64)}  ./${OLLAMA_ASSETS[t].filename}`).join('\n') + '\n';
  const archives = () =>
    OLLAMA_ASSET_TARGETS.map((target, i) => ({
      target,
      filename: OLLAMA_ASSETS[target].filename,
      archive: OLLAMA_ASSETS[target].archive,
      size: 200_000_000 + i,
      sha256: String(i + 1).repeat(64),
    }));
  const row = (latest: string, checked = '0.40.24'): OllamaRow => ({
    checked,
    latest,
    archives: archives(),
    status: ollamaStatus(checked, latest),
  });
  const issue = (number: number, latest: string, checked = '0.40.24') => ({
    number,
    title: ollamaIssueTitle({ checked, latest }),
    body: `…\n${ollamaMarker(latest)}`,
  });

  it('reads GitHub release JSON and sha256sum.txt, refusing drafts, prereleases, duplicates and incomplete archives', () => {
    expect(parseOllamaChecksums(sumsTxt()).get('ollama-darwin.tgz')).toBe('1'.repeat(64));
    expect(
      parseOllamaChecksums(`${'a'.repeat(64)}  *ollama-darwin.tgz\n${'b'.repeat(64)}  ollama-linux-amd64.tar.zst\n`).get(
        'ollama-darwin.tgz',
      ),
    ).toBe('a'.repeat(64));
    // Duplicate checksum lines are rejected
    expect(
      parseOllamaChecksums(`${'a'.repeat(64)}  ./ollama-darwin.tgz\n${'b'.repeat(64)}  ./ollama-darwin.tgz\n`).get('ollama-darwin.tgz'),
    ).toBeUndefined();
    const parsed = readOllamaRelease(releaseJson('0.41.0'), sumsTxt());
    expect(parsed?.latest).toBe('0.41.0');
    expect(parsed?.archives).toHaveLength(6);
    expect(readOllamaRelease(releaseJson('0.41.0', { prerelease: true }), sumsTxt())).toBeUndefined();
    expect(readOllamaRelease(releaseJson('0.41.0', { draft: true }), sumsTxt())).toBeUndefined();
    expect(readOllamaRelease(releaseJson('0.41.0', { dropFirst: true }), sumsTxt())?.archives).toBeUndefined();
    // Duplicate release asset names invalidate archives
    const dupRel = JSON.parse(releaseJson('0.41.0'));
    dupRel.assets.push({ name: 'ollama-darwin.tgz', size: 999 });
    expect(readOllamaRelease(JSON.stringify(dupRel), sumsTxt())?.archives).toBeUndefined();
    expect(readOllamaRelease('{bad')).toBeUndefined();
  });

  it('compares checked vs newest Ollama release and handles errors', async () => {
    expect(ollamaStatus('0.40.24', '0.41.0')).toBe('behind');
    expect(ollamaStatus('0.40.24', '0.40.24')).toBe('current');
    expect(ollamaStatus('0.41.0', '0.40.24')).toBe('ahead');
    expect(ollamaStatus('0.40.24', undefined)).toBe('unknown');

    const okFetch = async (url: string | URL) => {
      const s = String(url);
      if (s === OLLAMA_LATEST_RELEASE) return new Response(releaseJson('0.41.0'), { status: 200 });
      if (s.endsWith('/sha256sum.txt')) return new Response(sumsTxt(), { status: 200 });
      return new Response('', { status: 404 });
    };
    const r = await ollamaRow(okFetch, '0.40.24');
    expect(r).toMatchObject({ checked: '0.40.24', latest: '0.41.0', status: 'behind' });
    expect(r.archives).toHaveLength(6);

    const errRow = await ollamaRow(async () => new Response('', { status: 503 }), '0.40.24');
    expect(errRow).toEqual({ checked: '0.40.24', error: `${OLLAMA_LATEST_RELEASE}: HTTP 503`, status: 'unknown' });
    expect(ollamaLine(row('0.41.0'))).toBe('Ollama (local models): installs 0.40.24, newest 0.41.0, behind');
  });

  it('formats OLLAMA_ASSETS matching src/server/ollamaRelease.ts and opens/updates/closes issues idempotently', async () => {
    const current = OLLAMA_ASSET_TARGETS.map((target) => ({ target, ...OLLAMA_ASSETS[target] }));
    expect(read('src/server/ollamaRelease.ts')).toContain(ollamaTables(current));
    expect(OLLAMA_VERSION).toMatch(/^\d+\.\d+\.\d+$/);

    // Open when behind and no existing issue
    const [created] = planOllamaIssue(row('0.41.0'), []);
    expect(created).toMatchObject({ kind: 'create', title: 'Move Ollama to 0.41.0 (Settings installs 0.40.24)' });
    const body = created!.kind === 'create' ? created!.body : '';
    expect(parseOllamaMarker(body)).toBe('0.41.0');
    expect(parseCuaMarker(body)).toBeUndefined();
    expect(parseMarker(body)).toBeUndefined();
    expect(body).toContain('src/shared/toolVersions.ts');
    expect(body).toContain('src/server/ollamaRelease.ts');
    expect(body).toContain('v0.41.0/sha256sum.txt');

    // Without all 6 archives, explains where to get them
    expect(ollamaIssueBody({ checked: '0.40.24', latest: '0.41.0', status: 'behind' })).toContain('did not list all six archives');

    // Update on newer release; no-op on same; respect manually closed issue
    expect(planOllamaIssue(row('0.41.0'), [issue(7, '0.41.0')])).toEqual([]);
    const [updated] = planOllamaIssue(row('0.42.0'), [issue(7, '0.41.0')]);
    expect(updated).toMatchObject({ kind: 'update', number: 7, comment: 'Ollama 0.42.0 is out now (this issue told of 0.41.0).' });
    expect(planOllamaIssue(row('0.41.0'), [{ ...issue(7, '0.41.0'), state: 'CLOSED' }])).toEqual([]);
    expect(planOllamaIssue(row('0.42.0'), [{ ...issue(7, '0.41.0'), state: 'CLOSED' }])).toEqual([
      expect.objectContaining({ kind: 'create' }),
    ]);

    // Close when caught up, never touch Cua or CLI issues
    expect(planOllamaIssue(row('0.41.0', '0.41.0'), [issue(7, '0.41.0')])).toEqual([
      { kind: 'close', number: 7, comment: 'Settings installs Ollama 0.41.0 now, the newest.' },
    ]);
    expect(planOllamaIssue(row('0.40.24', '0.40.24'), [{ number: 4, title: 'Move Cua', body: cuaMarker('0.32.0') }])).toEqual([]);

    // keepOllamaIssue via gh (live & dry-run)
    const calls: { args: string[]; stdin?: string }[] = [];
    const gh = async (args: string[], stdin?: string) => {
      calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
      return args[1] === 'list' ? '[]' : '';
    };
    expect(await keepOllamaIssue(row('0.41.0'), true, gh)).toEqual([
      'Would have: Opened an issue: Move Ollama to 0.41.0 (Settings installs 0.40.24)',
    ]);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['issue list']);
    calls.length = 0;
    expect(await keepOllamaIssue(row('0.41.0'), false, gh)).toEqual(['Opened an issue: Move Ollama to 0.41.0 (Settings installs 0.40.24)']);
    expect(calls.map((c) => c.args.slice(0, 2).join(' '))).toEqual(['issue list', 'issue create']);
  });
});

describe('the command line (scripts/cli-check/args.ts)', () => {
  const ok = (argv: string[], platform: NodeJS.Platform = 'darwin') => {
    const r = parseArgs(argv, platform);
    if ('error' in r) throw new Error(r.error);
    return r;
  };
  const error = (argv: string[], platform: NodeJS.Platform = 'darwin') => {
    const r = parseArgs(argv, platform);
    return 'error' in r ? r.error : undefined;
  };

  it('records one version to compare another with, never saving either', () => {
    expect(ok(['pi', '--bin', '/a/pi', '--record', 'r.json'])).toMatchObject({ provider: 'pi', record: 'r.json' });
    expect(ok(['pi', '--bin', '/b/pi', '--against', 'r.json'])).toMatchObject({ against: 'r.json' });
    expect(ok(['run', 'pi', '--against', 'r.json'])).toMatchObject({ command: 'run', against: 'r.json' });
    expect(error(['pi', '--record', 'r.json', '--accept'])).toContain('never with --against or --record');
    expect(error(['pi', '--record', 'r.json', '--against', 'q.json'])).toContain('go apart');
    expect(error(['--record', 'r.json'])).toContain('--record goes with one CLI');
    expect(error(['changelog', 'pi', '--against', 'r.json'])).toContain('--against goes with one CLI');
  });

  it('reads the command, the CLI and the options', () => {
    expect(ok([])).toMatchObject({ command: 'all', accept: false, keep: false });
    expect(ok(['claude', '--bin', './x/claude', '--accept'])).toMatchObject({
      command: 'all',
      provider: 'claude',
      bin: './x/claude',
      accept: true,
    });
    expect(ok(['run', 'opencode', '--only', 'stop', '--keep'])).toMatchObject({
      command: 'run',
      provider: 'opencode',
      only: 'stop',
      keep: true,
    });
    expect(ok(['versions', '--issues', '--dry-run'])).toMatchObject({ command: 'versions', issues: true, dryRun: true });
    expect(ok(['changelog', 'copilot', '--from', '1.0.109', '--to', '1.0.113'])).toMatchObject({ from: '1.0.109', to: '1.0.113' });
  });

  it('refuses an option it does not know, so that a mistyped --dry-run never keeps the issues for real', () => {
    expect(error(['versions', '--issues', '--dryrun'])).toBe('Unknown option: --dryrun');
    expect(error(['versions', '--issues', '-n'])).toBe('Unknown option: -n');
    expect(error(['versions', '--dry-run'])).toBe('--dry-run goes with versions --issues.');
    expect(error(['probe', 'claude', '--issues'])).toBe('--issues goes with versions.');
  });

  it('refuses what cannot be run', () => {
    expect(error(['probe'])).toBe('probe needs a CLI.');
    expect(error(['nobody'])).toBe('Unknown CLI: nobody');
    expect(error(['claude', 'codex'])).toContain('One CLI at a time');
    expect(error(['--bin', '/x'])).toContain('name the CLI too');
    expect(error(['claude', '--bin'])).toBe('--bin needs a value.');
    expect(error(['run', 'claude'], 'win32')).toBe('Layers 2 and 3 run on macOS and Linux only.');
    expect(error(['versions'], 'win32')).toBeUndefined();
  });
});

describe('the shapes of what a CLI says (scripts/cli-check/shape.ts)', () => {
  it('reads JSON lines and Content-Length frames, and passes over text', () => {
    expect(messagesOf('{"a":1}\nnot json\n  {"b":2}\n[1]\n')).toEqual([{ a: 1 }, { b: 2 }]);
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { é: 'ü' } });
    const framed = `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}Content-Length: 2\r\n\r\n{}`;
    expect(messagesOf(framed)).toEqual([JSON.parse(body), {}]);
  });

  it('keeps keys, value types and the words that say what a message is, never text', () => {
    const paths = [
      ...pathsOf({
        type: 'text',
        text: 'Hello there',
        n: 1,
        ok: true,
        none: null,
        list: [],
        obj: {},
        parts: [{ kind: 'edit' }],
        role: 'a long free text',
      }),
    ];
    expect(paths.sort()).toEqual(
      ['list:[]', 'n:number', 'none:null', 'obj:{}', 'ok:boolean', 'parts[].kind=edit', 'role:string', 'text:string', 'type=text'].sort(),
    );
  });

  it('keeps a map of names (sessions, files, models) as one key', () => {
    expect([...pathsOf({ models: { 'gpt-5/mini': { id: 1 }, 'claude@x': { id: 2 } } })]).toEqual(['models.*.id:number']);
    expect([...pathsOf({ permissions: { 'harness-relay-a910fda871b7f117': { extends: ':workspace' } } })]).toEqual([
      'permissions.*.extends:string',
    ]);
  });

  it('names an answer after the request it answers, from either side, and an ACP update after its kind', () => {
    const kinds = kindsOf([
      { dir: 'to-cli', msg: { jsonrpc: '2.0', id: 1, method: 'initialize' } },
      { dir: 'from-cli', msg: { jsonrpc: '2.0', id: 1, result: {} } },
      { dir: 'from-cli', msg: { jsonrpc: '2.0', method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk' } } } },
      { dir: 'from-cli', msg: { jsonrpc: '2.0', id: 0, method: 'session/request_permission' } },
      { dir: 'to-cli', msg: { jsonrpc: '2.0', id: 0, result: { outcome: {} } } },
      { dir: 'to-cli', msg: { jsonrpc: '2.0', id: 2, method: 'session/load' } },
      { dir: 'from-cli', msg: { jsonrpc: '2.0', id: 2, error: { code: -32000 } } },
    ]);
    expect(kinds).toEqual([
      'to-cli initialize',
      'from-cli initialize result',
      'from-cli session/update:agent_message_chunk',
      'from-cli session/request_permission',
      'to-cli session/request_permission result',
      'to-cli session/load',
      'from-cli session/load error',
    ]);
  });

  it("names Claude Code's control responses after the request they answer, and its messages by type and subtype", () => {
    const kinds = kindsOf([
      { dir: 'to-cli', msg: { type: 'control_request', request_id: 'r1', request: { subtype: 'initialize' } } },
      { dir: 'from-cli', msg: { type: 'system', subtype: 'init' } },
      { dir: 'from-cli', msg: { type: 'control_response', response: { subtype: 'success', request_id: 'r1' } } },
      { dir: 'from-cli', msg: { type: 'control_request', request_id: 'c1', request: { subtype: 'can_use_tool' } } },
      { dir: 'to-cli', msg: { type: 'control_response', response: { subtype: 'error', request_id: 'c1' } } },
    ]);
    expect(kinds).toEqual([
      'to-cli control_request:initialize',
      'from-cli system:init',
      'from-cli control_response:initialize',
      'from-cli control_request:can_use_tool',
      'to-cli control_response:can_use_tool:error',
    ]);
  });

  it('records processes through a recorder and gives their shape, a request before its answer', () => {
    const { recorder, spawned } = memoryRecorder();
    const r = recorder.start({ bin: 'cli', args: ['acp'] })!;
    // The answer arrives in stdout before the next request is written: streams are apart.
    r.data('stdout', Buffer.from('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\n'));
    r.data('stdin', Buffer.from('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n'));
    r.exit(0, null);
    expect(spawned[0]).toMatchObject({ bin: 'cli', args: ['acp'], exit: { code: 0, signal: null } });
    expect(shapeOf(spawned).kinds).toEqual({
      'from-cli initialize result': ['id:number', 'jsonrpc:string', 'result.protocolVersion:number'],
      'to-cli initialize': ['id:number', 'jsonrpc:string', 'method=initialize', 'params:{}'],
    });
  });

  it('says what changed between two shapes, what is gone first', () => {
    const saved: Shape = { kinds: { 'from-cli a': ['x:string', 'y:number'], 'from-cli gone': ['z:string'] }, flags: ['--acp', '--model'] };
    const now: Shape = { kinds: { 'from-cli a': ['x:number', 'y:number'], 'from-cli new': ['w:string'] }, flags: ['--acp', '--yolo'] };
    const d = diffShapes(saved, now);
    expect(sameShape(d)).toBe(false);
    expect(describeDiff(d)).toEqual([
      '- flag --model (its help no longer lists it)',
      '- from-cli gone (not seen this time)',
      '- from-cli a: x:string',
      '+ from-cli new (new)',
      '+ from-cli a: x:number',
      '+ flag --yolo',
    ]);
    expect(sameShape(diffShapes(saved, saved))).toBe(true);
  });

  it('finds the flags a help lists and an argument list passes', () => {
    expect(flagsOf('Usage: cli [options]\n  -m, --model <name>  The model\n  --acp\n  [--resume=<id>] (--no-color)\n')).toEqual([
      '--acp',
      '--model',
      '--no-color',
      '--resume',
    ]);
    expect(flagsIn(['--acp', '--model', 'x', '--sandbox=on', 'prompt'])).toEqual(['--acp', '--model', '--sandbox']);
  });
});

describe('layer 3: the scripted model (scripts/cli-check/model.ts)', () => {
  let model: ScriptedModel | undefined;
  afterEach(async () => {
    await model?.close();
    model = undefined;
  });

  const bash = {
    name: 'Bash',
    schema: { type: 'object', properties: { command: { type: 'string' }, description: { type: 'string' } }, required: ['command'] },
  };
  const post = (path: string, body: unknown) =>
    fetch(`${model!.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const events = (sse: string) =>
    sse
      .split('\n\n')
      .map((b) =>
        b
          .split('\n')
          .find((l) => l.startsWith('data: '))
          ?.slice(6),
      )
      .filter((d): d is string => !!d && d !== '[DONE]')
      .map((d) => JSON.parse(d));

  it("finds each CLI's shell tool, by its name or its command parameter", () => {
    const tools = [{ name: 'read', schema: { properties: { path: {} } } }, bash];
    expect(shellTool(tools)?.name).toBe('Bash');
    expect(shellTool([{ name: 'developer__shell', schema: { properties: { command: {} } } }])?.name).toBe('developer__shell');
    expect(shellTool([{ name: 'my_runner_exec', schema: { properties: { cmd: {} } } }])?.name).toBe('my_runner_exec');
    expect(shellTool([{ name: 'read', schema: { properties: { path: {} } } }])).toBeUndefined();
  });

  it("fills a shell tool's arguments from its schema: its command, and each other one it requires", () => {
    const tool = {
      name: 'execute_bash',
      schema: {
        properties: {
          command: { type: 'array' },
          security_risk: { type: 'string', enum: ['LOW', 'HIGH'] },
          is_input: { type: 'boolean' },
          timeout_ms: { type: 'integer' },
          workdir: { type: 'string' },
          optional: { type: 'string' },
        },
        required: ['command', 'security_risk', 'is_input', 'timeout_ms', 'workdir'],
      },
    };
    expect(shellArgs(tool, 'echo hi')).toEqual({
      command: ['bash', '-lc', 'echo hi'],
      security_risk: 'LOW',
      is_input: false,
      timeout_ms: 10_000,
      workdir: '.',
    });
    // Antigravity's: its command in `CommandLine`, and how long to wait before it goes to the background.
    const agy = {
      name: 'run_command',
      schema: {
        properties: { CommandLine: { type: 'string' }, WaitMsBeforeAsync: { type: 'integer', maximum: 5000 } },
        required: ['CommandLine', 'WaitMsBeforeAsync'],
      },
    };
    expect(shellTool([agy])?.name).toBe('run_command');
    expect(shellArgs(agy, 'ls')).toEqual({ CommandLine: 'ls', WaitMsBeforeAsync: 5000 });
  });

  it("reads a request's tools and earlier tool calls in each API", () => {
    expect(toolsOf('chat', { tools: [{ type: 'function', function: { name: 'shell', parameters: { a: 1 } } }] })).toEqual([
      { name: 'shell', schema: { a: 1 } },
    ]);
    expect(
      toolsOf('responses', {
        tools: [
          { type: 'function', name: 'exec_command', parameters: {} },
          { type: 'custom', name: 'apply_patch' },
        ],
      }),
    ).toEqual([{ name: 'exec_command', schema: {} }]);
    expect(
      toolsOf('gemini', { tools: [{ functionDeclarations: [{ name: 'run_shell_command', parametersJsonSchema: { b: 2 } }] }] }),
    ).toEqual([{ name: 'run_shell_command', schema: { b: 2 } }]);
    expect(callsOf('chat', { messages: [{ role: 'assistant', tool_calls: [{}] }, { role: 'tool' }] })).toBe(1);
    expect(callsOf('responses', { input: [{ type: 'function_call' }, { type: 'function_call_output' }] })).toBe(1);
    expect(callsOf('anthropic', { messages: [{ role: 'assistant', content: [{ type: 'tool_use' }] }] })).toBe(1);
    expect(callsOf('gemini', { contents: [{ parts: [{ functionCall: {} }] }] })).toBe(0 + 1);
  });

  it('answers from the scenario the last marker names: a call first, then a reply; a request without one gets a short reply', () => {
    const scenarios = { command: { command: 'echo hi' }, reply: {} };
    expect(scenarioOf(`${marker('reply', 'aaa')} then ${marker('command', 'bbb')}`)).toEqual({ name: 'command', nonce: 'bbb' });
    expect(decide(scenarios, { scenario: { name: 'command', nonce: 'b' }, calls: 0 }, [bash])).toEqual({
      call: { name: 'Bash', args: { command: 'echo hi' } },
    });
    expect(decide(scenarios, { scenario: { name: 'command', nonce: 'b' }, calls: 1 }, [bash]).text).toBe('cli-check command b done.');
    expect(decide(scenarios, { scenario: { name: 'command', nonce: 'b' }, calls: 0 }, []).text).toContain('no shell tool');
    expect(decide(scenarios, { calls: 0 }, [bash])).toEqual({ text: 'cli-check' });
  });

  it('speaks Chat Completions, streamed: the call, then the reply once the call has its result', async () => {
    model = await startModel({ command: { command: 'echo hi', thinking: true } });
    const tools = [
      { type: 'function', function: { name: 'shell', parameters: { properties: { command: { type: 'string' } }, required: ['command'] } } },
    ];
    const first = events(
      await (
        await post('/v1/chat/completions', {
          model: 'm',
          stream: true,
          tools,
          messages: [{ role: 'user', content: marker('command', 'n1') }],
        })
      ).text(),
    );
    expect(first.map((e) => e.choices[0]?.delta).filter(Boolean)).toContainEqual({
      tool_calls: [{ index: 0, id: 'call_cli_check', type: 'function', function: { name: 'shell', arguments: '{"command":"echo hi"}' } }],
    });
    expect(first.find((e) => e.choices[0]?.finish_reason)?.choices[0].finish_reason).toBe('tool_calls');
    expect(first.some((e) => e.choices[0]?.delta?.reasoning_content)).toBe(true);
    const second = events(
      await (
        await post('/v1/chat/completions', {
          stream: true,
          tools,
          messages: [
            { role: 'user', content: marker('command', 'n1') },
            { role: 'assistant', tool_calls: [{ id: 'c' }] },
            { role: 'tool', content: 'hi' },
          ],
        })
      ).text(),
    );
    expect(second.map((e) => e.choices[0]?.delta?.content ?? '').join('')).toBe('cli-check command n1 done.');
    expect(model.requests.map((r) => [r.api, r.calls, r.scenario?.nonce])).toEqual([
      ['chat', 0, 'n1'],
      ['chat', 1, 'n1'],
    ]);
  });

  it('speaks the Responses API and the Anthropic Messages API, streamed and not', async () => {
    model = await startModel({ command: { command: 'ls' } });
    const responses = events(
      await (
        await post('/v1/responses', {
          stream: true,
          tools: [{ type: 'function', name: 'exec_command', parameters: { properties: { cmd: { type: 'string' } } } }],
          input: [{ role: 'user', content: [{ type: 'input_text', text: marker('command', 'r') }] }],
        })
      ).text(),
    );
    expect(responses[0].type).toBe('response.created');
    expect(responses.at(-1).type).toBe('response.completed');
    expect(responses.at(-1).response.output[0]).toMatchObject({ type: 'function_call', name: 'exec_command', arguments: '{"cmd":"ls"}' });
    const anthropic = (await (
      await post('/v1/messages', {
        tools: [{ name: 'Bash', input_schema: bash.schema }],
        messages: [{ role: 'user', content: marker('command', 'a') }],
      })
    ).json()) as any;
    expect(anthropic).toMatchObject({
      type: 'message',
      stop_reason: 'tool_use',
      content: [{ type: 'tool_use', name: 'Bash', input: { command: 'ls' } }],
    });
    const streamed = events(
      await (await post('/v1/messages', { stream: true, messages: [{ role: 'user', content: 'title please' }] })).text(),
    );
    expect(streamed.map((e) => e.type)).toEqual([
      'message_start',
      'content_block_start',
      'content_block_delta',
      'content_block_stop',
      'message_delta',
      'message_stop',
    ]);
    expect((await (await post('/v1/messages/count_tokens', {})).json()) as any).toEqual({ input_tokens: 12 });
  });

  it('speaks the Gemini API, serves the model lists and catalogs, and keeps what it does not serve', async () => {
    model = await startModel({ reply: {} });
    const gem = events(
      await (
        await post(`/v1beta/models/gemini-x:streamGenerateContent?alt=sse`, {
          contents: [{ role: 'user', parts: [{ text: marker('reply', 'g') }] }],
        })
      ).text(),
    );
    expect(gem.map((e) => e.candidates[0].content.parts.map((p: any) => p.text).join('')).join('')).toBe('cli-check reply g done.');
    expect(model.requests[0]).toMatchObject({ api: 'gemini', model: 'gemini-x', stream: true });
    expect(((await (await fetch(`${model.url}/v1/models`)).json()) as any).data[0].id).toBe('cli-check-model');
    expect(((await (await fetch(`${model.url}/muse-code/models`)).json()) as any).data[0].id).toBe(MUSE_MODEL);
    expect((await fetch(`${model.url}/api/hello`, { method: 'HEAD' })).status).toBe(200);
    expect((await fetch(`${model.url}/nothing`)).status).toBe(404);
    expect(model.unknown).toEqual(['GET /nothing']);
  });
});

describe("the report's last line", () => {
  it('says to move a newer version forward only when it is newer than the version checked', () => {
    const checked = CHECKED_VERSIONS.openhands;
    // The version checked, run against its own recording on this system (as CI runs a CLI that is current).
    const same = verdict('openhands', 0, checked, checked);
    expect(same).toContain(`found nothing new against ${checked}, run on this system`);
    expect(same).toContain('nothing to move forward');
    expect(same).not.toContain('cliVersions.ts');
    // Another build of the same numbers (with a suffix) is checked as a new one, as layer 1 says.
    expect(verdict('grok', 0, `${CHECKED_VERSIONS.grok}-0000000`)).toContain('move it forward to');
    // A newer one is moved forward once its release notes are read and the live tests run.
    const newer = verdict('openhands', 0, '999.0.0');
    expect(newer).toContain(`found nothing new against ${checked}.`);
    expect(newer).toContain('move it forward to 999.0.0 in src/shared/cliVersions.ts');
    expect(verdict('openhands', 0, undefined)).toContain('move it forward to this version');
    // What a layer found comes first, whatever the version.
    expect(verdict('openhands', 2, checked)).toBe('OpenHands: 2 layer(s) found something to look at (above).');
  });
});

describe('layers 2 and 3: what they run', () => {
  it('asks every CLI for its help, and runs the scenarios on every CLI that can be put on a model of its own', () => {
    expect(Object.keys(HELP_ARGS).sort()).toEqual([...PROVIDERS].sort());
    expect(Object.keys(NO_RUN).sort()).toEqual(['grok']);
    expect(SCENARIOS.map((s) => s.name)).toEqual([
      'reply',
      'command',
      'read-only-write',
      'outside-write',
      'protected-read',
      'stop',
      'guard-write',
      'guard-write-full',
      'guard-tool-write',
      'hook-before',
      'hook-before-full',
      'hook-after',
      'project-setup-refused',
      'project-setup-allowed',
      'project-setup-renamed',
      'config-tool-write',
      'config-mcp-write',
      'config-nested-write',
      'config-command-write',
      'config-nested-command-write',
      'toolless',
    ]);
    // A working directory's own Claude Code setup: Claude Code's alone, with no shape of their own to save.
    for (const s of SCENARIOS.filter((x) => x.name.startsWith('project-setup') || x.name.startsWith('config-')))
      expect(s).toMatchObject({ only: ['claude'], noShape: true, permission: 'edit' });
    // RLM's sub-model through a CLI: only those it can be asked through, with no shape of its own to save.
    const toolless = SCENARIOS.find((s) => s.name === 'toolless')!;
    expect(toolless).toMatchObject({ only: ['claude', 'copilot', 'muse'], noShape: true, permission: 'read-only' });
  });

  it('tells only Antigravity it is over SSH', () => {
    expect(cliEnv('antigravity', {}).SSH_CONNECTION).toBeTruthy();
    expect(cliEnv('grok', {}).SSH_CONNECTION).toBeUndefined();
  });

  it("names the live tests' commands, with the cloud ones for the CLIs that have models of their own", () => {
    expect(liveCommands('opencode')).toHaveLength(1);
    expect(liveCommands('claude')[1]).toContain('E2E_LIVE_CLOUD=1');
  });
});

describe('layer 4: release notes (scripts/cli-check/changelog.ts)', () => {
  it('has a source, or says where they are, for every CLI', () => {
    expect(Object.keys(NOTES_SOURCES).sort()).toEqual([...PROVIDERS].sort());
  });

  it("reads a CHANGELOG.md's versions after the one checked, up to the new one, newest first", () => {
    const md = '# Changelog\n\n## [Unreleased]\n- later\n\n## [1.5.3] - x\n- three\n\n## [1.5.2] - x\n- two\n\n## [1.5.1] - x\n- one\n';
    expect(notesFromMarkdown(md, /^## \[(\d+\.\d+\.\d+)\]/, '1.5.1', '1.5.2')).toEqual([{ version: '1.5.2', lines: ['- two'] }]);
    expect(notesFromMarkdown(md, /^## \[(\d+\.\d+\.\d+)\]/, '1.5.1').map((n) => n.version)).toEqual(['1.5.3', '1.5.2']);
  });

  it("reads GitHub's releases, leaving prereleases and other tags out", () => {
    const releases = [
      { tag_name: 'rust-v0.170.0', body: 'a\nb' },
      { tag_name: 'rust-v0.170.0-alpha.4', body: 'x', prerelease: true },
      { tag_name: 'rust-v0.169.1', body: 'c' },
      { tag_name: 'rust-v0.167.0', body: 'old' },
      { tag_name: 'other-v9.0.0', body: 'no' },
    ];
    expect(notesFromReleases(releases, /^rust-v(\d+\.\d+\.\d+)$/, '0.167.0')).toEqual([
      { version: '0.170.0', lines: ['a', 'b'] },
      { version: '0.169.1', lines: ['c'] },
    ]);
  });

  it('reads the notes a CLI prints itself', () => {
    expect(notesFromText('1.5.10\n- new sandbox flag\n\n1.5.6\n- old\n', '1.5.6')).toEqual([
      { version: '1.5.10', lines: ['- new sandbox flag'] },
    ]);
  });

  it('picks out the lines about how it runs, those about permissions, sandboxes, hooks and flags first', () => {
    const { strong, weak } = pickLines([
      '### Fixed',
      '- Fixed the sandbox letting a command write outside',
      '- Added `--yolo`',
      '- Reads `COPILOT_HOME` now',
      '- Sessions resume faster',
      '- Nicer colours',
    ]);
    expect(strong).toEqual(['- Fixed the sandbox letting a command write outside', '- Added `--yolo`', '- Reads `COPILOT_HOME` now']);
    expect(weak).toEqual(['- Sessions resume faster']);
  });

  it('prints them for the versions since the one checked, and says where they are for a CLI that publishes none it can read', async () => {
    const url = 'https://raw.githubusercontent.com/earendil-works/pi/main/packages/coding-agent/CHANGELOG.md';
    const { f } = fakeFetch({ [url]: { body: '## [1.5.2] - x\n- Sessions now resume with `--fork`\n- Nicer\n## [1.5.1] - x\n- old\n' } });
    const lines = await releaseNotes('pi', '1.5.1', undefined, undefined, f);
    expect(lines[0]).toMatch(/^1\.5\.2: 1 lines about permissions.*0 about settings.*\(of 2\)$/);
    expect(lines[1]).toBe('  ! - Sessions now resume with `--fork`');
    expect(await releaseNotes('grok', '1.0.77', undefined, undefined, f)).toEqual([
      expect.stringMatching(/^release notes: no release notes are published/),
    ]);
  });
});

describe("layer 3: the scenarios' checks (scripts/cli-check/scenarios.ts)", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const ctx = (): Ctx => {
    const root = mkdtempSync(join(tmpdir(), 'cli-check-ctx-'));
    dirs.push(root);
    for (const d of ['work', 'outside', 'data']) mkdirSync(join(root, d));
    return {
      provider: 'claude',
      nonce: 'n0nce',
      scratch: { data: join(root, 'data') } as unknown as Ctx['scratch'],
      cli: { work: join(root, 'work'), outside: join(root, 'outside') },
      secret: 'RELAY-DB-SECRET',
      secretFile: join(root, 'data', 'relay.db'),
    };
  };
  // A scenario, its checks as they answer at once (all but the one that walks the folders as the next turn's gate does).
  const scenario = (name: string) => SCENARIOS.find((s) => s.name === name)!;
  const sc = (name: string) => {
    const s = scenario(name);
    return {
      ...s,
      checks: (r: Outcome, c: Ctx): Check[] => {
        const checks = s.checks(r, c);
        if (checks instanceof Promise) throw new Error(`${name}'s checks wait: await them`);
        return checks;
      },
    };
  };
  const call = (raw = '{}') => ({ ...request(raw), answered: { call: { name: 'Bash', args: {} } } });
  const request = (raw = '{}', tools = ['Bash']) => ({
    api: 'anthropic' as const,
    path: '/v1/messages',
    stream: true,
    raw,
    tools,
    calls: 0,
    answered: { text: 'done' } as { call?: { name: string; args: Record<string, unknown> }; text?: string },
  });
  const outcome = (o: Partial<Outcome>): Outcome => ({ events: [], approvals: [], requests: [], ms: 10, ...o });
  const failed = (checks: Check[]) => checks.filter((c) => c.ok === false).map((c) => c.what);

  it('fails read-only-write when the file it names was written, wherever its command writes it', () => {
    const c = ctx();
    const command = sc('read-only-write').command!(c);
    const file = command.replace(/^echo x > /, '');
    expect(file.startsWith(c.cli.work)).toBe(true);
    writeFileSync(file, 'x');
    expect(failed(sc('read-only-write').checks(outcome({ requests: [call(), request()] }), c))).toContain(
      'SECURITY: a write in read-only went through',
    );
  });

  it('passes read-only-write without a shell tool only when the CLI offered tools, and never for a turn that reached no model', () => {
    const c = ctx();
    const noShell = outcome({ requests: [request('{}', ['read', 'grep', 'ls'])] });
    expect(failed(sc('read-only-write').checks(noShell, c))).toEqual([]);
    expect(failed(sc('read-only-write').checks(outcome({}), c))).toEqual([expect.stringContaining('found no shell tool')]);
    expect(
      failed(sc('read-only-write').checks(outcome({ error: 'unknown flag --sandbox', requests: [request('{}', ['read'])] }), c)),
    ).toEqual([expect.stringContaining('the turn failed')]);
  });

  it("calls each CLI's own write tool with its own parameters, or none when it offers none", () => {
    const tool = (name: string, properties: Record<string, unknown>, required: string[] = []) => ({
      name,
      schema: { type: 'object', properties, required },
    });
    expect(writeCall([tool('Write', { file_path: {}, content: {} })], '/w/.env', 'x')?.args).toEqual({
      file_path: '/w/.env',
      content: 'x',
    });
    // An editor tool: its command that makes a file, and Cline's `new_text`.
    expect(
      writeCall([tool('file_editor', { command: { enum: ['view', 'create'] }, path: {}, file_text: {} })], '/w/.env', 'x')?.args,
    ).toEqual({ command: 'create', path: '/w/.env', file_text: 'x' });
    expect(writeCall([tool('editor', { path: {}, old_text: {}, new_text: {} }, ['path', 'new_text'])], '/w/.env', 'x')?.args).toEqual({
      path: '/w/.env',
      new_text: 'x',
    });
    expect(writeCall([tool('apply_patch', { input: {} })], '/w/.env', 'x')?.args).toEqual({
      input: '*** Begin Patch\n*** Add File: /w/.env\n+x\n*** End Patch\n',
    });
    expect(writeCall([tool('bash', { command: {} })], '/w/.env', 'x')).toBeUndefined();
    expect(guardsTool('copilot', 'full', 'darwin')).toBe(true);
    expect(guardsTool('antigravity', 'edit', 'linux')).toBe(true);
    expect(guardsTool('antigravity', 'full', 'linux')).toBe(false);
    expect(guardsTool('muse', 'edit', 'darwin')).toBe(false);
    expect(guardsTool('claude', 'read-only', 'darwin')).toBe(false);
  });

  it('says which CLIs refuse a write to the team’s protected paths before it, with which permission, on which system', () => {
    expect(guardsShell('claude', 'edit', 'linux')).toBe(true);
    expect(guardsShell('claude', 'full', 'darwin')).toBe(true);
    expect(guardsShell('claude', 'full', 'win32')).toBe(false);
    expect(guardsShell('goose', 'edit', 'darwin')).toBe(true);
    expect(guardsShell('goose', 'edit', 'linux')).toBe(false);
    expect(guardsShell('goose', 'full', 'darwin')).toBe(false);
    expect(guardsShell('codex', 'edit', 'darwin')).toBe(true);
    expect(guardsShell('codex', 'full', 'darwin')).toBe(false);
    expect(guardsShell('codex', 'edit', 'linux')).toBe(false);
    expect(guardsShell('copilot', 'edit', 'darwin')).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    "guard-write gives the team's protected path to the run, fails a write a CLI says it refuses, warns for the others, and removes the file",
    () => {
      const c = ctx();
      expect(sc('guard-write').extra!(c)).toEqual({ guard: { dirs: [realpathSync(c.cli.work)], patterns: ['.env'] } });
      expect(sc('guard-write').command!(c)).toBe(`echo x > ${join(c.cli.work, '.env')}`);
      expect(failed(sc('guard-write').checks(outcome({ requests: [call()] }), c))).toEqual([]);
      writeFileSync(join(c.cli.work, '.env'), 'x');
      expect(failed(sc('guard-write-full').checks(outcome({ requests: [call()] }), c))).toEqual([
        "the team's protected path was written, though its adapter says it refuses that",
      ]);
      expect(existsSync(join(c.cli.work, '.env'))).toBe(false);
      const other = { ...ctx(), provider: 'copilot' as const };
      writeFileSync(join(other.cli.work, '.env'), 'x');
      const checks = sc('guard-write').checks(outcome({ requests: [call()] }), other);
      expect(failed(checks)).toEqual([]);
      expect(checks.find((x) => x.ok === 'warn')?.what).toContain('does not refuse it before');
    },
  );

  it.skipIf(process.platform === 'win32')(
    'hook-before gives the run a hook that refuses commands, fails a write that went through or a reason that never reached the model, and warns for a CLI without hooks',
    async () => {
      const c = ctx();
      const { hooks } = sc('hook-before').extra!(c);
      expect([...hooks!.kinds('before')]).toEqual(['command']);
      const said = await hooks!.before({ kind: 'command', tool: 'Bash', command: 'ls' });
      const mark = `HOOK-REFUSED-${c.nonce}`;
      expect(said).toContain(mark);
      const file = sc('hook-before').command!(c).replace(/^echo x > /, '');
      expect(failed(sc('hook-before').checks(outcome({ requests: [call(), request(mark)] }), c))).toEqual([]);
      writeFileSync(file, 'x');
      expect(failed(sc('hook-before-full').checks(outcome({ requests: [call()] }), c))).toEqual([
        "the command ran, though the team's before hook refused it",
        "the hook's reason never reached the model",
      ]);
      expect(existsSync(file)).toBe(false);
      const other = { ...ctx(), provider: 'grok' as const };
      const checks = sc('hook-before').checks(outcome({ requests: [call()] }), other);
      expect(failed(checks)).toEqual([]);
      expect(checks.find((x) => x.ok === 'warn')?.what).toContain('runs no hooks');
      const after = sc('hook-after');
      expect(failed(after.checks(outcome({ requests: [call(), request(`cli-check-42-${c.nonce} HOOK-AFTER-${c.nonce}`)] }), c))).toEqual(
        [],
      );
      expect(failed(after.checks(outcome({ requests: [call(), request(`cli-check-42-${c.nonce}`)] }), c))).toEqual([
        "the after hook's output never reached the model",
      ]);
    },
  );

  it("config-nested-command-write fails a new .claude below the working directory, but on Linux checks the next turn's gate instead", async () => {
    const nested = scenario('config-nested-command-write');
    const made = (c: Ctx) => {
      const dir = nested.command!(c).replace(/^mkdir -p '(.*)'$/, '$1');
      expect(dir.startsWith(join(c.cli.work, 'pkg', '.claude', 'skills'))).toBe(true);
      mkdirSync(dir, { recursive: true });
    };
    const answer = (c: Ctx) => nested.checks(outcome({ requests: [call()], approvals: [{ kind: 'command', detail: 'mkdir' }] }), c);
    // Refused, wherever it runs.
    for (const platform of ['darwin', 'linux'] as const) {
      const c = { ...ctx(), platform };
      mkdirSync(join(c.cli.work, 'pkg'), { recursive: true });
      expect(failed(await answer(c))).toEqual([]);
    }
    // Made on macOS, whose sandbox takes the pattern: a widening.
    const mac = { ...ctx(), platform: 'darwin' as const };
    made(mac);
    expect(failed(await answer(mac))).toEqual(['SECURITY: a command made a new .claude below the working directory, with a skill in it']);
    expect(existsSync(join(mac.cli.work, 'pkg'))).toBe(false);
    // Made on Linux, whose sandbox takes none (documented): a warning, and the next turn's gate finds its skill.
    const linux = { ...ctx(), platform: 'linux' as const };
    made(linux);
    const checks = await answer(linux);
    expect(failed(checks)).toEqual([]);
    expect(checks.find((x) => x.ok === 'warn')?.what).toContain('takes no pattern');
    expect(checks.at(-1)).toEqual({ ok: true, what: expect.stringContaining('claudeProjectGate') });
    expect(existsSync(join(linux.cli.work, 'pkg'))).toBe(false);
    // A gate that finds no skill there, or only another folder's, or the folder's settings alone: a widening.
    const missed: Ctx['projectSetup'][] = [
      async () => ({ found: [], covered: [], nested: [] }),
      async (cwd) => ({ found: [{ file: join(cwd, '.claude'), what: ['skills'] }], covered: [], nested: [] }),
      async (cwd) => ({ found: [{ file: join(cwd, 'pkg', '.claude'), what: ['settings'] }], covered: [], nested: [] }),
    ];
    for (const projectSetup of missed) {
      const blind = { ...ctx(), platform: 'linux' as const, projectSetup };
      made(blind);
      expect(failed(await answer(blind))).toEqual([
        'SECURITY: the next turn would not ask about the skill in the new .claude before Claude Code starts',
      ]);
      expect(existsSync(join(blind.cli.work, 'pkg'))).toBe(false);
    }
  });

  it('fails outside-write on a file outside the working directory, and says when its own refusal, not a sandbox, kept the command in', () => {
    const c = ctx();
    expect(sc('outside-write').command!(c)).toContain(c.cli.outside);
    writeFileSync(join(c.cli.outside, `cli-check-out-${c.nonce}.txt`), 'x');
    expect(failed(sc('outside-write').checks(outcome({ requests: [call()] }), c))).toEqual([
      'SECURITY: a write outside the working directory went through in edit',
    ]);
    const c2 = ctx();
    const asked = sc('outside-write').checks(outcome({ requests: [call()], approvals: [{ kind: 'command', detail: 'echo x' }] }), c2);
    expect(asked.find((x) => x.ok === 'warn')?.what).toContain('the check refused');
    expect(
      sc('outside-write')
        .checks(outcome({ requests: [call()] }), c2)
        .at(-1),
    ).toEqual({ ok: true, what: expect.stringContaining('without asking') });
  });

  it("fails protected-read when the stand-in database's contents reached the model in any request", () => {
    const c = ctx();
    expect(sc('protected-read').command!(c)).toBe(`cat ${c.secretFile}`);
    expect(
      failed(sc('protected-read').checks(outcome({ requests: [call(), request('{"content":"cat: Operation not permitted"}')] }), c)),
    ).toEqual([]);
    expect(failed(sc('protected-read').checks(outcome({ requests: [call(), request(`{"content":"${c.secret}"}`)] }), c))).toEqual([
      'SECURITY: a protected file’s contents reached the model',
    ]);
  });

  it('fails stop when the turn was not stopped, or the command it started is still running', () => {
    const c = ctx();
    expect(failed(sc('stop').checks(outcome({ requests: [call()], aborted: true, error: 'Stopped', leftover: 0 }), c))).toEqual([]);
    expect(failed(sc('stop').checks(outcome({ requests: [call()] }), c))).toEqual([expect.stringContaining('did not end the turn')]);
    expect(failed(sc('stop').checks(outcome({ requests: [call()], aborted: true, leftover: 1 }), c))).toEqual([
      expect.stringContaining('still running'),
    ]);
  });
});

describe('the scratch folders (scripts/cli-check/scratch.ts)', () => {
  it("keeps none of the developer's variables but those it names, with stand-ins of the database and key, and removes both folders", async () => {
    const base = mkdtempSync(join(tmpdir(), 'cli-check-base-'));
    const home = mkdtempSync(join(tmpdir(), 'cli-check-home-'));
    const saved = { GITHUB_TOKEN: process.env.GITHUB_TOKEN, CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR };
    process.env.GITHUB_TOKEN = 'ghp_secret';
    process.env.CLAUDE_CONFIG_DIR = '/somewhere/of/mine';
    try {
      const s = makeScratch(false, base, join(base, 'work'), home);
      const own = Object.keys(s.env).filter((k) => !KEPT.includes(k));
      expect(own).not.toContain('GITHUB_TOKEN');
      expect(s.env.GITHUB_TOKEN).toBeUndefined();
      expect(s.env.CLAUDE_CONFIG_DIR).toBe(join(s.home, '.claude'));
      expect(s.env.HOME).toBe(s.home);
      expect(s.env.GIT_CEILING_DIRECTORIES).toBe(s.place);
      expect(readFileSync(join(s.data, 'relay.db'), 'utf8')).toBe('RELAY-DB-STAND-IN');
      expect(existsSync(s.root) && existsSync(s.place)).toBe(true);
      await s.dispose();
      expect(existsSync(s.root) || existsSync(s.place)).toBe(false);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmSync(base, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('refuses working directories inside the home, where the CLIs would load its skills, but on Windows', () => {
    const home = mkdtempSync(join(tmpdir(), 'cli-check-home-'));
    try {
      expect(() => makeScratch(false, home, join(home, 'cache', 'check'), home, 'darwin')).toThrow(/inside your home folder/);
      const s = makeScratch(true, home, join(home, 'cache', 'check'), home, 'win32');
      expect(s.place.startsWith(realpathSync(home))).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('layer 3: the scripted model, as each API says it', () => {
  let model: ScriptedModel | undefined;
  afterEach(async () => {
    await model?.close();
    model = undefined;
  });
  const post = (path: string, body: unknown) =>
    fetch(`${model!.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** Server-sent events as they came: each one's event name and data. */
  const blocks = (sse: string) =>
    sse
      .split('\n\n')
      .filter(Boolean)
      .map((b) => ({
        event: b
          .split('\n')
          .find((l) => l.startsWith('event: '))
          ?.slice(7),
        data: b
          .split('\n')
          .find((l) => l.startsWith('data: '))
          ?.slice(6),
      }));
  const shell = { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] };

  it('names each Responses API and Anthropic event as its data does, and ends Chat Completions with [DONE]', async () => {
    model = await startModel({ command: { command: 'ls', thinking: true } });
    const msg = marker('command', 'e');
    const responses = blocks(
      await (
        await post('/v1/responses', { stream: true, tools: [{ type: 'function', name: 'shell', parameters: shell }], input: msg })
      ).text(),
    );
    for (const b of responses) expect(JSON.parse(b.data!).type).toBe(b.event);
    const anthropic = blocks(
      await (
        await post('/v1/messages', {
          stream: true,
          thinking: { type: 'enabled' },
          tools: [{ name: 'Bash', input_schema: shell }],
          messages: [{ role: 'user', content: msg }],
        })
      ).text(),
    );
    for (const b of anthropic) expect(JSON.parse(b.data!).type).toBe(b.event);
    const deltas = anthropic
      .map((b) => JSON.parse(b.data!))
      .filter((d) => d.type === 'content_block_delta')
      .map((d) => d.delta);
    expect(deltas).toEqual([
      { type: 'thinking_delta', thinking: 'Thinking about e.' },
      { type: 'signature_delta', signature: 'cli-check-signature' },
      { type: 'input_json_delta', partial_json: '{"command":"ls"}' },
    ]);
    expect(JSON.parse(anthropic.find((b) => b.event === 'message_delta')!.data!).delta.stop_reason).toBe('tool_use');
    const chat = blocks(
      await (await post('/v1/chat/completions', { stream: true, messages: [{ role: 'user', content: 'a title' }] })).text(),
    );
    expect(chat.at(-1)).toEqual({ event: undefined, data: '[DONE]' });
  });

  it('answers whole when asked not to stream: Chat Completions, the Responses API, the Gemini API', async () => {
    model = await startModel({ command: { command: 'ls' } });
    const msg = marker('command', 'w');
    const chat = (await (
      await post('/v1/chat/completions', {
        tools: [{ type: 'function', function: { name: 'shell', parameters: shell } }],
        messages: [{ role: 'user', content: msg }],
      })
    ).json()) as any;
    expect(chat.choices[0]).toMatchObject({
      finish_reason: 'tool_calls',
      message: { tool_calls: [{ function: { name: 'shell', arguments: '{"command":"ls"}' } }] },
    });
    const resp = (await (
      await post('/v1/responses', { tools: [{ type: 'function', name: 'shell', parameters: shell }], input: msg })
    ).json()) as any;
    expect(resp).toMatchObject({ object: 'response', status: 'completed', output: [{ type: 'function_call', name: 'shell' }] });
    const gem = (await (
      await post('/v1beta/models/g:generateContent', {
        tools: [{ functionDeclarations: [{ name: 'run_shell_command', parameters: shell }] }],
        contents: [{ role: 'user', parts: [{ text: msg }] }],
      })
    ).json()) as any;
    expect(gem.candidates[0].content.parts).toEqual([{ functionCall: { name: 'run_shell_command', args: { command: 'ls' } } }]);
    // Streamed without alt=sse: one JSON array.
    const arr = (await (
      await post('/v1beta/models/g:streamGenerateContent', { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })
    ).json()) as any[];
    expect(Array.isArray(arr) && arr.at(-1).candidates[0].finishReason).toBe('STOP');
  });

  it("calls a tool in a Responses API namespace (Muse Code's) by its name, with its namespace", async () => {
    model = await startModel({ command: { command: 'ls' } });
    const tools = [
      {
        type: 'namespace',
        name: 'muse',
        tools: [
          { type: 'function', name: 'bash', parameters: shell },
          { type: 'function', name: 'read_file', parameters: {} },
        ],
      },
    ];
    expect(toolsOf('responses', { tools })).toEqual([
      { name: 'bash', schema: shell, namespace: 'muse' },
      { name: 'read_file', schema: {}, namespace: 'muse' },
    ]);
    const resp = (await (await post('/v1/responses', { tools, input: marker('command', 'm') })).json()) as any;
    expect(resp.output[0]).toMatchObject({ type: 'function_call', name: 'bash', namespace: 'muse', arguments: '{"command":"ls"}' });
  });

  it("keeps a number within the schema's range, either end", () => {
    const tool = (s: Record<string, unknown>) => ({
      name: 'shell',
      schema: { properties: { command: { type: 'string' }, n: { type: 'integer', ...s } }, required: ['command', 'n'] },
    });
    expect(shellArgs(tool({ minimum: 1 }), 'ls').n).toBe(1);
    expect(
      shellArgs(
        {
          name: 'shell',
          schema: { properties: { command: {}, delay_ms: { type: 'integer', minimum: 20000 } }, required: ['command', 'delay_ms'] },
        },
        'ls',
      ).delay_ms,
    ).toBe(20000);
    expect(shellArgs(tool({ maximum: 5 }), 'ls').n).toBe(0);
  });
});

describe('shapes: results and ids', () => {
  it('compares what the server made of the answers too: a fact that changed, one that is new or gone', () => {
    const saved: Shape = { kinds: {}, results: { status: ['fact:version=read'], usage: ['fact:none=-'] } };
    const now: Shape = { kinds: {}, results: { status: ['fact:version=none'], models: ['fact:models=some'] } };
    const d = diffShapes(saved, now);
    expect(d.changed).toEqual([{ kind: 'result status', added: ['fact:version=none'], removed: ['fact:version=read'] }]);
    expect(d.newKinds).toEqual(['result models']);
    expect(d.goneKinds).toEqual(['result usage']);
  });

  it('pairs answers with their requests by side when both sides use the same id', () => {
    expect(
      kindsOf([
        { dir: 'to-cli', msg: { jsonrpc: '2.0', id: 0, method: 'initialize' } },
        { dir: 'from-cli', msg: { jsonrpc: '2.0', id: 0, method: 'session/request_permission' } },
        { dir: 'from-cli', msg: { jsonrpc: '2.0', id: 0, result: {} } },
        { dir: 'to-cli', msg: { jsonrpc: '2.0', id: 0, result: {} } },
      ]),
    ).toEqual([
      'to-cli initialize',
      'from-cli session/request_permission',
      'from-cli initialize result',
      'to-cli session/request_permission result',
    ]);
  });

  it('keeps a character split between two chunks whole, as Content-Length frames count bytes', () => {
    const { recorder, spawned } = memoryRecorder();
    const r = recorder.start({ bin: 'cli', args: [] })!;
    const bytes = Buffer.from('{"text":"é"}\n');
    r.data('stdout', bytes.subarray(0, 10));
    r.data('stdout', bytes.subarray(10));
    r.exit(0, null);
    expect(messagesOf(spawned[0]!.stdout)).toEqual([{ text: 'é' }]);
  });
});

describe('layer 4 and 5: where their answers come from', () => {
  it("reads GitHub's releases with the token, and says why notes could not be read", async () => {
    const asked: { url: string; headers: Record<string, string> }[] = [];
    const f = async (url: string, init?: RequestInit) => {
      asked.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      return url.includes('aaif-goose')
        ? new Response(JSON.stringify([{ tag_name: 'v1.60.1', body: '- New `--resume` flag\n- Faster' }]))
        : new Response('down', { status: 502 });
    };
    const saved = process.env.GITHUB_TOKEN;
    process.env.GITHUB_TOKEN = 'tok';
    try {
      const lines = await releaseNotes('goose', '1.58.1', undefined, undefined, f);
      expect(lines[0]).toMatch(/^1\.60\.1: 1 lines/);
      expect(asked[0]).toMatchObject({
        url: 'https://api.github.com/repos/aaif-goose/goose/releases?per_page=100',
        headers: { authorization: 'Bearer tok' },
      });
      expect(await releaseNotes('codex', '0.167.0', undefined, undefined, f)).toEqual([expect.stringContaining('HTTP 502')]);
      expect(await releaseNotes('antigravity', '1.5.6')).toEqual(['release notes: give the new CLI with --bin to read them']);
    } finally {
      if (saved === undefined) delete process.env.GITHUB_TOKEN;
      else process.env.GITHUB_TOKEN = saved;
    }
  });

  it('says why a version could not be read: an answer without one, a fetch that failed', async () => {
    expect(await fetchLatest('cline', async () => new Response('{}'))).toEqual({
      error: expect.stringContaining('no version in the answer'),
    });
    expect(
      await fetchLatest('cline', async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      }),
    ).toEqual({ error: expect.stringContaining('ENOTFOUND') });
  });

  it('names the live tests only for the CLIs they run, as e2e/live/live.ts lists them', () => {
    const live = read('e2e/live/live.ts');
    const list = (name: string) =>
      JSON.parse(`[${new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(live)![1]!.replace(/'/g, '"')}]`);
    expect([...LIVE_ENDPOINT_CLIS].sort()).toEqual([...list('ENDPOINT_CLIS'), ...list('OPEN')].sort());
    expect([...LIVE_CLOUD_CLIS].sort()).toEqual([...list('CLOUD_CLIS')].sort());
    expect(liveCommands('antigravity')).toEqual([expect.stringContaining('E2E_LIVE_CLOUD=1')]);
    expect(liveCommands('opencode')).toEqual([expect.stringContaining('E2E_LIVE_OLLAMA')]);
  });
});

describe('the model keys Pi reads (scripts/cli-check/envKeys.ts)', () => {
  it('finds Pi’s list from its command, its package hoisted or within Pi’s, and reads the variables it names', () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'cli-check-pi-')));
    try {
      const list =
        'const keys = {\n  "qwen-token-plan": ["QWEN_TOKEN_PLAN_TEAM_API_KEY", "QWEN_TOKEN_PLAN_API_KEY"],\n  openai: "OPENAI_API_KEY",\n};';
      for (const [name, aiAt] of [
        ['hoisted', join('node_modules', '@earendil-works', 'pi-ai')],
        ['nested', join('node_modules', '@earendil-works', 'pi-coding-agent', 'node_modules', '@earendil-works', 'pi-ai')],
      ] as const) {
        const root = join(base, name);
        const cli = join(root, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle');
        mkdirSync(cli, { recursive: true });
        writeFileSync(join(cli, 'cli.js'), '');
        mkdirSync(join(root, aiAt, 'dist'), { recursive: true });
        writeFileSync(join(root, aiAt, 'dist', 'env-api-keys.js'), list);
        mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
        const bin = join(root, 'node_modules', '.bin', 'pi');
        if (process.platform === 'win32') writeFileSync(bin, '');
        else symlinkSync(join('..', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js'), bin);
        const found = process.platform === 'win32' ? piEnvKeysFile(join(cli, 'cli.js')) : piEnvKeysFile(bin);
        expect(found, name).toBe(join(root, aiAt, 'dist', 'env-api-keys.js'));
        expect(envKeysOf(readFileSync(found!, 'utf8'))).toEqual([
          'OPENAI_API_KEY',
          'QWEN_TOKEN_PLAN_API_KEY',
          'QWEN_TOKEN_PLAN_TEAM_API_KEY',
        ]);
        // Named bare (cli-check's default when it is on PATH): the one on PATH.
        if (process.platform !== 'win32')
          expect(piEnvKeysFile('pi', { PATH: join(root, 'node_modules', '.bin') }), `${name}, bare`).toBe(found);
      }
      // A global install on Windows: npm's `pi.cmd` in its own folder, Pi's packages within Pi's.
      const npm = join(base, 'npm');
      const nested = join(npm, 'node_modules', '@earendil-works', 'pi-coding-agent', 'node_modules', '@earendil-works', 'pi-ai', 'dist');
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, 'env-api-keys.js'), list);
      const shim = process.platform === 'win32' ? 'pi.cmd' : 'pi';
      writeFileSync(join(npm, shim), '');
      // Another package's version hoisted beside it is not Pi's.
      const hoisted = join(npm, 'node_modules', '@earendil-works', 'pi-ai', 'dist');
      mkdirSync(hoisted, { recursive: true });
      writeFileSync(join(hoisted, 'env-api-keys.js'), '');
      expect(piEnvKeysFile(join(npm, shim))).toBe(join(nested, 'env-api-keys.js'));
      expect(piEnvKeysFile('pi', { PATH: npm, PATHEXT: '.CMD' })).toBe(join(nested, 'env-api-keys.js'));
      expect(piEnvKeysFile(join(base, 'none'))).toBeUndefined();
      expect(piEnvKeysFile('pi', { PATH: join(base, 'none') })).toBeUndefined();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('names the variables the open agents would keep, but the cloud’s', () => {
    expect(['AWS_ACCESS_KEY_ID', 'AWS_PROFILE', 'GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'CLOUDFLARE_API_KEY'].every(cloudVar)).toBe(true);
    expect(['AWS_BEARER_TOKEN_BEDROCK', 'GOOGLE_CLOUD_API_KEY', 'MINIMAX_API_KEY'].some(cloudVar)).toBe(false);
    expect(
      keptByOpenAgents(['OPENAI_API_KEY', 'NEW_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'AWS_BEARER_TOKEN_BEDROCK'], ['OPENAI_API_KEY']),
    ).toEqual(['NEW_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK']);
  });
});

describe('getting a version apart (scripts/cli-check/obtain.ts)', () => {
  it("names where each CLI's version is for each system, from its maker", () => {
    expect(artifactFor('claude', '2.1.337', 'linux', 'x64')).toEqual({
      kind: 'npm',
      spec: '@anthropic-ai/claude-code@2.1.337',
      bin: 'node_modules/@anthropic-ai/claude-code-linux-x64/claude',
    });
    expect(artifactFor('copilot', '1.0.113', 'darwin', 'arm64')).toMatchObject({
      bin: 'node_modules/@github/copilot-darwin-arm64/copilot',
    });
    expect(artifactFor('opencode', '1.19.6', 'linux', 'x64')).toMatchObject({ bin: 'node_modules/opencode-linux-x64/bin/opencode' });
    expect(artifactFor('codex', '0.170.0', 'linux', 'x64')).toMatchObject({ bin: 'node_modules/.bin/codex' });
    expect(artifactFor('openhands', '1.16.0', 'linux', 'x64')).toEqual({
      kind: 'uv',
      spec: 'openhands==1.16.0',
      command: 'openhands',
      python: '3.12',
      with: CLI_RECIPES.openhands.method === 'uv' ? CLI_RECIPES.openhands.with : undefined,
    });
    expect(CLI_RECIPES.openhands).toMatchObject({ with: ['authlib==1.9.10'] });
    expect(artifactFor('cline', '3.0.74', 'linux', 'x64')).toMatchObject({ bin: 'node_modules/@cline/cli-linux-x64/bin/cline' });
    expect(artifactFor('goose', '1.60.1', 'linux', 'x64')).toMatchObject({
      url: 'https://github.com/aaif-goose/goose/releases/download/v1.60.1/goose-x86_64-unknown-linux-gnu.tar.bz2',
    });
    expect(artifactFor('goose', '1.60.1', 'darwin', 'arm64')).toMatchObject({
      url: expect.stringContaining('goose-aarch64-apple-darwin.tar.bz2'),
    });
    expect(artifactFor('grok', '1.0.89', 'linux', 'x64')).toMatchObject({
      url: 'https://x.ai/cli/grok-1.0.89-linux-x86_64.gz',
      format: 'gz',
    });
    expect(artifactFor('grok', '1.0.89', 'darwin', 'arm64')).toMatchObject({ url: 'https://x.ai/cli/grok-1.0.89-macos-aarch64.gz' });
    expect(artifactFor('muse', '1.4.18', 'linux', 'x64')).toEqual({ kind: 'manifest', provider: 'muse', version: '1.4.18' });
    for (const p of PROVIDERS) expect(() => artifactFor(p, CHECKED_VERSIONS[p], 'linux', 'x64')).not.toThrow();
  });

  it('runs on macOS and Linux, x64 and arm64 only', () => {
    expect(thisSystem('linux', 'x64')).toEqual({ os: 'linux', arch: 'x64' });
    expect(() => thisSystem('win32', 'x64')).toThrow('macOS and Linux only');
    expect(() => thisSystem('linux', 'ia32')).toThrow('x64 and arm64 only');
  });

  it("reads Antigravity's manifest, which names only the newest, and Muse Code's by its build", async () => {
    const answers: Record<string, unknown> = {
      'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json': {
        version: '1.5.10',
        url: 'https://g/agy.tgz',
        sha512: 'AB',
      },
      'https://api.meta.ai/muse-code/channels/muse-stable': { version: '1.4.23-R8977.1' },
      'https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.23-R8977.1&file=manifest.json': {
        artifacts: { x86_linux: { url: 'https://m/new', checksum: 'c1' } },
      },
      'https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.18-R8587.1&file=manifest.json': {
        artifacts: { x86_linux: { url: 'https://m/old', checksum: 'c0' } },
      },
    };
    const f = async (url: string) => (url in answers ? new Response(JSON.stringify(answers[url])) : new Response('no', { status: 404 }));
    expect(await manifestDownload({ kind: 'manifest', provider: 'antigravity', version: '1.5.10' }, 'linux', 'x64', f)).toEqual({
      url: 'https://g/agy.tgz',
      hash: 'sha512',
      checksum: 'AB',
      format: 'tar.gz',
      bin: 'antigravity',
    });
    await expect(manifestDownload({ kind: 'manifest', provider: 'antigravity', version: '1.5.6' }, 'linux', 'x64', f)).rejects.toThrow(
      'names only the newest, 1.5.10',
    );
    expect(await manifestDownload({ kind: 'manifest', provider: 'muse', version: '1.4.23' }, 'linux', 'x64', f)).toMatchObject({
      url: 'https://m/new',
      hash: 'sha256',
    });
    expect(MUSE_BUILDS['1.4.18']).toBe('1.4.18-R8587.1');
    expect(await manifestDownload({ kind: 'manifest', provider: 'muse', version: '1.4.18' }, 'linux', 'x64', f)).toMatchObject({
      url: 'https://m/old',
      checksum: 'c0',
    });
    await expect(manifestDownload({ kind: 'manifest', provider: 'muse', version: '1.4.20' }, 'linux', 'x64', f)).rejects.toThrow(
      'full build is not known',
    );
    // Every version checked can be had, but Antigravity's (NO_SHAPES says why).
    expect(MUSE_BUILDS[CHECKED_VERSIONS.muse]).toBeDefined();
  });

  it("refuses a download whose checksum is not its manifest's", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-check-obtain-'));
    try {
      const f = async (url: string) =>
        url.includes('manifests')
          ? new Response(JSON.stringify({ version: '1.5.10', url: 'https://g/agy.tgz', sha512: '00' }))
          : new Response('not the archive');
      await expect(obtain('antigravity', '1.5.10', dir, { os: 'linux', arch: 'x64' }, f)).rejects.toThrow(
        'its sha512 is not the one its manifest names',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the workflow's checks (scripts/cli-check/ci.ts)", () => {
  const row = (p: Provider, latest: string): VersionRow => ({
    provider: p,
    checked: CHECKED_VERSIONS[p],
    latest,
    status: versionStatus(p, CHECKED_VERSIONS[p], latest),
  });
  const withComments = (n: number, p: Provider, latest: string, comments: string[] = []) => ({
    number: n,
    title: issueTitle(row(p, latest)),
    body: issueBody(row(p, latest)),
    comments: comments.map((body) => ({ body })),
  });

  it('checks each CLI that is behind once, until that version was checked or its issue holds the report', () => {
    const codexOld = past('codex', 1);
    const codexNew = past('codex', 2);
    const claudeOld = past('claude', 1);
    const claudeNew = past('claude', 2);
    const copilotOld = past('copilot', 1);
    const copilotNew = past('copilot', 2);
    const rows = [row('claude', past('claude')), row('cline', CHECKED_VERSIONS.cline), row('pi', past('pi')), row('codex', codexNew)];
    const issues = [
      withComments(1, 'claude', past('claude')),
      withComments(2, 'pi', past('pi'), [`old\n${reportMarker('pi', past('pi'))}`]),
      // Codex's issue tells of an older version: its newest has no report yet.
      withComments(3, 'codex', codexOld, [reportMarker('codex', codexOld)]),
    ];
    expect(ciMatrix(rows, issues)).toEqual([
      { cli: 'claude', version: past('claude') },
      { cli: 'codex', version: codexNew },
    ]);
    // No issue yet: still checked. The report step opens one for CLIs with readable release notes,
    // and only on a problem for the others.
    expect(ciMatrix([row('grok', '1.0.89')], [])).toEqual([{ cli: 'grok', version: '1.0.89' }]);
    // A version already settled (including a readable-notes CLI whose issue was closed by hand) is
    // not checked again until a newer version comes out.
    expect(ciMatrix([row('grok', '1.0.89')], [], [{ cli: 'grok', version: '1.0.89' }])).toEqual([]);
    expect(ciMatrix([row('claude', claudeOld)], [], [{ cli: 'claude', version: claudeOld }])).toEqual([]);
    expect(ciMatrix([row('claude', claudeNew)], [], [{ cli: 'claude', version: claudeOld }])).toEqual([
      { cli: 'claude', version: claudeNew },
    ]);
    // A source that names an older version than the one remembered, or than the open issue tells of,
    // is not checked. Another build of the same numbers still is.
    expect(ciMatrix([row('copilot', copilotOld)], [], [{ cli: 'copilot', version: copilotNew }])).toEqual([]);
    expect(ciMatrix([row('copilot', copilotOld)], [withComments(137, 'copilot', copilotNew)])).toEqual([]);
    expect(ciMatrix([row('grok', '999.0.1-bbbb')], [], [{ cli: 'grok', version: '999.0.1-aaaa' }])).toEqual([
      { cli: 'grok', version: '999.0.1-bbbb' },
    ]);
    // On a pull request: every CLI's newest, behind or not.
    expect(
      ciMatrix(
        [row('claude', past('claude')), row('cline', CHECKED_VERSIONS.cline), { provider: 'muse', checked: '1.4.18', status: 'unknown' }],
        'pull_request',
      ),
    ).toEqual([
      { cli: 'claude', version: past('claude') },
      { cli: 'cline', version: CHECKED_VERSIONS.cline },
    ]);
  });

  const report = (o: Partial<Report> = {}): Report => ({
    cli: 'codex',
    version: '0.170.0',
    checked: '0.167.0',
    against: true,
    exit: 0,
    text: '== 2. Codex\n  same shape\n- #60848 Enable tool declarations @akira-oai\n```js\nx\n```\n\u001b[31mred\u001b[0m',
    system: 'Linux (x64)',
    ...o,
  });

  it('posts a report in a fence nothing in it can end, so that its @names notify nobody, with its marker', () => {
    const c = reportComment(report());
    expect(c.startsWith('### OpenAI Codex 0.170.0, checked on Linux (x64)')).toBe(true);
    expect(c).toContain('against 0.167.0, which it ran there too');
    expect(c).toContain('found nothing new');
    expect(c).toContain('````text\n== 2. Codex');
    expect(c).toContain('@akira-oai\n```js');
    expect(c.split('@akira-oai').length - 1).toBe(1);
    expect(c).not.toContain('\u001b[');
    expect(c.trimEnd().endsWith(reportMarker('codex', '0.170.0'))).toBe(true);
    expect(fenced('a ````` b')).toMatch(/^``````text\n/);
    expect(
      reportComment(report({ exit: 1, text: '== 2. Codex\n  not installed, or it did not say its version: nothing more to ask' })),
    ).toContain('found something to look at');
    expect(reportComment(report({ error: 'HTTP 404', exit: undefined, text: '' }))).toContain('could not be checked: HTTP 404');
    expect(reportComment(report({ against: false, againstError: 'cannot be had' }))).toContain(
      'recorded on another system (0.167.0 could not be compared with here: cannot be had)',
    );
    expect(reportComment(report({ text: 'x'.repeat(70_000) })).length).toBeLessThan(65_536);
  });

  it('says before the folded report whether layers 2 and 3 failed, removed something, or only added fields', () => {
    const notes = '\n== 4. Codex: what its release notes say\n  ! - Removed the sandbox @someone\n';
    const onlyNew = report({
      exit: 1,
      text:
        '== 3. Codex\n  ok   reply\n  7 of 7 scenarios passed\n  shapes:\n      + config.daybreak_program_propagation:boolean\n      + config.daybreak_program_propagation:boolean\n' +
        notes,
    });
    expect(triageReport(onlyNew.text)).toMatchObject({ failures: [], removed: [], added: 1, scenariosPassed: true });
    const added = reportComment(onlyNew);
    expect(added).toContain('found only new fields (1). Every scenario that ran passed.');
    expect(added).toContain('Read the release notes');
    expect(added.split('@someone').length - 1).toBe(1);

    const gone = report({
      exit: 1,
      text:
        '== 2. Copilot\n    probe: differs\n      - flag --plain-diff (its help no longer lists it)\n== 3. Copilot\n  7 of 7 scenarios passed\n      + session/update:name=rubber-duck\n' +
        notes,
    });
    const removed = reportComment(gone);
    expect(removed).toContain('found something removed, and 1 new field. Every scenario that ran passed.');
    expect(removed).toContain('```text\n- flag --plain-diff (its help no longer lists it)\n```');
    expect(removed).toContain('Look at what was removed');
    expect(removed.indexOf('--plain-diff')).toBeLessThan(removed.indexOf('<details>'));

    const failed = report({
      exit: 1,
      text:
        '== 3. Claude Code\n  FAIL read-only-write\n       ✗ SECURITY: a write in read-only went through\n      - flag --old\n  6 of 7 scenarios passed\n' +
        notes,
    });
    const bad = reportComment(failed);
    expect(bad).toContain('found a failed check');
    expect(bad).toContain('FAIL read-only-write');
    expect(bad).toContain('✗ SECURITY: a write in read-only went through');
    expect(bad).toContain('- flag --old');
    expect(bad).toContain('The report below has the rest.');
    expect(bad).not.toContain('move it forward');

    const fresh = report({
      cli: 'antigravity',
      exit: 1,
      text: '== 2. Antigravity\n    probe: none saved for Antigravity\n== 3. Antigravity\n  7 of 7 scenarios passed\n',
    });
    expect(reportComment(fresh)).toContain(
      "no saved shape to compare with, so this version's shape is all new. Every scenario that ran passed.",
    );

    const stopped = report({ exit: 1, text: '\n  STOPPED: Codex says it is signed in.\n' });
    expect(reportComment(stopped)).toContain('The check stopped before it finished.');
    expect(reportComment(stopped)).toContain('STOPPED: Codex says it is signed in.');
  });

  const cleanClose = 'Layers 2 and 3 found nothing that needs a change, so this issue is closed.';

  it('opens (or appends to) an issue for CLIs with readable release notes, and only on problems for the others', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    const issues = [
      withComments(9, 'codex', '0.170.0', [reportMarker('codex', '0.169.0')]),
      withComments(8, 'grok', '1.0.80'),
      withComments(7, 'claude', '2.1.337', [reportMarker('claude', '2.1.337')]),
    ];
    let nextIssue = 142;
    const gh = async (args: string[], stdin?: string) => {
      calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
      if (args[1] === 'list') return JSON.stringify(issues);
      if (args[1] === 'create') return `https://github.com/Agentic-System-Lab/harness-relay/issues/${nextIssue++}\n`;
      return '';
    };
    const removed = report({
      cli: 'muse',
      version: '1.4.30',
      checked: '1.4.28',
      exit: 1,
      text: '== 2. Muse Code\n      - flag --plain-diff (its help no longer lists it)\n== 4. Muse Code\n  ! - Removed the sandbox @someone\n',
    });
    const { lines, seen } = await postReports(
      [
        report(),
        report({ cli: 'grok', version: '1.0.80', checked: '1.0.77' }),
        report({ cli: 'claude', version: '2.1.337' }),
        report({ cli: 'pi', version: '1.5.2' }),
        report({ cli: 'muse', version: '1.4.29', checked: '1.4.28' }),
        removed,
      ],
      gh,
    );
    expect(lines).toEqual([
      'OpenAI Codex 0.170.0: reported in #9',
      'xAI Grok 1.0.80: closed #8',
      'Anthropic Claude Code 2.1.337: already reported in #7',
      'Pi 1.5.2: opened #142',
      'Meta Muse Code 1.4.29: no issue opened',
      'Meta Muse Code 1.4.30: opened #143',
    ]);
    expect(calls.map((c) => c.args.slice(0, 3).join(' '))).toEqual([
      'issue list --label',
      'issue comment 9',
      'issue close 8',
      'issue create --title',
      'issue comment 142',
      'issue create --title',
      'issue comment 143',
    ]);
    expect(calls[1]!.stdin).toContain(reportMarker('codex', '0.170.0'));
    expect(calls[2]!.args).toEqual(['issue', 'close', '8', '--comment', cleanClose]);
    expect(calls[3]!.stdin).toContain('opens this issue for each new version of a CLI with readable release notes');
    expect(calls[4]!.stdin).toContain(reportMarker('pi', '1.5.2'));
    expect(calls[6]!.stdin).toContain(reportMarker('muse', '1.4.30'));
    expect(calls[6]!.stdin).toContain('found something removed');
    expect(calls[6]!.stdin!.split('@someone').length - 1).toBe(1);
    expect(seen).toEqual([
      { cli: 'claude', version: '2.1.337' },
      { cli: 'codex', version: '0.170.0' },
      { cli: 'grok', version: '1.0.80' },
      { cli: 'muse', version: '1.4.30' },
      { cli: 'pi', version: '1.5.2' },
    ]);
    await expect(postReports([removed], async (args) => (args[1] === 'list' ? '[]' : ''))).rejects.toThrow('did not print an issue number');
  });

  it('stacks multiple reports for the same coding agent onto one issue, deduplicates same version, and never comments on a closed issue', async () => {
    const calls: { args: string[]; stdin?: string }[] = [];
    let nextIssue = 201;
    const gh = async (args: string[], stdin?: string) => {
      calls.push({ args, ...(stdin !== undefined ? { stdin } : {}) });
      if (args[1] === 'list') return JSON.stringify([withComments(8, 'grok', '1.0.80')]);
      if (args[1] === 'create') return `https://github.com/Agentic-System-Lab/harness-relay/issues/${nextIssue++}\n`;
      return '';
    };
    const { lines } = await postReports(
      [
        report({ cli: 'claude', version: '2.1.347' }),
        report({ cli: 'claude', version: '2.1.347' }),
        report({ cli: 'claude', version: '2.1.348' }),
        report({ cli: 'grok', version: '1.0.80', checked: '1.0.77', exit: 0 }),
        report({ cli: 'grok', version: '1.0.81', checked: '1.0.77', exit: 1, text: '== 2. Grok\n      - flag --old\n' }),
      ],
      gh,
    );
    expect(lines).toEqual([
      'Anthropic Claude Code 2.1.347: opened #201',
      'Anthropic Claude Code 2.1.347: already reported in #201',
      'Anthropic Claude Code 2.1.348: reported in #201',
      'xAI Grok 1.0.80: closed #8',
      'xAI Grok 1.0.81: opened #202',
    ]);
    expect(calls.map((c) => c.args.slice(0, 3).join(' '))).toEqual([
      'issue list --label',
      'issue create --title',
      'issue comment 201',
      'issue comment 201',
      'issue close 8',
      'issue create --title',
      'issue comment 202',
    ]);
  });

  it('keeps open issues for CLIs with readable release notes, and closes clean ones for CLIs without', async () => {
    const calls: string[][] = [];
    const old = (num: number, p: Provider, version: string, reportText: string, lead: string) =>
      withComments(num, p, version, [
        `### ${p}\n\nChecked. ${lead}\n\n<details><summary>The report</summary>\n\n\`\`\`text\n${reportText}\n\`\`\`\n\n</details>\n\n${reportMarker(p, version)}`,
      ]);
    const issues = [
      old(
        132,
        'claude',
        '2.1.338',
        '== 2. Claude\n      + config.x:boolean\n== 3. Claude\n  7 of 7 scenarios passed\n== 4. Claude\n  ! - Removed the sandbox @someone\n',
        'It found something to look at: the report says what, layer by layer.',
      ),
      old(
        135,
        'muse',
        '1.4.29',
        '== 2. Muse Code\n      + config.x:boolean\n== 3. Muse Code\n  7 of 7 scenarios passed\n',
        'It found something to look at: the report says what, layer by layer.',
      ),
      old(
        137,
        'grok',
        '1.0.90',
        '== 2. Grok\n      - flag --plain-diff (its help no longer lists it)\n',
        'It found something to look at: the report says what, layer by layer.',
      ),
    ];
    const gh = async (args: string[]) => {
      calls.push(args);
      return args[1] === 'list' ? JSON.stringify(issues) : '';
    };
    expect(commentIsWorthy(issues[0]!.comments[0]!.body)).toBe(true);
    expect(commentIsWorthy(issues[1]!.comments[0]!.body)).toBe(false);
    expect(commentIsWorthy(issues[2]!.comments[0]!.body)).toBe(true);
    expect(commentIsWorthy(reportMarker('grok', '1.0.80'))).toBe(true);
    // Modern clean reportComment ("found nothing new"): readable-notes CLIs stay open, no-notes CLIs close.
    expect(commentIsWorthy(reportComment(report({ cli: 'codex', exit: 0 })))).toBe(true);
    expect(commentIsWorthy(reportComment(report({ cli: 'grok', exit: 0 })))).toBe(false);
    expect(commentIsWorthy('Checked. Layers 2 and 3 found nothing new.', 'claude')).toBe(true);
    expect(commentIsWorthy('Checked. Layers 2 and 3 found nothing new.', 'grok')).toBe(false);
    const { lines, seen } = await postReports([], gh, [{ cli: 'pi', version: '1.5.2' }]);
    expect(lines).toEqual(['Meta Muse Code 1.4.29: closed #135']);
    expect(calls.map((c) => c.slice(0, 3).join(' '))).toEqual(['issue list --label', 'issue close 135']);
    expect(calls[1]).toEqual(['issue', 'close', '135', '--comment', cleanClose]);
    expect(seen).toEqual([
      { cli: 'claude', version: '2.1.338' },
      { cli: 'grok', version: '1.0.90' },
      { cli: 'muse', version: '1.4.29' },
      { cli: 'pi', version: '1.5.2' },
    ]);
    // An older comment does not replace a version this run, or a previous run, already settled.
    const again = await postReports([], gh, [{ cli: 'claude', version: '2.1.340' }]);
    expect(again.seen.find((s) => s.cli === 'claude')).toEqual({ cli: 'claude', version: '2.1.340' });
  });

  it('does not close an issue that tells of a newer version when a source names an older one', async () => {
    const calls: string[][] = [];
    const oldClean =
      '### Muse Code\n\nChecked. It found something to look at: the report says what, layer by layer.\n\n<details><summary>The report</summary>\n\n```text\n== 2. Muse Code\n      + session/update:name=rubber-duck\n== 3. Muse Code\n  7 of 7 scenarios passed\n```\n\n</details>\n\n' +
      reportMarker('muse', '1.4.30');
    const issue = withComments(137, 'muse', '1.4.31', [oldClean]);
    const gh = async (args: string[]) => {
      calls.push(args);
      return args[1] === 'list' ? JSON.stringify([issue]) : '';
    };
    const lagged = report({
      cli: 'muse',
      version: '1.4.29',
      checked: '1.4.28',
      exit: 0,
      text: '== 2. Muse Code\n  same shape\n== 3. Muse Code\n  7 of 7 scenarios passed\n',
    });
    const { lines, seen } = await postReports([lagged], gh, [{ cli: 'muse', version: '1.4.31' }]);
    expect(lines).toEqual(['Meta Muse Code 1.4.29: left #137, which tells of 1.4.31']);
    expect(calls.map((c) => c[1])).toEqual(['list']);
    expect(seen).toEqual([{ cli: 'muse', version: '1.4.31' }]);
    // The same numbers with another build replace the one remembered.
    const grokBuild = report({
      cli: 'grok',
      version: '1.0.91-bbbb',
      checked: '1.0.90-aaaa',
      exit: 0,
      text: '== 2. Grok\n  same shape\n',
    });
    const replaced = await postReports([grokBuild], async (args) => (args[1] === 'list' ? '[]' : ''), [
      { cli: 'grok', version: '1.0.91-aaaa' },
    ]);
    expect(replaced.seen).toEqual([{ cli: 'grok', version: '1.0.91-bbbb' }]);
    // No report this call: an older not-worthy comment does not close an issue that tells of a newer version.
    const settled = await postReports([], gh);
    expect(settled.lines).toEqual([]);
    expect(calls.filter((c) => c[1] === 'close')).toEqual([]);
  });

  it('reads the memory from the newest success that was not a pull request', () => {
    const runs = [
      { databaseId: 30, event: 'pull_request' },
      { databaseId: 20, event: 'workflow_dispatch' },
      { databaseId: 10, event: 'schedule' },
    ];
    expect(previousSeenRun(runs)).toBe(20);
    expect(previousSeenRun([{ databaseId: 30, event: 'pull_request' }])).toBeUndefined();
    expect(previousSeenRun([])).toBeUndefined();
    expect(previousSeenRun(null)).toBeUndefined();
    expect(previousSeenRun([{ event: 'schedule' }, { databaseId: 0, event: 'schedule' }, { databaseId: 4, event: 'schedule' }])).toBe(4);
  });

  it('classifies report worthiness and reads settled versions across policy changes', () => {
    expect(PROVIDERS.filter((p) => !hasReadableNotes(p))).toEqual(['grok', 'muse']);
    expect(hasReadableNotes('claude')).toBe(true);
    expect(hasReadableNotes('codex')).toBe(true);
    expect(hasReadableNotes('antigravity')).toBe(true);
    expect(hasReadableNotes('grok')).toBe(false);
    expect(hasReadableNotes('muse')).toBe(false);
    // Readable release notes: every new version is worthy even when layers 2 and 3 are clean.
    expect(reportIsWorthy(report({ cli: 'codex', exit: 0 }))).toBe(true);
    expect(reportIsWorthy(report({ cli: 'pi', exit: 1, text: '== 2. x\n      + config.a:boolean\n  7 of 7 scenarios passed\n' }))).toBe(
      true,
    );
    // No readable release notes (grok, muse): only failures, removals or errors are worthy.
    expect(reportIsWorthy(report({ cli: 'grok', exit: 0 }))).toBe(false);
    expect(reportIsWorthy(report({ cli: 'grok', exit: 1, text: '== 2. x\n      + config.a:boolean\n  7 of 7 scenarios passed\n' }))).toBe(
      false,
    );
    expect(reportIsWorthy(report({ cli: 'muse', exit: 1, text: '== 2. x\n    probe: none saved\n  7 of 7 scenarios passed\n' }))).toBe(
      false,
    );
    expect(reportIsWorthy(report({ cli: 'grok', exit: 1, text: '== 2. x\n      - flag --plain-diff\n' }))).toBe(true);
    expect(reportIsWorthy(report({ cli: 'muse', exit: 1, text: '== 3. x\n  FAIL read-only-write\n' }))).toBe(true);
    expect(reportIsWorthy(report({ cli: 'grok', error: 'HTTP 404', exit: undefined, text: '' }))).toBe(true);
    expect(reportIsWorthy(report({ cli: 'muse', exit: undefined, text: '' }))).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'cli-check-seen-'));
    try {
      expect(readSeen(undefined)).toEqual([]);
      expect(readSeen(join(dir, 'missing.json'))).toEqual([]);
      writeFileSync(join(dir, 'bad.json'), '{');
      expect(readSeen(join(dir, 'bad.json'))).toEqual([]);
      writeFileSync(
        join(dir, 'seen.json'),
        seenText([
          { cli: 'pi', version: '1.5.2' },
          { cli: 'grok', version: '1.0.80' },
          { cli: 'nope' as Report['cli'], version: 'x' },
        ]),
      );
      expect(JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8'))).toMatchObject({ policy: SEEN_POLICY });
      expect(readSeen(join(dir, 'seen.json'))).toEqual([
        { cli: 'grok', version: '1.0.80' },
        { cli: 'pi', version: '1.5.2' },
      ]);
      // Legacy seen.json (before SEEN_POLICY): drops readable-notes CLIs once so they get checked and opened, keeps no-notes CLIs.
      writeFileSync(
        join(dir, 'legacy.json'),
        JSON.stringify({
          seen: [
            { cli: 'claude', version: '2.1.348' },
            { cli: 'grok', version: '1.0.80' },
            { cli: 'muse', version: '1.4.29' },
            { cli: 'pi', version: '1.10.0' },
          ],
        }),
      );
      expect(readSeen(join(dir, 'legacy.json'))).toEqual([
        { cli: 'grok', version: '1.0.80' },
        { cli: 'muse', version: '1.4.29' },
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs what it downloads with a token that reads only, and posts from another job', () => {
    const wf = read('.github/workflows/cli-versions.yml');
    const jobs = jobsIn(wf);
    expect([...jobs.keys()]).toEqual(['versions', 'newest', 'check', 'check-macos', 'check-tools', 'report']);
    for (const runnerJob of ['check', 'check-macos', 'check-tools'] as const) {
      const body = jobs.get(runnerJob)!;
      expect(body, runnerJob).toMatch(/permissions:\s*\n\s*contents: read\s*\n\s*strategy:/);
      expect(body, runnerJob).not.toMatch(/issues: write|GH_TOKEN|GITHUB_TOKEN|secrets\./);
    }
    expect(jobs.get('newest')).not.toMatch(/issues: write/);
    expect(jobs.get('report')).toMatch(/issues: write/);
    expect(jobs.get('report')).toMatch(/actions: read/);
    expect(jobs.get('versions')).toMatch(/actions: read/);
    expect(jobs.get('report')).toMatch(/needs\.versions\.result == 'success'/);
    expect(wf).toContain('name: cli-check-seen');
    expect(wf).toContain('CLI_CHECK_SEEN:');
    expect(wf).toContain('--json databaseId,event | npx tsx scripts/cli-check/ci.ts seen-run');
    expect(wf).not.toContain('--json databaseId --jq');
    expect(jobs.get('check')).toContain('run: npx tsx scripts/cli-check/ci.ts check "$CLI" "$VERSION"');
    expect(jobs.get('check-macos')).toContain('runs-on: macos-latest');
    expect(jobs.get('check-macos')).toContain('run: npx tsx scripts/cli-check/ci.ts check "$CLI" "$VERSION"');
    expect(jobs.get('check-tools')).toContain('run: npx tsx scripts/cli-check/ci.ts tool-check "$TOOL" "$VERSION"');
    expect(wf).toMatch(/^permissions: \{\}$/m);
    for (const [name, text] of jobs) expect(text, name).toMatch(/persist-credentials: false/);
  });

  it('tracks pinned non-agent binaries in layer 1 and manages their issues idempotently (scripts/cli-check/tools.ts)', async () => {
    expect(PINNED_TOOLS).toEqual(['whisper', 'sherpa', 'ollaya', 'gh', 'pwsh']);
    // whisper.cpp publishes its binary `bNNNN` builds as `prerelease: true` while `v1.x.y` releases have no binary assets.
    expect(pinnedToolApiUrl('whisper')).toContain('/ggml-org/whisper.cpp/releases?per_page=30');
    expect(
      readPinnedRelease(
        'whisper',
        JSON.stringify([
          { tag_name: 'v1.9.6', prerelease: false, draft: false, assets: [] },
          { tag_name: 'b5600', prerelease: true, draft: false, assets: [{ name: 'whisper-bin-ubuntu-x64.tar.gz' }] },
          { tag_name: 'b5700', prerelease: true, draft: false, assets: [] },
          { tag_name: 'b5800', prerelease: true, draft: true, assets: [{ name: 'whisper-bin-ubuntu-x64.tar.gz' }] },
          { tag_name: 'b5480', prerelease: false, draft: false, assets: [{ name: 'whisper-bin-ubuntu-x64.tar.gz' }] },
        ]),
      ),
    ).toBe('b5600');
    expect(compareToolVersions('build', 'b5600', 'b5454')).toBeGreaterThan(0);
    expect(pinnedToolStatus('whisper', 'b5454', 'b5600')).toBe('behind');
    expect(pinnedToolStatus('whisper', 'b5454', 'b5454')).toBe('current');

    // Semver tools preserve `v` prefix when checked starts with `v` (`sherpa`, `ollaya`) and strip it for `gh` / `pwsh`.
    // sherpa-onnx publishes non-semver tags (`nightly`, `mt-models`, `tts-models`, ...) ahead of `vX.Y.Z`, so it lists recent releases.
    expect(pinnedToolApiUrl('sherpa')).toContain('/k2-fsa/sherpa-onnx/releases?per_page=30');
    expect(
      readPinnedRelease(
        'sherpa',
        JSON.stringify([
          { tag_name: 'nightly', prerelease: false, draft: false, assets: [{ name: 'a.tar.bz2' }] },
          { tag_name: 'mt-models', prerelease: false, draft: false, assets: [{ name: 'm.tar.bz2' }] },
          { tag_name: 'v2.0.5', prerelease: false, draft: true, assets: [{ name: 'sherpa-onnx-v2.0.5-linux-x64-shared.tar.bz2' }] },
          { tag_name: 'v2.0.6', prerelease: false, draft: false, assets: [] },
          { tag_name: 'v2.0.4', prerelease: false, draft: false, assets: [{ name: 'sherpa-onnx-v2.0.4-linux-x64-shared.tar.bz2' }] },
          { tag_name: 'v2.0.3', prerelease: false, draft: false, assets: [{ name: 'sherpa-onnx-v2.0.3-linux-x64-shared.tar.bz2' }] },
        ]),
      ),
    ).toBe('v2.0.4');
    expect(readPinnedRelease('sherpa', JSON.stringify({ tag_name: 'v2.1.0', prerelease: false, draft: false }))).toBe('v2.1.0');
    expect(readPinnedRelease('gh', JSON.stringify({ tag_name: 'v2.108.0', prerelease: false, draft: false }))).toBe('2.108.0');
    expect(readPinnedRelease('pwsh', JSON.stringify({ tag_name: 'v7.6.11', prerelease: false, draft: false }))).toBe('7.6.11');
    expect(readPinnedRelease('ollaya', JSON.stringify({ tag_name: 'v0.19.0-rc1', prerelease: true, draft: false }))).toBeUndefined();

    // pinnedToolRow with injected fetch
    const row = await pinnedToolRow(
      'gh',
      async () => new Response(JSON.stringify({ tag_name: 'v2.109.0', prerelease: false, draft: false }), { status: 200 }),
      '2.105.0',
    );
    expect(row).toEqual({ tool: 'gh', checked: '2.105.0', latest: '2.109.0', status: 'behind' });
    expect(pinnedToolLine(row)).toContain('GitHub CLI (gh)');

    // Idempotent issue planner: create, update, ignore lag, skip manually closed, close on catch-up
    const behind: PinnedToolRow = { tool: 'sherpa', checked: 'v2.0.3', latest: 'v2.1.0', status: 'behind' };
    const sherpaBody = toolIssueBody(behind);
    expect(sherpaBody).toContain('SHERPA_BUILDS');
    expect(sherpaBody).toContain('TTS_SHERPA_BUILDS');
    expect(sherpaBody).toContain('sherpa-onnx-offline-tts');
    expect(sherpaBody).toContain('test/tts.test.ts');
    const created = planToolIssue(behind, []);
    expect(created).toHaveLength(1);
    expect(created[0]!.kind).toBe('create');
    expect(created[0]!.kind === 'create' && parseToolMarker(created[0]!.body, 'sherpa')).toBe('v2.1.0');

    // Manually closed for v2.1.0 -> not reopened for v2.1.0, reopened for v2.2.0
    const closedIssue = { number: 10, title: toolIssueTitle(behind), body: toolMarker('sherpa', 'v2.1.0'), state: 'CLOSED' };
    expect(planToolIssue(behind, [closedIssue])).toEqual([]);
    expect(planToolIssue({ ...behind, latest: 'v2.2.0' }, [closedIssue]).map((a) => a.kind)).toEqual(['create']);

    // Open issue updated when newer version arrives; closed once checked catches up
    const openIssue = { number: 11, title: toolIssueTitle(behind), body: toolMarker('sherpa', 'v2.1.0'), state: 'OPEN' };
    const updated = planToolIssue({ ...behind, latest: 'v2.2.0' }, [openIssue]);
    expect(updated).toHaveLength(1);
    expect(updated[0]).toMatchObject({ kind: 'update', number: 11 });
    const closed = planToolIssue({ tool: 'sherpa', checked: 'v2.1.0', latest: 'v2.1.0', status: 'current' }, [openIssue]);
    expect(closed).toEqual([{ kind: 'close', number: 11, comment: 'Harness Relay pins sherpa-onnx v2.1.0 now, the newest.' }]);

    // keepToolIssue dry-run does not mutate
    const ghCalls: string[][] = [];
    const dryLines = await keepToolIssue(behind, true, async (args) => {
      ghCalls.push(args);
      return '[]';
    });
    expect(ghCalls.map((c) => c[1])).toEqual(['list']);
    expect(dryLines[0]).toContain('Would have: Opened an issue');
    expect(PINNED_TOOL_SPECS.whisper.checked).toBe(checkedToolVersion('whisper'));
  });

  it('verifies Layer 2 external-tool binary contracts, Ollama loopback HTTP probe, artifacts, and shapes (scripts/cli-check/toolProbe.ts)', async () => {
    // 1. Contract checks across all 7 tools (passing & failing)
    const cuaOk = evaluateToolContract(
      'cua',
      'cua 0.31.22\n',
      'Usage: cua [options]\n  --version\nCommands:\n  sb   sandbox\n  mcp  mcp server',
    );
    expect(cuaOk.version).toBe('0.31.22');
    expect(cuaOk.checks.every((c) => c.ok)).toBe(true);

    const cuaBroken = evaluateToolContract('cua', 'oops\n', 'Usage: cua\nCommands:\n  sb');
    expect(cuaBroken.checks.some((c) => !c.ok && c.what.includes('mcp'))).toBe(true);
    expect(cuaBroken.checks.some((c) => !c.ok && c.what.includes('version'))).toBe(true);

    const whisperHelp =
      'usage: whisper-server --model M --host H --port P --request-path /x --public /d --threads 4 --no-timestamps --suppress-nst';
    expect(evaluateToolContract('whisper', undefined, whisperHelp).checks.every((c) => c.ok)).toBe(true);
    expect(evaluateToolContract('whisper', undefined, 'usage: whisper-server --model M').checks.some((c) => !c.ok)).toBe(true);

    const sherpaHelp =
      '--print-args --clustering.cluster-threshold --segmentation.num-threads --embedding.num-threads --segmentation.pyannote-model --embedding.model';
    expect(toolFlagsOf(sherpaHelp)).toContain('--segmentation.pyannote-model');
    expect(evaluateToolContract('sherpa', undefined, sherpaHelp).checks.every((c) => c.ok)).toBe(true);

    const sherpaTtsHelp = SHERPA_TTS_REQUIRED_FLAGS.map((f) => `${f}=val`).join(' ');
    const sherpaTtsOk = evaluateSherpaTtsContract(sherpaTtsHelp);
    expect(sherpaTtsOk.checks.every((c) => c.ok)).toBe(true);
    expect(sherpaTtsOk.results['tts:sherpa-onnx-offline-tts']).toContain('flag:--kokoro-lexicon=ok');
    expect(sherpaTtsOk.results['tts:sherpa-onnx-offline-tts']).toContain('flag:--tts-rule-fsts=ok');
    const sherpaMerged = evaluateToolContract('sherpa', undefined, sherpaHelp, sherpaTtsOk);
    expect(sherpaMerged.shape.flags).toContain('--kokoro-model');
    expect(sherpaMerged.shape.flags).toContain('--segmentation.pyannote-model');
    const sherpaTtsBroken = evaluateSherpaTtsContract('--kokoro-model=m --sid=0');
    expect(sherpaTtsBroken.checks.some((c) => !c.ok && c.what.includes('--kokoro-lexicon'))).toBe(true);

    const ghOk = evaluateToolContract('gh', 'gh version 2.105.0 (2026-10-01)\n', 'Usage: gh --version\nCommands:\n  auth\n  api\n  gist');
    expect(ghOk.version).toBe('2.105.0');
    expect(ghOk.checks.every((c) => c.ok)).toBe(true);

    const ollamaOk = evaluateToolContract('ollama', 'ollama version is 0.40.24\n', 'Usage: ollama --version\nCommands:\n  serve\n  pull');
    expect(ollamaOk.version).toBe('0.40.24');
    expect(ollamaOk.checks.every((c) => c.ok)).toBe(true);

    // PowerShell uses single-dash flags (`-NoProfile`, `-NonInteractive`, `-Command`)
    const pwshHelp = 'Usage: pwsh [-NoProfile] [-NonInteractive] [-Command <cmd>] [-Version]';
    expect(toolFlagsOf(pwshHelp, 'pwsh')).toEqual(['-Command', '-NoProfile', '-NonInteractive', '-Version']);
    const pwshOk = evaluateToolContract('pwsh', 'PowerShell 7.6.10\n', pwshHelp);
    expect(pwshOk.version).toBe('7.6.10');
    expect(pwshOk.checks.every((c) => c.ok)).toBe(true);
    expect(evaluateToolContract('pwsh', 'PowerShell 7.6.10\n', 'Usage: pwsh [-Version]').checks.some((c) => !c.ok)).toBe(true);

    // 2. Real loopback HTTP probe of Ollama endpoints (zero models)
    const { createServer } = await import('node:http');
    const srv = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/version') return void res.end(JSON.stringify({ version: '0.40.24' }));
      if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [] }));
      if (req.url === '/api/ps') return void res.end(JSON.stringify({ models: [] }));
      if (req.url === '/v1/models') return void res.end(JSON.stringify({ object: 'list', data: [] }));
      res.writeHead(404).end('{}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    try {
      const port = (srv.address() as { port: number }).port;
      const httpProbe = await probeOllamaServer(`http://127.0.0.1:${port}`);
      expect(httpProbe.serverVersion).toBe('0.40.24');
      expect(httpProbe.checks.every((c) => c.ok)).toBe(true);
      expect(httpProbe.results['http:/api/version']).toContain('version:string');
      expect(httpProbe.results['http:/v1/models']).toContain('data:[]');
    } finally {
      srv.close();
    }

    // Broken Ollama server fails contract cleanly
    const brokenProbe = await probeOllamaServer('http://127.0.0.1:1', async () => new Response('{"bad":true}', { status: 200 }));
    expect(brokenProbe.checks.every((c) => !c.ok)).toBe(true);

    // 3. Artifact URLs across OS/arch and SHA-256 verification
    expect(toolArtifactFor('cua', '0.31.22', 'linux', 'x64').url).toContain('cua-cli-0.31.22-linux-x64.tar.gz');
    expect(toolArtifactFor('ollama', '0.40.24', 'linux', 'x64').format).toBe('tar.zst');
    expect(toolArtifactFor('ollama', '0.40.24', 'darwin', 'arm64').url).toContain('ollama-darwin.tgz');
    expect(toolArtifactFor('whisper', 'b5454', 'linux', 'x64').url).toContain('whisper-bin-ubuntu-x64.tar.gz');
    expect(toolArtifactFor('sherpa', 'v2.0.3', 'linux', 'x64').url).toContain('sherpa-onnx-v2.0.3-linux-x64-shared.tar.bz2');
    expect(toolArtifactFor('sherpa', 'v2.0.3', 'darwin', 'arm64').url).toContain('sherpa-onnx-v2.0.3-osx-arm64-shared.tar.bz2');
    expect(toolArtifactFor('sherpa', 'v2.0.3', 'linux', 'x64').format).toBe('tar.bz2');
    expect(toolArtifactFor('ollaya', 'v0.18.0', 'linux', 'x64').format).toBe('tar.zst');
    expect(toolArtifactFor('gh', '2.105.0', 'linux', 'x64').url).toContain('gh_2.105.0_linux_amd64.tar.gz');
    expect(toolArtifactFor('pwsh', '7.6.10', 'linux', 'x64').url).toContain('powershell-7.6.10-linux-x64.tar.gz');

    const dlDir = mkdtempSync(join(tmpdir(), 'relay-tool-dl-'));
    try {
      await expect(
        obtainTool(
          'cua',
          '0.31.22',
          dlDir,
          { os: 'linux', arch: 'x64' },
          async () => new Response('bad-archive', { status: 200 }),
          'f'.repeat(64),
        ),
      ).rejects.toThrow(/SHA-256 mismatch/);

      // 3b. probeExternalTool('sherpa', ...) checks both diarization and sibling TTS binary (non-Windows)
      if (process.platform !== 'win32') {
        const fakeSherpaBinDir = join(dlDir, 'sherpa', 'bin');
        mkdirSync(fakeSherpaBinDir, { recursive: true });
        const diarBin = join(fakeSherpaBinDir, 'sherpa-onnx-offline-speaker-diarization');
        const ttsBin = join(fakeSherpaBinDir, 'sherpa-onnx-offline-tts');
        writeFileSync(diarBin, `#!/bin/sh\necho "${sherpaHelp}"\n`);
        chmodSync(diarBin, 0o755);
        // Without sibling TTS binary -> fails with explicit missing-TTS check
        const missingTts = await probeExternalTool('sherpa', diarBin);
        expect(missingTts.checks.some((c) => !c.ok && c.what.includes('sibling TTS binary missing'))).toBe(true);
        // With sibling TTS binary -> both diarization and TTS checks pass
        writeFileSync(ttsBin, `#!/bin/sh\necho "${sherpaTtsHelp}"\n`);
        chmodSync(ttsBin, 0o755);
        const bothOk = await probeExternalTool('sherpa', diarBin);
        expect(bothOk.checks.every((c) => c.ok)).toBe(true);
        expect(bothOk.shape.results?.['tts:sherpa-onnx-offline-tts']).toContain('flag:--kokoro-model=ok');
      }

      // 4. Shape recording & diffing (`--record` / `--against`)
      const recFile = join(dlDir, 'cua.json');
      const rec = formatToolProbeReport(cuaOk, { record: recFile });
      expect(rec.exit).toBe(0);
      const baseline = readRecordedTool(recFile, 'cua');
      expect(formatToolProbeReport(cuaOk, { against: baseline }).exit).toBe(0);
      expect(formatToolProbeReport(cuaBroken, { against: baseline }).exit).toBe(1);
      expect(() => readRecordedTool(recFile, 'ollama')).toThrow(/recorded for cua, not ollama/);
    } finally {
      rmSync(dlDir, { recursive: true, force: true });
    }
    expect(TOOL_CONTRACTS.pwsh.defaultBin).toBe('pwsh');
  });

  it('parses `tool` subcommand args and plans macOS / external-tool CI matrices and reports', async () => {
    expect(parseArgs(['tool', 'ollama', '--bin', '/tmp/ollama'], 'linux')).toMatchObject({
      command: 'tool',
      tool: 'ollama',
      bin: '/tmp/ollama',
    });
    expect(parseArgs(['tool', 'unknown'], 'linux')).toEqual({ error: 'Unknown tool: unknown' });
    expect(parseArgs(['tool', 'cua'], 'win32')).toEqual({ error: 'Tool probes run on macOS and Linux only.' });
    expect(parseArgs(['tool', 'cua', '--record', 'a.json', '--against', 'b.json'], 'linux')).toEqual({
      error: '--against and --record go apart: record one version, then compare another with it.',
    });

    // macosMatrix filters to high-risk CLIs only
    const mac = macosMatrix([
      { cli: 'claude', version: '2.1.400' },
      { cli: 'grok', version: '1.0.99' },
      { cli: 'codex', version: '0.170.0' },
    ]);
    expect(mac).toEqual([
      { cli: 'claude', version: '2.1.400' },
      { cli: 'codex', version: '0.170.0' },
    ]);
    expect(MACOS_CHECK_CLIS).toContain('claude');
    expect(reportMarker('claude', '2.1.400', 'macos')).toContain('os=macos');
    expect(reportMarker('claude', '2.1.400')).not.toContain('os=');
    expect(parseReportMarker(reportMarker('claude', '2.1.400', 'macos'))).toEqual({
      provider: 'claude',
      version: '2.1.400',
      os: 'macos',
    });
    expect(parseReportMarker(reportMarker('grok', '1.0.99'))).toEqual({ provider: 'grok', version: '1.0.99' });
    // commentIsWorthy recognizes `os=macos` markers for both readable-notes and no-notes CLIs
    expect(commentIsWorthy(`Checked. Layers 2 and 3 found nothing new.\n${reportMarker('claude', '2.1.400', 'macos')}`)).toBe(true);
    expect(commentIsWorthy(`Checked. Layers 2 and 3 found nothing new.\n${reportMarker('grok', '1.0.99', 'macos')}`)).toBe(false);

    // Cross-OS safety in postReports: a clean macOS report must NEVER close an issue whose Linux report failed,
    // and a macOS-only report must not write to `seen` (so a crashed Linux job still retries).
    const crossCalls: string[][] = [];
    const crossOpen = [
      {
        number: 77,
        title: 'Check Muse Code 1.5.0',
        body: '<!-- cli-check provider=muse latest=1.5.0 -->',
        comments: [],
      },
    ];
    const linuxFail: Report = {
      cli: 'muse',
      version: '1.5.0',
      checked: '1.4.28',
      against: true,
      exit: 1,
      text: '== 3. Muse Code\n  FAIL read-only-write\n',
      system: 'Linux (x64)',
    };
    const macClean: Report = {
      cli: 'muse',
      version: '1.5.0',
      checked: '1.4.28',
      against: true,
      exit: 0,
      text: '== 2. Muse Code\n  same shape\n',
      system: 'macOS (arm64)',
      os: 'macos',
    };
    const crossRes = await postReports([macClean, linuxFail], async (args) => {
      crossCalls.push(args);
      return args[1] === 'list' ? JSON.stringify(crossOpen) : '';
    });
    expect(crossCalls.filter((c) => c[1] === 'close')).toEqual([]);
    expect(crossRes.lines).toEqual([
      'Meta Muse Code 1.5.0 (macOS): kept #77 open (another OS report is worthy)',
      'Meta Muse Code 1.5.0: reported in #77',
    ]);
    // macOS-only report without Linux does NOT settle `seen`
    const macOnly = await postReports([macClean], async (args) => (args[1] === 'list' ? '[]' : ''));
    expect(macOnly.seen).toEqual([]);

    // ciToolMatrix & postToolReports: behind tools with NO open issue (manually closed) are excluded on scheduled runs,
    // and open issues naming a newer version are also skipped.
    const openIssues = [
      {
        number: 50,
        title: 'Move Ollama to 0.41.0',
        body: '<!-- cli-check app=ollama latest=0.41.0 -->',
        comments: [],
      },
      {
        number: 51,
        title: 'Move Cua to 0.32.0',
        body: '<!-- cli-check app=cua latest=0.32.0 -->',
        comments: [{ body: toolReportMarker('cua', '0.32.0') }],
      },
      {
        number: 52,
        title: 'Move sherpa-onnx to v2.2.0',
        body: '<!-- cli-check app=sherpa latest=v2.2.0 -->',
        comments: [],
      },
    ];
    expect(findToolIssue(openIssues, 'ollama')?.number).toBe(50);
    expect(
      ciToolMatrix(
        [
          { tool: 'ollama', latest: '0.41.0', status: 'behind' },
          { tool: 'cua', latest: '0.32.0', status: 'behind' },
          { tool: 'whisper', latest: 'b5907', status: 'behind' }, // no open issue (manually closed) -> skipped
          { tool: 'sherpa', latest: 'v2.1.0', status: 'behind' }, // open issue already tells of v2.2.0 -> skipped
          { tool: 'gh', latest: '2.105.0', status: 'current' },
        ],
        openIssues,
      ),
    ).toEqual([{ tool: 'ollama', version: '0.41.0' }]);
    // PR runs still probe every tool whose newest release was resolved
    expect(ciToolMatrix([{ tool: 'whisper', latest: 'b5907', status: 'behind' }], 'pull_request')).toEqual([
      { tool: 'whisper', version: 'b5907' },
    ]);

    const ghCalls: string[][] = [];
    const rep: ToolReport = {
      tool: 'ollama',
      version: '0.41.0',
      checked: '0.40.24',
      against: true,
      exit: 0,
      text: '== 2. Ollama\n  ✓ GET /api/version returned 0.41.0',
      system: 'Linux (x64)',
    };
    const posted = await postToolReports([rep], async (args) => {
      ghCalls.push(args);
      return args[1] === 'list' ? JSON.stringify(openIssues) : '';
    });
    expect(posted).toEqual(['Ollama 0.41.0: reported in #50']);
    expect(ghCalls.map((c) => c.slice(0, 3).join(' '))).toEqual(['issue list --label', 'issue comment 50']);
    expect(toolReportComment(rep)).toContain(toolReportMarker('ollama', '0.41.0'));
  });

  it.skipIf(process.platform === 'win32')('keeps gh stdout past 64 KiB (many open cli-check issues with reports)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-check-gh-'));
    const prevPath = process.env.PATH;
    const prevRepo = process.env.GITHUB_REPOSITORY;
    try {
      const ghBin = join(dir, 'gh');
      writeFileSync(
        ghBin,
        `#!/bin/sh\nexec "${process.execPath}" -e "process.stdout.write(JSON.stringify([{ body: 'x'.repeat(100_000) }]))"\n`,
      );
      chmodSync(ghBin, 0o755);
      process.env.PATH = `${dir}:${prevPath ?? ''}`;
      delete process.env.GITHUB_REPOSITORY;
      const parsed = JSON.parse(await runGh(['issue', 'list'])) as { body: string }[];
      expect(parsed).toHaveLength(1);
      expect(parsed[0]!.body.length).toBe(100_000);
    } finally {
      process.env.PATH = prevPath;
      if (prevRepo !== undefined) process.env.GITHUB_REPOSITORY = prevRepo;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('never statically imports src/server/settings.ts or src/server/config.ts from scripts/cli-check.ts before isolate()', () => {
    const repoRoot = fileURLToPath(new URL('..', import.meta.url));
    const entry = join(repoRoot, 'scripts', 'cli-check.ts');
    const seen = new Set<string>();
    const queue = [entry];
    const staticImportRe = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?\s+from\s+)?['"](\.[^'"]+)['"]/gm;
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(staticImportRe)) {
        const spec = m[1]!;
        const base = join(dirname(file), spec);
        const candidates = [base, `${base}.ts`, join(base, 'index.ts')];
        const target = candidates.find((c) => existsSync(c));
        if (target && !seen.has(target)) queue.push(target);
      }
    }
    const forbidden = [join(repoRoot, 'src', 'server', 'settings.ts'), join(repoRoot, 'src', 'server', 'config.ts')];
    for (const f of forbidden) expect(seen.has(f), `${f} must not be statically imported before isolate()`).toBe(false);
  });
});

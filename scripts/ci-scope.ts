/**
 * Which of CI's slower jobs a pull request needs. The first job of the CI and End-to-end tests
 * workflows (.github/workflows/ci.yml and e2e.yml) runs this, and the jobs it names run only when it
 * says so:
 *
 *   windows   the tests on Windows (ci.yml, job windows)
 *   desktop   the desktop app packaged and checked, on Linux and Windows (ci.yml, job desktop-package)
 *   e2e       the end-to-end tests on Linux, macOS and Windows (e2e.yml, job e2e)
 *
 * Each job lists what it does not depend on (IGNORES), never what it needs: it runs unless every file
 * the change touches is on its list, so a file or folder no list names runs everything. Everything
 * runs for every other event than a pull request: each push to main (what main is, checked whole
 * after each merge, also where these rules miss a file) and a run by hand (workflow_dispatch, and the
 * Release workflow's call of e2e.yml). And for a pull request whose change cannot be told: a checkout
 * that is not its merge commit, a change of no files, an error, and a change to this file (ALWAYS).
 *
 * But for the end-to-end tests, which run for a release candidate (the Release workflow, before it
 * publishes one; every release comes after one): not for a push to main, which e2e.yml does not run
 * on, nor for a pull request a maintainer opened (MAINTAINERS), whatever it touches (e2eFor()).
 * Anyone else's pull request runs them as its files say.
 *
 * The Linux checks of the CI workflow (`check`: typecheck, npm test, the build, the desktop app's
 * typecheck, build and bundled server; and `regression`: security, concurrency, formal-verification,
 * performance/RAM, real OS sandbox, and browser E2E regressions) are not gated: npm test also reads
 * the docs, the landing page, the issue forms, the dev container and the workflows, and the
 * security/performance regression gate always runs on every pull request.
 *
 * What changed: the merge commit GitHub checks out against its first parent (the base branch it
 * merges into: what main would get). Renames count as a deletion and an addition, so a file moved out
 * of a folder still counts for the jobs that depend on that folder.
 *
 * A pattern is a path from the repository's root: `*` matches within one folder, `**` across folders,
 * and a pattern that starts with `!` takes a file back from the patterns before it. The last pattern
 * a file matches decides.
 *
 * Usage:
 *   node scripts/ci-scope.ts            in GitHub Actions: writes windows=, desktop= and e2e= (true or
 *                                       false) to $GITHUB_OUTPUT, and what runs and why to the summary;
 *                                       PR_AUTHOR is the pull request's author (its login)
 *   node scripts/ci-scope.ts [<base>]   elsewhere: what CI would run for this branch's commits since
 *                                       it left <base> (origin/main by default), as a pull request
 *                                       (by PR_AUTHOR, when it is set);
 *                                       with Node 22.18 or later, else npx tsx scripts/ci-scope.ts
 *
 * Only erasable TypeScript here, and only Node's own modules: the workflows run it with plain `node`,
 * before npm ci.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const SCOPES = ['windows', 'desktop', 'e2e'] as const;
export type Scope = (typeof SCOPES)[number];

/** The jobs each scope gates, as the workflows name them. */
export const SCOPE_JOBS: Record<Scope, string> = {
  windows: 'Typecheck, test, build (Windows, Node 24)',
  desktop: 'Package the desktop app and check it',
  e2e: 'End-to-end',
};

/** The docs and the repository's other prose. npm test reads some of them, on Linux; nothing else does. */
const PROSE = [
  '*.md',
  'docs/**',
  '.github/pull_request_template.md',
  '.github/ISSUE_TEMPLATE/**',
  'e2e/README*.md',
  'desktop/README*.md',
  'site/DESIGN-GUIDELINES.md',
  // The design language and its mock-ups: read by people, built and run by nothing.
  'design/**',
];

// The UI build includes both local OAuth setup guides and the images referenced by their steps.
const OAUTH_GUIDES = [
  '!site/docs/tools/index.html',
  '!site/zh-TW/docs/tools/index.html',
  '!site/assets/media/docs/google-cloud-client-details.png',
  '!site/assets/media/docs/microsoft-entra-desktop-platform.png',
  '!site/assets/media/docs/tools-gmail-setup-*.webp',
  '!site/assets/media/docs/tools-oauth-settings-*.webp',
  '!site/assets/media/docs/tools-oauth-microsoft-*.webp',
];

/** What each scope's jobs never read, build, run or ship. */
export const IGNORES: Record<Scope, readonly string[]> = {
  // Text the tests read the same way on every system (.gitattributes checks out LF everywhere), and
  // code that never runs on Windows: the Linux checks cover them.
  windows: [
    ...PROSE,
    'LICENSE',
    // The landing page, but for the installers' names, which the desktop app's updates import.
    'site/**',
    ...OAUTH_GUIDES,
    '!site/assets/downloads.js',
    // The download mirror and the share links run on Cloudflare, the dev container on Linux.
    'mirror/**',
    'share-link/**',
    '.devcontainer/**',
    // The Docker image: built and checked on Linux by its own workflow (docker.yml); the tests read its
    // files the same way on every system, and its entrypoint's run only where there is a POSIX shell.
    'Dockerfile',
    'compose.yaml',
    'compose.computer.yaml',
    '.dockerignore',
    'docker/**',
    '.github/workflows/docker.yml',
    '.github/workflows/docker-publish.yml',
    // The other workflows: the tests only read them.
    '.github/workflows/e2e.yml',
    '.github/workflows/pages.yml',
    '.github/workflows/release.yml',
    // The check of a pull request's release note: it runs scripts/release-notes.ts alone; and the
    // releases' notes backfilled once, by hand (scripts/release-notes-backfill.ts).
    '.github/workflows/release-note.yml',
    '.github/workflows/release-notes-backfill.yml',
    '.github/workflows/cli-versions.yml',
    '.github/workflows/contributors.yml',
    '.github/workflows/security-watch.yml',
    '.github/workflows/whisper-macos.yml',
    '.github/dependabot.yml',
  ],
  // The packaged app is the server and the UI (src/), the app itself (desktop/), the installers'
  // names (site/assets/downloads.js), the LICENSE it ships, the scripts it imports (release.ts and
  // release-notes.ts, which it imports; app-icons.ts) and the fake CLIs its checks start
  // (e2e/fake-cli/, e2e/support/).
  desktop: [
    ...PROSE,
    'test/**',
    'site/**',
    ...OAUTH_GUIDES,
    '!site/assets/downloads.js',
    'mirror/**',
    'share-link/**',
    '.devcontainer/**',
    // The Docker image and its check (docker.yml).
    'Dockerfile',
    'compose.yaml',
    'compose.computer.yaml',
    '.dockerignore',
    'docker/**',
    'scripts/docker/**',
    '.github/workflows/docker.yml',
    '.github/workflows/docker-publish.yml',
    'e2e/specs/**',
    'e2e/live/**',
    'e2e/fixtures.ts',
    'e2e/global-setup.ts',
    // The server bundled for the end-to-end tests (the app's checks start desktop/scripts/build.ts's).
    'e2e/support/server-bundle.ts',
    'playwright.config.ts',
    'playwright.live.config.ts',
    'vitest.config.ts',
    'scripts/demo/**',
    // The website's social cards.
    'scripts/social-cards.ts',
    'scripts/dev.ts',
    'scripts/dev/**',
    'scripts/login.ts',
    'scripts/preview-site.ts',
    // Formal verification specs and runner (not shipped in desktop app).
    'bend/**',
    'LAWS.bend',
    'PROOF.bend',
    'scripts/bend-check.ts',
    'scripts/regression-tests.ts',
    'scripts/sandbox-check.ts',
    'scripts/e2e-budget.ts',
    'scripts/cli-check.ts',
    'scripts/cli-check/**',
    'scripts/lead-eval.ts',
    'scripts/lead-eval/**',
    // The READMEs' contributors.
    'scripts/contributors.ts',
    '.github/contributors.json',
    '.github/workflows/e2e.yml',
    '.github/workflows/pages.yml',
    '.github/workflows/release.yml',
    // The check of a pull request's release note: it runs scripts/release-notes.ts alone; and the
    // releases' notes backfilled once, by hand (scripts/release-notes-backfill.ts).
    '.github/workflows/release-note.yml',
    '.github/workflows/release-notes-backfill.yml',
    '.github/workflows/cli-versions.yml',
    '.github/workflows/contributors.yml',
    // The releases' notes backfilled once (the desktop app imports release.ts and release-notes.ts only).
    'scripts/release-notes-backfill.ts',
    'scripts/release-notes-backfill.json',
    // The security watch, macOS whisper builder, and Dependabot's settings.
    'scripts/security-watch.ts',
    '.github/workflows/security-watch.yml',
    '.github/workflows/whisper-macos.yml',
    '.github/dependabot.yml',
  ],
  // The end-to-end tests are the server and the UI (src/), the specs and the fake CLIs (e2e/), the
  // website's viewer of shared conversations, which they open shares on (site/share/,
  // site/assets/share.js), the check of Harness Relay's own sandbox the workflow runs first
  // (scripts/sandbox-check.ts), and the check of the tests' time it runs after them (scripts/e2e-budget.ts).
  e2e: [
    ...PROSE,
    'LICENSE',
    'test/**',
    '!test/fake-mail-servers.ts',
    '!test/fake-mcp-auth-server.ts',
    'desktop/**',
    'site/**',
    ...OAUTH_GUIDES,
    '!site/share/**',
    '!site/docs/phone/index.html',
    '!site/docs/agents/index.html',
    '!site/zh-TW/docs/agents/index.html',
    '!site/docs/avatars/index.html',
    '!site/zh-TW/docs/avatars/index.html',
    '!site/assets/avatars/**',
    '!site/assets/avatars.js',
    '!site/assets/site.css',
    '!site/assets/site.js',
    '!site/assets/docs.js',
    '!site/assets/theme.js',
    '!site/assets/share.js',
    'mirror/**',
    '.devcontainer/**',
    // The Docker image (docker.yml, docker-publish.yml); its check is among the scripts below.
    'Dockerfile',
    'compose.yaml',
    'compose.computer.yaml',
    '.dockerignore',
    'docker/**',
    '.github/workflows/docker.yml',
    '.github/workflows/docker-publish.yml',
    'bend/**',
    'LAWS.bend',
    'PROOF.bend',
    // The live tests never run on CI (npm run test:e2e:live).
    'e2e/live/**',
    'playwright.live.config.ts',
    'vitest.config.ts',
    'scripts/**',
    '!scripts/sandbox-check.ts',
    '!scripts/e2e-budget.ts',
    '!scripts/oauth-guides.ts',
    '.github/contributors.json',
    '.github/workflows/ci.yml',
    '.github/workflows/pages.yml',
    '.github/workflows/release.yml',
    // The check of a pull request's release note: it runs scripts/release-notes.ts alone; and the
    // releases' notes backfilled once, by hand (scripts/release-notes-backfill.ts).
    '.github/workflows/release-note.yml',
    '.github/workflows/release-notes-backfill.yml',
    '.github/workflows/cli-versions.yml',
    '.github/workflows/contributors.yml',
    '.github/workflows/security-watch.yml',
    '.github/workflows/whisper-macos.yml',
    '.github/dependabot.yml',
  ],
};

/** A change to these runs everything: the rules themselves. */
export const ALWAYS: readonly string[] = ['scripts/ci-scope.ts'];

/**
 * The maintainers whose own pull requests run no end-to-end tests: they run for the release candidate
 * of the release that has their change (GitHub logins, compared without case, as GitHub's are).
 */
export const MAINTAINERS: readonly string[] = ['cyyeh'];

export interface Need {
  run: boolean;
  /** Why: the files that need it, or why everything runs. */
  reason: string;
}

export type Needs = Record<Scope, Need>;

/** A glob as a regular expression over a whole path: `*` within one folder, `**` across folders. */
export function globRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    if (glob.startsWith('**/', i)) {
      re += '(?:[^/]+/)*';
      i += 2;
    } else if (glob.startsWith('**', i)) {
      re += '.*';
      i += 1;
    } else if (glob[i] === '*') {
      re += '[^/]*';
    } else {
      re += glob[i].replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/** Whether a list of patterns leaves a file out: the last pattern it matches decides. */
export function ignoredBy(patterns: readonly string[], file: string): boolean {
  let ignored = false;
  for (const pattern of patterns) {
    const taken = pattern.startsWith('!');
    if (globRegExp(taken ? pattern.slice(1) : pattern).test(file)) ignored = !taken;
  }
  return ignored;
}

/** Every scope runs, for one reason. */
export function everything(reason: string): Needs {
  return Object.fromEntries(SCOPES.map((s) => [s, { run: true, reason }])) as Needs;
}

const listed = (files: readonly string[]) => (files.length === 1 ? `\`${files[0]}\`` : `\`${files[0]}\` and ${files.length - 1} more`);

/** What a change of these files needs. */
export function needsOf(files: readonly string[]): Needs {
  if (files.length === 0) return everything('the change touches no files');
  const rules = files.filter((f) => ALWAYS.includes(f));
  if (rules.length) return everything(`${listed(rules)} decides what runs`);
  return Object.fromEntries(
    SCOPES.map((scope) => {
      const needed = files.filter((f) => !ignoredBy(IGNORES[scope], f));
      return [scope, needed.length ? { run: true, reason: listed(needed) } : { run: false, reason: 'no file it depends on changed' }];
    }),
  ) as Needs;
}

/**
 * The end-to-end tests by the event and the pull request's author, on top of what the files need:
 * none for a push to main (e2e.yml does not run on one) or a maintainer's pull request, whose change
 * the release candidate's run tests; anyone else's pull request, a run by hand and the Release
 * workflow's call as the files say.
 */
export function e2eFor(needs: Needs, event: string, author: string | undefined): Needs {
  const login = author?.trim();
  if (event === 'push') return { ...needs, e2e: { run: false, reason: 'a push to main: they run for a release candidate' } };
  if (event === 'pull_request' && login && MAINTAINERS.some((m) => m.toLowerCase() === login.toLowerCase()))
    return { ...needs, e2e: { run: false, reason: `a pull request by ${login}: they run for the release candidate` } };
  return needs;
}

export type Git = (args: string[]) => string;

/**
 * The files a pull request's change touches, or why everything runs. The checkout is GitHub's: the
 * pull request's merge commit, with its parents.
 */
export function changedFiles(event: string, git: Git): string[] | string {
  if (event === 'push') return 'a push to main tests everything';
  if (event !== 'pull_request') return `a ${event || 'local'} run tests everything`;
  const [, ...parents] = git(['rev-list', '--parents', '-n', '1', 'HEAD']).trim().split(/\s+/);
  if (parents.length !== 2) return "the checkout is not the pull request's merge commit";
  return git(['diff', '--name-only', '--no-renames', '-z', parents[0], 'HEAD']).split('\0').filter(Boolean);
}

/** The step's outputs, for $GITHUB_OUTPUT. */
export function outputs(needs: Needs): string {
  return SCOPES.map((s) => `${s}=${needs[s].run}\n`).join('');
}

/** What runs and why, as Markdown for the run's summary. */
export function summary(files: readonly string[], needs: Needs): string {
  const rows = SCOPES.map((s) => `| ${SCOPE_JOBS[s]} | ${needs[s].run ? 'runs' : 'skipped'} | ${needs[s].reason} |`);
  const list = files.length
    ? [
        '',
        `<details><summary>${files.length} changed file${files.length === 1 ? '' : 's'}</summary>`,
        '',
        ...files.map((f) => `- \`${f}\``),
        '',
        '</details>',
      ]
    : [];
  return ['### What this change needs', '', '| Jobs | | Why |', '| --- | --- | --- |', ...rows, ...list, ''].join('\n');
}

const run: Git = (args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });

function main(args: string[]): number {
  const inActions = process.env.GITHUB_ACTIONS === 'true';
  const event = inActions ? (process.env.GITHUB_EVENT_NAME ?? '') : '';
  let files: string[] = [];
  let needs: Needs;
  try {
    let changed: string[] | string;
    if (inActions) {
      changed = changedFiles(event, run);
    } else {
      const base = args[0] ?? 'origin/main';
      changed = run(['diff', '--name-only', '--no-renames', '-z', `${base}...HEAD`])
        .split('\0')
        .filter(Boolean);
    }
    if (typeof changed === 'string') needs = everything(changed);
    else {
      files = changed;
      needs = needsOf(files);
    }
  } catch (e) {
    // Never skip a job because the change could not be told.
    const message = e instanceof Error ? e.message.split('\n')[0] : String(e);
    if (inActions) console.log(`::warning::Could not tell what changed, so everything runs: ${message}`);
    needs = everything(`what changed could not be told (${message})`);
  }
  // Locally, as a pull request by PR_AUTHOR (when it is set).
  needs = e2eFor(needs, inActions ? event : 'pull_request', process.env.PR_AUTHOR);

  console.log(`${files.length} changed file${files.length === 1 ? '' : 's'}`);
  for (const s of SCOPES) console.log(`${s}: ${needs[s].run ? 'runs' : 'skipped'} (${needs[s].reason.replace(/`/g, '')})`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, outputs(needs));
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary(files, needs));
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}

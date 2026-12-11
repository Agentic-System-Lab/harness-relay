import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import {
  DOCKER_IMAGE,
  FLAVORS,
  PLATFORMS,
  buildArgs,
  flavorOf,
  digestFrom,
  indexContents,
  mergeArgs,
  platformOfFile,
  publishPlan,
  validImage,
} from '../scripts/docker-publish';

// Harness Relay's image on Docker Hub (scripts/docker-publish.ts, .github/workflows/docker-publish.yml,
// called by release.yml): what is published, under which tags, and that the workflows do it in the
// order that keeps a broken image or a release candidate off Docker Hub. The Docker workflow
// (docker.yml) runs the same steps for real against a registry on its runner.

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const SCRIPT = join(ROOT, 'scripts', 'docker-publish.ts');
const DIGEST_A = `sha256:${'a'.repeat(64)}`;
const DIGEST_B = `sha256:${'b'.repeat(64)}`;
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

const scratch = mkdtempSync(join(tmpdir(), 'relay-docker-publish-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the images Docker Hub gets', () => {
  it("are the Dockerfile's relay stage, the one the last stage builds on by default, and its offline stage on it", () => {
    expect(FLAVORS).toEqual({
      standard: { target: 'relay', suffix: '', newest: 'latest' },
      offline: { target: 'offline', suffix: '-offline', newest: 'offline' },
    });
    expect(read('Dockerfile')).toMatch(/^FROM node:\$\{NODE_VERSION\}-bookworm AS relay$/m);
    expect(read('Dockerfile')).toMatch(/^FROM relay AS offline$/m);
    expect(read('Dockerfile')).toMatch(/^ARG RELAY_BASE=relay$/m);
    expect(flavorOf(undefined)).toBe('standard');
    expect(flavorOf('offline')).toBe('offline');
    for (const bad of ['', 'Offline', 'relay', 'toString', '__proto__']) expect(() => flavorOf(bad), bad).toThrow('--flavor');
  });

  it('is named as Docker names a repository: namespace/name, or a registry of its own first', () => {
    expect(DOCKER_IMAGE).toBe('agenticsystemlab/harness-relay');
    for (const name of [
      DOCKER_IMAGE,
      'localhost:5000/harness-relay',
      'registry.example.internal/team/harness-relay',
      'a/b_c',
      'a/b__c',
      'a/b--c',
    ])
      expect(validImage(name), name).toBe(true);
    for (const name of [
      'harness-relay',
      'AgenticSystemLab/harness-relay',
      'agenticsystemlab/harness-relay:latest',
      'agenticsystemlab/harness-relay@sha256:00',
      'agenticsystemlab/-relay',
      'agenticsystemlab//relay',
      ' agenticsystemlab/harness-relay',
      '',
    ])
      expect(validImage(name), name).toBe(false);
  });
});

describe('publishPlan()', () => {
  const out = { draft: false, prerelease: false };

  it('tags a release with its version, and latest while it is the newest', () => {
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11', out, '2026-12-11')).toEqual({
      ok: true,
      version: '2026-12-11',
      tags: [`${DOCKER_IMAGE}:2026-12-11`, `${DOCKER_IMAGE}:latest`],
      latest: true,
    });
    expect(publishPlan(DOCKER_IMAGE, ' 2026-12-11.1 ', out, '2026-12-11.1')).toMatchObject({
      ok: true,
      tags: [`${DOCKER_IMAGE}:2026-12-11.1`, `${DOCKER_IMAGE}:latest`],
    });
  });

  it('tags the offline image with its version and -offline, and offline while it is the newest', () => {
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11', out, '2026-12-11', 'offline')).toEqual({
      ok: true,
      version: '2026-12-11',
      tags: [`${DOCKER_IMAGE}:2026-12-11-offline`, `${DOCKER_IMAGE}:offline`],
      latest: true,
    });
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11.2', out, '2026-12-12', 'offline')).toEqual({
      ok: true,
      version: '2026-12-11.2',
      tags: [`${DOCKER_IMAGE}:2026-12-11.2-offline`],
      latest: false,
    });
    // The same refusals as the other's.
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11-rc', out, undefined, 'offline')).toMatchObject({ ok: false });
  });

  it('never moves latest back: an older release published again gets its version alone', () => {
    expect(publishPlan(DOCKER_IMAGE, '2026-12-10', out, '2026-12-11')).toEqual({
      ok: true,
      version: '2026-12-10',
      tags: [`${DOCKER_IMAGE}:2026-12-10`],
      latest: false,
    });
    // GitHub without a latest release (none, or each a pre-release): no latest either.
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11', out, undefined)).toMatchObject({ ok: true, latest: false });
  });

  it('refuses a release candidate, a draft, a pre-release, a version GitHub has no release of and one that breaks the rules', () => {
    const error = (p: ReturnType<typeof publishPlan>) => (p.ok ? '' : p.error);
    expect(error(publishPlan(DOCKER_IMAGE, '2026-12-11-rc', out, '2026-12-11-rc'))).toContain('release candidate');
    expect(error(publishPlan(DOCKER_IMAGE, '2026-12-11.1-rc.2', out, undefined))).toContain('release candidate');
    expect(error(publishPlan(DOCKER_IMAGE, '2026-12-11', { draft: true, prerelease: false }, '2026-12-11'))).toContain('draft');
    expect(error(publishPlan(DOCKER_IMAGE, '2026-12-11', { draft: false, prerelease: true }, '2026-12-11'))).toContain('pre-release');
    expect(error(publishPlan(DOCKER_IMAGE, '2026-12-11', undefined, '2026-12-10'))).toContain('GitHub has no release 2026-12-11');
    expect(error(publishPlan(DOCKER_IMAGE, 'v2026-12-11', out, undefined))).toContain('Drop the "v"');
    expect(error(publishPlan(DOCKER_IMAGE, 'latest', out, undefined))).toContain('does not follow the rules');
    expect(error(publishPlan('Agentic/Relay', '2026-12-11', out, '2026-12-11'))).toContain('not a repository');
  });
});

describe('buildArgs()', () => {
  it('builds the relay stage for one platform, labelled with the release it is, and loads it without attestations to check it', () => {
    const args = buildArgs({
      platform: 'linux/arm64',
      version: '2026-12-11',
      commit: COMMIT,
      load: 'harness-relay:publish',
      context: '/src',
    });
    expect(args.slice(0, 6)).toEqual(['buildx', 'build', '--target', 'relay', '--platform', 'linux/arm64']);
    expect(args).toEqual(expect.arrayContaining(['--label', 'org.opencontainers.image.version=2026-12-11']));
    expect(args).toEqual(expect.arrayContaining(['--label', `org.opencontainers.image.revision=${COMMIT}`]));
    expect(args).toEqual(
      expect.arrayContaining(['--label', 'org.opencontainers.image.source=https://github.com/Agentic-System-Lab/harness-relay']),
    );
    expect(args.slice(-6)).toEqual(['--provenance=false', '--sbom=false', '--load', '--tag', 'harness-relay:publish', '/src']);
    expect(args.join(' ')).not.toContain('push');
  });

  it('pushes it by its digest alone, with its provenance and SBOM, and writes the build metadata that names the digest', () => {
    const args = buildArgs({ platform: 'linux/amd64', push: { image: DOCKER_IMAGE, metadataFile: '/tmp/m.json' }, context: '/src' });
    expect(args.slice(-7)).toEqual([
      '--provenance=mode=max',
      '--sbom=true',
      '--output',
      `type=image,name=${DOCKER_IMAGE},push-by-digest=true,name-canonical=true,push=true`,
      '--metadata-file',
      '/tmp/m.json',
      '/src',
    ]);
    // No tag: nothing is published until both platforms are there (merge).
    expect(args).not.toContain('--tag');
    expect(args).not.toContain('--load');
  });

  it("builds for the engine's own platform when none is given (docker.yml's image for a machine without internet)", () => {
    expect(buildArgs({ load: 'harness-relay:published', context: '.' })).not.toContain('--platform');
  });

  it('builds the offline stage for the offline image, labelled as such', () => {
    const args = buildArgs({ flavor: 'offline', platform: 'linux/amd64', load: 'x', context: '.' });
    expect(args.slice(0, 4)).toEqual(['buildx', 'build', '--target', 'offline']);
    expect(args).toEqual(expect.arrayContaining(['--label', 'org.opencontainers.image.title=Harness Relay (offline)']));
    expect(buildArgs({ flavor: 'standard', load: 'x', context: '.' }).slice(0, 4)).toEqual(['buildx', 'build', '--target', 'relay']);
  });

  it('refuses another platform, a commit that is not a full hash, a version that breaks the rules, and neither or both of load and push', () => {
    expect(() => buildArgs({ platform: 'linux/arm/v7', load: 'x', context: '.' })).toThrow('linux/amd64 or linux/arm64');
    expect(() => buildArgs({ commit: 'abc1234', load: 'x', context: '.' })).toThrow("a commit's full hash");
    expect(() => buildArgs({ version: '2026-13-01', load: 'x', context: '.' })).toThrow('--version');
    expect(() => buildArgs({ context: '.' })).toThrow('Either --load');
    expect(() => buildArgs({ load: 'x', push: { image: DOCKER_IMAGE, metadataFile: 'm' }, context: '.' })).toThrow('Either --load');
    expect(() => buildArgs({ push: { image: 'Not/Valid', metadataFile: 'm' }, context: '.' })).toThrow('not a repository');
  });
});

describe('the digests and the image put together', () => {
  it("reads a pushed build's digest from its metadata, and nothing else", () => {
    expect(digestFrom(JSON.stringify({ 'containerimage.digest': DIGEST_A, 'image.name': DOCKER_IMAGE }))).toBe(DIGEST_A);
    expect(() => digestFrom('{}')).toThrow('No image digest');
    expect(() => digestFrom(JSON.stringify({ 'containerimage.digest': 'sha256:short' }))).toThrow('No image digest');
  });

  it('takes each digest file for the platform it is named for', () => {
    expect(PLATFORMS).toEqual(['linux/amd64', 'linux/arm64']);
    expect(platformOfFile('/tmp/digests/linux-amd64')).toBe('linux/amd64');
    expect(platformOfFile('linux-arm64')).toBe('linux/arm64');
    expect(() => platformOfFile('/tmp/digests/amd64')).toThrow('named for its platform');
    expect(() => platformOfFile('linux-arm-v7')).toThrow('named for its platform');
  });

  it("puts the platforms' digests together under the tags, all of the same repository", () => {
    expect(mergeArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:2026-12-11`, `${DOCKER_IMAGE}:latest`], [DIGEST_A, DIGEST_B], '2026-12-11')).toEqual([
      'buildx',
      'imagetools',
      'create',
      '--annotation',
      'index:org.opencontainers.image.source=https://github.com/Agentic-System-Lab/harness-relay',
      '--annotation',
      'index:org.opencontainers.image.version=2026-12-11',
      '--tag',
      `${DOCKER_IMAGE}:2026-12-11`,
      '--tag',
      `${DOCKER_IMAGE}:latest`,
      `${DOCKER_IMAGE}@${DIGEST_A}`,
      `${DOCKER_IMAGE}@${DIGEST_B}`,
    ]);
    expect(() => mergeArgs(DOCKER_IMAGE, ['someone/else:latest'], [DIGEST_A])).toThrow('is not a tag of');
    expect(() => mergeArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:-bad`], [DIGEST_A])).toThrow('is not a tag of');
    expect(() => mergeArgs(DOCKER_IMAGE, [], [DIGEST_A])).toThrow('No tag');
    expect(() => mergeArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:latest`], [])).toThrow('No digest');
    expect(() => mergeArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:latest`], ['latest'])).toThrow('is not a digest');
  });

  it("reads an image index's platforms and attestations as a registry gives it", () => {
    const index = {
      schemaVersion: 2,
      mediaType: 'application/vnd.oci.image.index.v1+json',
      manifests: [
        { digest: DIGEST_A, platform: { os: 'linux', architecture: 'arm64' } },
        { digest: DIGEST_B, platform: { os: 'linux', architecture: 'amd64' } },
        {
          digest: DIGEST_A,
          platform: { os: 'unknown', architecture: 'unknown' },
          annotations: { 'vnd.docker.reference.type': 'attestation-manifest', 'vnd.docker.reference.digest': DIGEST_A },
        },
        {
          digest: DIGEST_B,
          platform: { os: 'unknown', architecture: 'unknown' },
          annotations: { 'vnd.docker.reference.type': 'attestation-manifest', 'vnd.docker.reference.digest': DIGEST_B },
        },
      ],
    };
    expect(indexContents(JSON.stringify(index))).toEqual({ platforms: ['linux/amd64', 'linux/arm64'], attestations: 2 });
    expect(() => indexContents(JSON.stringify({ schemaVersion: 2, layers: [] }))).toThrow('Not an image index');
  });
});

// --- The script's commands, with stand-ins for gh and docker on its PATH ------------------------------

/** A stand-in program: a Node script that answers from `answers` (by its arguments) and logs its calls. */
function standIn(dir: string, name: string, body: string): void {
  const file = join(dir, name);
  writeFileSync(file, `#!${process.execPath}\n${body}`);
  chmodSync(file, 0o755);
}

function runScript(args: string[], env: Record<string, string>, bin: string) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: `${bin}${delimiter}${process.env.PATH}`, HOME: scratch, ...env },
  });
}

describe.skipIf(process.platform === 'win32')('scripts/docker-publish.ts plan', () => {
  /** gh api <path>, answered from a map of paths to JSON (a path missing: GitHub's 404). */
  const gh = (answers: Record<string, unknown>) => {
    const bin = mkdtempSync(join(scratch, 'gh-'));
    standIn(
      bin,
      'gh',
      `const answers = ${JSON.stringify(answers)};
const path = process.argv[3];
if (process.argv[2] !== 'api' || !(path in answers)) { process.stderr.write('gh: Not Found (HTTP 404)\\n'); process.exit(1); }
process.stdout.write(JSON.stringify(answers[path]));`,
    );
    return bin;
  };
  const repo = 'Agentic-System-Lab/harness-relay';
  const out = (file: string) =>
    Object.fromEntries(
      readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((l) => l.split(/=(.*)/s).slice(0, 2)),
    );

  it("writes the release's commit and the tags, with latest while it is GitHub's newest", () => {
    const bin = gh({
      [`repos/${repo}/releases/tags/2026-12-11`]: { tag_name: '2026-12-11', draft: false, prerelease: false },
      [`repos/${repo}/releases/latest`]: { tag_name: '2026-12-11' },
      [`repos/${repo}/git/ref/tags/2026-12-11`]: { object: { type: 'commit', sha: COMMIT } },
    });
    const file = join(scratch, 'output-latest');
    const r = runScript(['plan', '2026-12-11'], { GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: file }, bin);
    expect(r.status, r.stderr).toBe(0);
    expect(out(file)).toEqual({
      commit: COMMIT,
      tags: `${DOCKER_IMAGE}:2026-12-11 ${DOCKER_IMAGE}:latest`,
      offline_tags: `${DOCKER_IMAGE}:2026-12-11-offline ${DOCKER_IMAGE}:offline`,
      latest: 'true',
    });
  });

  it('follows a tag object to its commit, and leaves latest where a newer release has it', () => {
    const bin = gh({
      [`repos/${repo}/releases/tags/2026-12-10`]: { draft: false, prerelease: false },
      [`repos/${repo}/releases/latest`]: { tag_name: '2026-12-11' },
      [`repos/${repo}/git/ref/tags/2026-12-10`]: { object: { type: 'tag', sha: 'f'.repeat(40) } },
      [`repos/${repo}/git/tags/${'f'.repeat(40)}`]: { object: { type: 'commit', sha: COMMIT } },
    });
    const file = join(scratch, 'output-older');
    const r = runScript(['plan', '2026-12-10'], { GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: file, DOCKER_IMAGE: 'example/relay' }, bin);
    expect(r.status, r.stderr).toBe(0);
    expect(out(file)).toEqual({
      commit: COMMIT,
      tags: 'example/relay:2026-12-10',
      offline_tags: 'example/relay:2026-12-10-offline',
      latest: 'false',
    });
  });

  it('refuses a release candidate before asking GitHub, and a version GitHub has no release of, writing nothing', () => {
    const bin = gh({});
    const file = join(scratch, 'output-refused');
    const rc = runScript(['plan', '2026-12-11-rc'], { GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: file, GITHUB_ACTIONS: 'true' }, bin);
    expect(rc.status).toBe(1);
    expect(rc.stderr).toContain('::error::2026-12-11-rc is a release candidate');
    const missing = runScript(['plan', '2026-12-11'], { GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: file }, bin);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('GitHub has no release 2026-12-11');
    expect(() => readFileSync(file)).toThrow();
  });

  it("stops on GitHub's other errors rather than taking them for no release", () => {
    const bin = mkdtempSync(join(scratch, 'gh-down-'));
    standIn(bin, 'gh', `process.stderr.write('gh: Server Error (HTTP 502)\\n'); process.exit(1);`);
    const r = runScript(['plan', '2026-12-11'], { GITHUB_REPOSITORY: repo }, bin);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('HTTP 502');
  });
});

describe.skipIf(process.platform === 'win32')('scripts/docker-publish.ts build --push and merge', () => {
  /**
   * docker, as far as the script asks it: buildx build writes the metadata file it is given, imagetools
   * create logs its arguments, imagetools inspect --raw answers from INDEX (or INDEX_<tag's last part>).
   */
  const docker = () => {
    const bin = mkdtempSync(join(scratch, 'docker-'));
    standIn(
      bin,
      'docker',
      `const fs = require('node:fs');
const a = process.argv.slice(2);
fs.appendFileSync(process.env.DOCKER_LOG, JSON.stringify(a) + '\\n');
if (a[0] === 'buildx' && a[1] === 'build') {
  const m = a.indexOf('--metadata-file');
  if (m > -1) fs.writeFileSync(a[m + 1], JSON.stringify({ 'containerimage.digest': process.env.DIGEST }));
  process.exit(Number(process.env.BUILD_EXIT || 0));
}
if (a[1] === 'imagetools' && a[2] === 'inspect') {
  const tag = a.at(-1).split(':').at(-1);
  process.stdout.write(process.env['INDEX_' + tag.replace(/\\W/g, '_')] || process.env.INDEX);
}`,
    );
    return bin;
  };
  const index = (platforms: string[], attestations = platforms.length) =>
    JSON.stringify({
      manifests: [
        ...platforms.map((p) => ({ platform: { os: p.split('/')[0], architecture: p.split('/')[1] } })),
        ...Array.from({ length: attestations }, () => ({
          platform: { os: 'unknown', architecture: 'unknown' },
          annotations: { 'vnd.docker.reference.type': 'attestation-manifest' },
        })),
      ],
    });
  const calls = (log: string) =>
    readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[]);

  it('writes the digest of the image it pushed to the file named, and builds nothing more', () => {
    const bin = docker();
    const log = join(scratch, 'build.log');
    const digestFile = join(scratch, 'linux-amd64');
    const r = runScript(
      ['build', '--platform', 'linux/amd64', '--version', '2026-12-11', '--commit', COMMIT, '--push', '--digest-file', digestFile],
      { DOCKER_LOG: log, DIGEST: DIGEST_A, DOCKER_IMAGE: 'localhost:5000/harness-relay' },
      bin,
    );
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(digestFile, 'utf8')).toBe(`${DIGEST_A}\n`);
    const [build] = calls(log);
    expect(build).toContain('type=image,name=localhost:5000/harness-relay,push-by-digest=true,name-canonical=true,push=true');
    expect(calls(log)).toHaveLength(1);
    // The offline image: its own stage, by --flavor; another is refused before anything runs.
    const offline = runScript(
      ['build', '--flavor', 'offline', '--push', '--digest-file', join(scratch, 'offline-amd64')],
      { DOCKER_LOG: log, DIGEST: DIGEST_B },
      bin,
    );
    expect(offline.status, offline.stderr).toBe(0);
    expect(calls(log)[1]!.slice(0, 4)).toEqual(['buildx', 'build', '--target', 'offline']);
    const other = runScript(['build', '--flavor', 'cuda', '--load', 'x'], { DOCKER_LOG: log }, bin);
    expect(other.status).toBe(1);
    expect(other.stderr).toContain('--flavor cuda: standard or offline');
    expect(calls(log)).toHaveLength(2);
  });

  it('fails when the build does, or when its metadata names no digest', () => {
    const bin = docker();
    const failed = runScript(['build', '--load', 'x'], { DOCKER_LOG: join(scratch, 'fail.log'), BUILD_EXIT: '1' }, bin);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain('The image did not build');
    const none = runScript(
      ['build', '--push', '--digest-file', join(scratch, 'none')],
      { DOCKER_LOG: join(scratch, 'none.log'), DIGEST: '' },
      bin,
    );
    expect(none.status).toBe(1);
    expect(none.stderr).toContain('No image digest');
    expect(runScript(['build', '--push'], { DOCKER_LOG: join(scratch, 'x.log') }, bin).stderr).toContain('--push needs --digest-file');
  });

  it('publishes both platforms under the tags, then reads each tag back: the same index, every platform with its attestation', () => {
    const bin = docker();
    const dir = join(scratch, 'digests');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'linux-amd64'), `${DIGEST_A}\n`);
    writeFileSync(join(dir, 'linux-arm64'), `${DIGEST_B}\n`);
    const log = join(scratch, 'merge.log');
    const tags = `${DOCKER_IMAGE}:2026-12-11 ${DOCKER_IMAGE}:latest`;
    const files = [join(dir, 'linux-amd64'), join(dir, 'linux-arm64')];
    const r = runScript(
      ['merge', '--version', '2026-12-11', '--tags', tags, ...files],
      { DOCKER_LOG: log, INDEX: index(['linux/amd64', 'linux/arm64']) },
      bin,
    );
    expect(r.status, r.stderr).toBe(0);
    const [create, ...inspects] = calls(log);
    expect(create!.slice(0, 3)).toEqual(['buildx', 'imagetools', 'create']);
    expect(create!.slice(-2)).toEqual([`${DOCKER_IMAGE}@${DIGEST_A}`, `${DOCKER_IMAGE}@${DIGEST_B}`]);
    expect(inspects).toEqual([
      ['buildx', 'imagetools', 'inspect', '--raw', `${DOCKER_IMAGE}:2026-12-11`],
      ['buildx', 'imagetools', 'inspect', '--raw', `${DOCKER_IMAGE}:latest`],
    ]);
  });

  it('fails when a tag lacks a platform or its attestation, or names another image than the first', () => {
    const bin = docker();
    const dir = join(scratch, 'digests');
    const files = [join(dir, 'linux-amd64'), join(dir, 'linux-arm64')];
    const tags = `${DOCKER_IMAGE}:2026-12-11 ${DOCKER_IMAGE}:latest`;
    const env = (extra: Record<string, string>) => ({ DOCKER_LOG: join(scratch, 'merge-fail.log'), ...extra });
    const one = runScript(['merge', '--tags', tags, ...files], env({ INDEX: index(['linux/amd64']) }), bin);
    expect(one.status).toBe(1);
    expect(one.stderr).toContain('has linux/amd64 and 1 attestations, not linux/amd64, linux/arm64');
    const unattested = runScript(['merge', '--tags', tags, ...files], env({ INDEX: index(['linux/amd64', 'linux/arm64'], 0) }), bin);
    expect(unattested.status).toBe(1);
    const apart = runScript(
      ['merge', '--tags', tags, ...files],
      env({ INDEX: index(['linux/amd64', 'linux/arm64']), INDEX_latest: index(['linux/arm64', 'linux/amd64']) }),
      bin,
    );
    expect(apart.status).toBe(1);
    expect(apart.stderr).toContain(`${DOCKER_IMAGE}:latest names another image than ${DOCKER_IMAGE}:2026-12-11`);
    // Two files for one platform: refused before anything is published.
    const twice = runScript(['merge', '--tags', tags, files[0]!, files[0]!], env({ INDEX: '' }), bin);
    expect(twice.status).toBe(1);
    expect(twice.stderr).toContain('One digest file for each platform');
  });
});

// --- The workflows ---------------------------------------------------------------------------------

type Step = { name?: string; id?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = {
  name?: string;
  needs?: string | string[];
  if?: string;
  'runs-on'?: string;
  uses?: string;
  with?: Record<string, string>;
  secrets?: Record<string, string> | string;
  permissions?: Record<string, string>;
  concurrency?: { group: string; 'cancel-in-progress': boolean };
  strategy?: { matrix: { include: Record<string, string>[] }; 'fail-fast'?: boolean };
  env?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
};
type Workflow = {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  env: Record<string, string>;
  jobs: Record<string, Job>;
};

describe('the Docker Hub workflow', () => {
  const text = read('.github/workflows/docker-publish.yml');
  const wf = parse(text) as Workflow;
  const jobs = wf.jobs;
  const steps = (job: string) => jobs[job]!.steps!;
  const at = (job: string, find: (s: Step) => boolean) => steps(job).findIndex(find);

  it('runs only when the Release workflow calls it or by hand, never for a push or a pull request, and may only read the repository', () => {
    expect(Object.keys(wf.on).sort()).toEqual(['workflow_call', 'workflow_dispatch']);
    expect(wf.permissions).toEqual({ contents: 'read' });
    for (const job of Object.values(jobs)) expect(job.permissions).toBeUndefined();
  });

  it('publishes to Docker Hub as DOCKERHUB_IMAGE says, agenticsystemlab/harness-relay by default', () => {
    expect(wf.env.DOCKER_IMAGE).toBe(`\${{ vars.DOCKERHUB_IMAGE || '${DOCKER_IMAGE}' }}`);
  });

  it("checks the release and the secrets first, and builds only on what it found: the release's own commit", () => {
    expect(jobs.build!.needs).toBe('plan');
    const plan = steps('plan').find((s) => s.id === 'plan')!;
    expect(plan.env?.VERSION).toBe('${{ inputs.version }}');
    expect(plan.run).toContain('node scripts/docker-publish.ts plan "$VERSION"');
    expect(plan.run!.indexOf('SECRETS_SET')).toBeLessThan(plan.run!.indexOf('docker-publish.ts plan'));
    const checkout = steps('build').find((s) => s.uses?.startsWith('actions/checkout@'))!;
    expect(checkout.with?.ref).toBe('${{ needs.plan.outputs.commit }}');
    expect(jobs.plan!.outputs?.commit).toBe('${{ steps.plan.outputs.commit }}');
  });

  it('builds each flavor for each platform on a runner of its own processor, never emulated', () => {
    const include = jobs.build!.strategy!.matrix.include;
    expect(include.map((m) => `${m.flavor} ${m.platform}`)).toEqual(Object.keys(FLAVORS).flatMap((f) => PLATFORMS.map((p) => `${f} ${p}`)));
    for (const m of include)
      expect({ runner: m.runner, file: m.file }).toEqual(
        m.platform === 'linux/amd64'
          ? { runner: 'ubuntu-latest', file: 'linux-amd64' }
          : { runner: 'ubuntu-24.04-arm', file: 'linux-arm64' },
      );
    for (const m of include) expect(platformOfFile(m.file!)).toBe(m.platform);
    expect(jobs.build!['runs-on']).toBe('${{ matrix.runner }}');
    expect(text).not.toMatch(/setup-qemu|--platform linux\/amd64,linux\/arm64/);
  });

  it('signs in to Docker Hub only after the image is built and checked, then pushes it by its digest alone', () => {
    const build = at('build', (s) => s.name === 'Build the image');
    const smoke = at('build', (s) => s.name === 'Start it and check it');
    const login = at('build', (s) => s.uses?.startsWith('docker/login-action@') ?? false);
    const push = at('build', (s) => s.name === 'Push it by its digest');
    expect([build, smoke, login, push].every((i) => i > -1)).toBe(true);
    expect(build).toBeLessThan(smoke);
    expect(smoke).toBeLessThan(login);
    expect(login).toBeLessThan(push);
    expect(steps('build')[build]!.run).toContain('build --flavor "$FLAVOR" --platform "$PLATFORM"');
    expect(steps('build')[build]!.run).toContain('--load harness-relay:publish');
    expect(steps('build')[smoke]!.run).toBe('node scripts/docker-publish.ts smoke harness-relay:publish --flavor "$FLAVOR"');
    expect(steps('build')[push]!.run).toContain('build --flavor "$FLAVOR"');
    expect(steps('build')[push]!.run).toContain('--push --digest-file "$RUNNER_TEMP/digests/${{ matrix.file }}"');
    expect(jobs.build!.env?.FLAVOR).toBe('${{ matrix.flavor }}');
    const upload = steps('build').find((s) => s.uses?.startsWith('actions/upload-artifact@'))!;
    expect(upload.with?.name).toBe('docker-digest-${{ matrix.flavor }}-${{ matrix.file }}');
  });

  it('names the Docker Hub secrets only where it signs in, and checks that they are set as a yes or no', () => {
    const named = [...text.matchAll(/\$\{\{[^}]*secrets\.[^}]*\}\}/g)].map((m) => m[0]);
    expect(named.sort()).toEqual(
      [
        "${{ secrets.DOCKERHUB_USERNAME != '' && secrets.DOCKERHUB_TOKEN != '' }}",
        '${{ secrets.DOCKERHUB_USERNAME }}',
        '${{ secrets.DOCKERHUB_TOKEN }}',
        '${{ secrets.DOCKERHUB_USERNAME }}',
        '${{ secrets.DOCKERHUB_TOKEN }}',
      ].sort(),
    );
    for (const job of ['build', 'publish']) {
      for (const s of steps(job)) {
        const uses = JSON.stringify(s).includes('secrets.');
        expect(uses, `${job}: ${s.name ?? s.uses}`).toBe(s.uses?.startsWith('docker/login-action@') ?? false);
      }
    }
  });

  it('publishes under the tags only once both platforms are pushed, asking again just before which release is the newest, one run at a time', () => {
    expect(jobs.publish!.needs).toEqual(['plan', 'build']);
    expect(jobs.publish!.concurrency).toEqual({ group: 'docker-hub-publish', 'cancel-in-progress': false });
    const plan = at('publish', (s) => s.id === 'plan');
    const merge = at('publish', (s) => s.name === 'Publish the images under their tags');
    expect(plan).toBeGreaterThan(-1);
    expect(plan).toBeLessThan(merge);
    const step = steps('publish')[merge]!;
    expect(step.env?.TAGS).toBe('${{ steps.plan.outputs.tags }}');
    expect(step.env?.OFFLINE_TAGS).toBe('${{ steps.plan.outputs.offline_tags }}');
    expect(step.run).toContain(
      'node scripts/docker-publish.ts merge --version "$VERSION" --tags "$TAGS" "$RUNNER_TEMP"/digests/standard/*',
    );
    expect(step.run).toContain(
      'node scripts/docker-publish.ts merge --version "$VERSION" --tags "$OFFLINE_TAGS" "$RUNNER_TEMP"/digests/offline/*',
    );
    // Each flavor's digests apart, so that neither image is put together from the other's.
    const downloads = steps('publish').filter((s) => s.uses?.startsWith('actions/download-artifact@'));
    expect(downloads.map((d) => d.with)).toEqual([
      { pattern: 'docker-digest-standard-*', 'merge-multiple': true, path: '${{ runner.temp }}/digests/standard' },
      { pattern: 'docker-digest-offline-*', 'merge-multiple': true, path: '${{ runner.temp }}/digests/offline' },
    ]);
  });
});

describe('the Release workflow', () => {
  const release = parse(read('.github/workflows/release.yml')) as Workflow;
  const docker = release.jobs.docker!;

  it('publishes the image on Docker Hub for a release once it is out, never for a release candidate', () => {
    expect(docker.uses).toBe('./.github/workflows/docker-publish.yml');
    expect(docker.needs).toEqual(['version', 'release']);
    expect(docker.if).toBe("needs.version.outputs.prerelease == 'false' && needs.release.result == 'success'");
    expect(docker.with).toEqual({ version: '${{ needs.version.outputs.tag }}' });
    expect(docker.permissions).toEqual({ contents: 'read' });
  });

  it('passes on the two Docker Hub secrets alone, never all of its own', () => {
    expect(docker.secrets).toEqual({
      DOCKERHUB_USERNAME: '${{ secrets.DOCKERHUB_USERNAME }}',
      DOCKERHUB_TOKEN: '${{ secrets.DOCKERHUB_TOKEN }}',
    });
  });
});

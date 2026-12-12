import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { stuck } from './timeouts';
import {
  DOCKER_IMAGE,
  FLAVORS,
  PLATFORMS,
  buildArgs,
  configLayers,
  copyArgs,
  flavorOf,
  digestFrom,
  digestOf,
  indexContents,
  latestPlan,
  missingAt,
  mergeArgs,
  listedDigests,
  platformOfFile,
  publishPlan,
  sameLayers,
  validImage,
} from '../scripts/docker/publish';

// Harness Relay's image on Docker Hub (scripts/docker/publish.ts, .github/workflows/docker-publish.yml,
// called by release.yml): what is published, under which tags, and that the workflows do it in the
// order that keeps a broken image or a release candidate off Docker Hub. The Docker workflow
// (docker.yml) runs the same steps for real against a registry on its runner.

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const SCRIPT = join(ROOT, 'scripts', 'docker', 'publish.ts');
const DIGEST_A = `sha256:${'a'.repeat(64)}`;
const DIGEST_B = `sha256:${'b'.repeat(64)}`;
/**
 * What each platform's push made, as a registry gives it: an index of the platform's image and the image's
 * attestation, under the digest the build wrote (DIGEST_A for linux/amd64, DIGEST_B for linux/arm64); and so
 * what `imagetools create` lists in the index it makes of them.
 */
const IMAGE_A = `sha256:${'1'.repeat(64)}`;
const ATTESTATION_A = `sha256:${'2'.repeat(64)}`;
const IMAGE_B = `sha256:${'3'.repeat(64)}`;
const ATTESTATION_B = `sha256:${'4'.repeat(64)}`;
const ATTESTATION = { 'vnd.docker.reference.type': 'attestation-manifest' };
const platformIndex = (image: string, attestation: string, architecture: string) =>
  JSON.stringify({
    mediaType: 'application/vnd.oci.image.index.v1+json',
    manifests: [
      { digest: image, platform: { os: 'linux', architecture } },
      { digest: attestation, platform: { os: 'unknown', architecture: 'unknown' }, annotations: ATTESTATION },
    ],
  });
const PUSHED: Record<string, string> = {
  [DIGEST_A]: platformIndex(IMAGE_A, ATTESTATION_A, 'amd64'),
  [DIGEST_B]: platformIndex(IMAGE_B, ATTESTATION_B, 'arm64'),
};

/** What the Docker Hub workflow's attest job may do, and so what the Release workflow gives it. */
const ATTEST_PERMISSIONS = { contents: 'read', 'id-token': 'write', attestations: 'write', 'artifact-metadata': 'write' };
const COMMIT = '0123456789abcdef0123456789abcdef01234567';

const scratch = mkdtempSync(join(tmpdir(), 'relay-docker-publish-test-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

describe('the images Docker Hub gets', () => {
  it("are the Dockerfile's relay stage, the one the last stage builds on by default, and its offline stage on it", () => {
    expect(FLAVORS).toEqual({
      standard: { target: 'relay', suffix: '', newest: 'latest' },
      offline: { target: 'offline', suffix: '-offline', newest: 'offline' },
    });
    expect(read('Dockerfile')).toMatch(/^FROM cgr\.dev\/chainguard\/wolfi-base:latest AS relay$/m);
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

  it('tags a release with its version, and says whether it is the newest (latest is moved apart)', () => {
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11', out, '2026-12-11')).toEqual({
      ok: true,
      version: '2026-12-11',
      tags: [`${DOCKER_IMAGE}:2026-12-11`],
      latest: true,
    });
    expect(publishPlan(DOCKER_IMAGE, ' 2026-12-11.1 ', out, '2026-12-11.1')).toMatchObject({
      ok: true,
      tags: [`${DOCKER_IMAGE}:2026-12-11.1`],
    });
  });

  it('tags the offline image with its version and -offline', () => {
    expect(publishPlan(DOCKER_IMAGE, '2026-12-11', out, '2026-12-11', 'offline')).toEqual({
      ok: true,
      version: '2026-12-11',
      tags: [`${DOCKER_IMAGE}:2026-12-11-offline`],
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

  it('an older release published again gets its version alone', () => {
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

describe('missingAt()', () => {
  const dockerfile = [
    'FROM node:24 AS build',
    'FROM node:${NODE_VERSION}-bookworm AS relay',
    'FROM relay AS offline',
    'FROM ${RELAY_BASE}',
  ].join('\n');

  it("takes a release's commit with both images' stages and the script, and names what an older one lacks", () => {
    expect(missingAt(dockerfile, true)).toBeUndefined();
    expect(missingAt(undefined, false)).toBe('no Dockerfile');
    expect(missingAt('FROM node:24 AS relay\nFROM ${RELAY_BASE}', true)).toBe('no offline stage in its Dockerfile');
    expect(missingAt('FROM node:24\n# AS relay', true)).toBe('no relay or offline stage in its Dockerfile');
    expect(missingAt(dockerfile, false)).toBe('no scripts/docker/publish.ts');
    // A stage named so only in passing is not one.
    expect(missingAt('FROM node:24 AS relay-old\nFROM relay AS offline2', true)).toBe('no relay or offline stage in its Dockerfile');
  });
});

describe('latestPlan()', () => {
  it("points latest and offline at GitHub's newest release's images, whichever release a run published", () => {
    expect(latestPlan(DOCKER_IMAGE, '2026-12-11', 'standard')).toEqual({
      version: '2026-12-11',
      from: `${DOCKER_IMAGE}:2026-12-11`,
      to: `${DOCKER_IMAGE}:latest`,
    });
    expect(latestPlan(DOCKER_IMAGE, '2026-12-11.2', 'offline')).toEqual({
      version: '2026-12-11.2',
      from: `${DOCKER_IMAGE}:2026-12-11.2-offline`,
      to: `${DOCKER_IMAGE}:offline`,
    });
  });

  it('moves nothing without a newest release, for one that is no release version, or for a repository that is not one', () => {
    expect(latestPlan(DOCKER_IMAGE, undefined, 'standard')).toBeUndefined();
    for (const bad of ['2026-12-11-rc', '2026-12-11.1-rc.2', 'v2026-12-11', ' 2026-12-11', 'latest', ''])
      expect(latestPlan(DOCKER_IMAGE, bad, 'standard'), bad).toBeUndefined();
    expect(latestPlan('Agentic/Relay', '2026-12-11', 'standard')).toBeUndefined();
  });
});

describe('configLayers() and sameLayers()', () => {
  const ids = [`sha256:${'1'.repeat(64)}`, `sha256:${'2'.repeat(64)}`];
  const config = { architecture: 'amd64', os: 'linux', rootfs: { type: 'layers', diff_ids: ids } };

  it("reads an image's layers from its config, of one platform or the platform's of several", () => {
    expect(configLayers(JSON.stringify(config), 'linux/amd64')).toEqual(ids);
    expect(
      configLayers(JSON.stringify({ 'linux/amd64': config, 'linux/arm64': { rootfs: { diff_ids: [ids[0]] } } }), 'linux/arm64'),
    ).toEqual([ids[0]]);
    for (const bad of [
      {},
      { rootfs: {} },
      { rootfs: { diff_ids: [] } },
      { rootfs: { diff_ids: ['sha256:00'] } },
      { 'linux/arm64': config },
    ])
      expect(() => configLayers(JSON.stringify(bad), 'linux/amd64'), JSON.stringify(bad)).toThrow('No layers of linux/amd64');
  });

  it('takes two images for one only when every layer is the same, in order', () => {
    expect(sameLayers(ids, [...ids])).toBe(true);
    expect(sameLayers(ids, [...ids].reverse())).toBe(false);
    expect(sameLayers(ids, ids.slice(0, 1))).toBe(false);
    expect(sameLayers(ids, [...ids, ids[0]!])).toBe(false);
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

  it('copies a tag published already to the tags missing, as it is: one source and no annotation', () => {
    expect(copyArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:2026-12-11-offline`], `${DOCKER_IMAGE}:2026-12-11`)).toEqual([
      'buildx',
      'imagetools',
      'create',
      '--tag',
      `${DOCKER_IMAGE}:2026-12-11-offline`,
      `${DOCKER_IMAGE}:2026-12-11`,
    ]);
    expect(() => copyArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:latest`], 'someone/else:latest')).toThrow('is not a tag of');
    expect(() => copyArgs(DOCKER_IMAGE, ['someone/else:latest'], `${DOCKER_IMAGE}:latest`)).toThrow('is not a tag of');
    expect(() => copyArgs(DOCKER_IMAGE, [], `${DOCKER_IMAGE}:latest`)).toThrow('No tag');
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
    // Every digest it lists, its platforms' images and their attestations, sorted; none for one image's manifest.
    expect(listedDigests(PUSHED[DIGEST_B]!)).toEqual([IMAGE_B, ATTESTATION_B].sort());
    expect(listedDigests(JSON.stringify(index))).toEqual([DIGEST_A, DIGEST_A, DIGEST_B, DIGEST_B]);
    expect(listedDigests(JSON.stringify({ schemaVersion: 2, layers: [] }))).toBeUndefined();
  });

  it("gives an image's digest from its manifest's bytes, as the registry does", () => {
    const raw = JSON.stringify({ schemaVersion: 2, manifests: [] });
    expect(digestOf(raw)).toBe(`sha256:${createHash('sha256').update(raw).digest('hex')}`);
    expect(digestOf(raw)).toMatch(/^sha256:[0-9a-f]{64}$/);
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

describe.skipIf(process.platform === 'win32')('scripts/docker/publish.ts plan', () => {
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
  /** What GitHub has at the release's commit: its Dockerfile, and this script unless `script` is false. */
  const atCommit = (dockerfile: string | undefined, script = true) => ({
    ...(dockerfile === undefined
      ? {}
      : {
          [`repos/${repo}/contents/Dockerfile?ref=${COMMIT}`]: { encoding: 'base64', content: Buffer.from(dockerfile).toString('base64') },
        }),
    ...(script ? { [`repos/${repo}/contents/scripts/docker/publish.ts?ref=${COMMIT}`]: { encoding: 'base64', content: '' } } : {}),
  });
  const DOCKERFILE = 'FROM node:24-bookworm AS relay\nFROM relay AS offline\nFROM ${RELAY_BASE}\n';
  const out = (file: string) =>
    Object.fromEntries(
      readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((l) => l.split(/=(.*)/s).slice(0, 2)),
    );

  it("writes the release's commit, its version's tags, and whether it is GitHub's newest", () => {
    const bin = gh({
      [`repos/${repo}/releases/tags/2026-12-11`]: { tag_name: '2026-12-11', draft: false, prerelease: false },
      [`repos/${repo}/releases/latest`]: { tag_name: '2026-12-11' },
      [`repos/${repo}/git/ref/tags/2026-12-11`]: { object: { type: 'commit', sha: COMMIT } },
      ...atCommit(DOCKERFILE),
    });
    const file = join(scratch, 'output-latest');
    const r = runScript(['plan', '2026-12-11'], { GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: file }, bin);
    expect(r.status, r.stderr).toBe(0);
    expect(out(file)).toEqual({
      commit: COMMIT,
      tags: `${DOCKER_IMAGE}:2026-12-11`,
      offline_tags: `${DOCKER_IMAGE}:2026-12-11-offline`,
      latest: 'true',
    });
  });

  it('follows a tag object to its commit, and leaves latest where a newer release has it', () => {
    const bin = gh({
      [`repos/${repo}/releases/tags/2026-12-10`]: { draft: false, prerelease: false },
      [`repos/${repo}/releases/latest`]: { tag_name: '2026-12-11' },
      [`repos/${repo}/git/ref/tags/2026-12-10`]: { object: { type: 'tag', sha: 'f'.repeat(40) } },
      [`repos/${repo}/git/tags/${'f'.repeat(40)}`]: { object: { type: 'commit', sha: COMMIT } },
      ...atCommit(DOCKERFILE),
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

  it('refuses a release from before the Docker images, which could never be built and checked, writing nothing', () => {
    const release = {
      [`repos/${repo}/releases/tags/2026-12-10.3`]: { draft: false, prerelease: false },
      [`repos/${repo}/releases/latest`]: { tag_name: '2026-12-10.3' },
      [`repos/${repo}/git/ref/tags/2026-12-10.3`]: { object: { type: 'commit', sha: COMMIT } },
    };
    const file = join(scratch, 'output-before');
    const env = { GITHUB_REPOSITORY: repo, GITHUB_OUTPUT: file };
    for (const [files, lacks] of [
      [atCommit(undefined, false), 'no Dockerfile'],
      [atCommit('FROM node:24-bookworm AS relay\nFROM ${RELAY_BASE}\n'), 'no offline stage in its Dockerfile'],
      [atCommit(DOCKERFILE, false), 'no scripts/docker/publish.ts'],
    ] as const) {
      const r = runScript(['plan', '2026-12-10.3'], env, gh({ ...release, ...files }));
      expect(r.status).toBe(1);
      expect(r.stderr).toContain(`2026-12-10.3 (${COMMIT}) came before Harness Relay's Docker images, with ${lacks}`);
    }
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

describe.skipIf(process.platform === 'win32')('scripts/docker/publish.ts build --push, same, merge and latest', () => {
  /**
   * docker, as far as the script asks it: buildx build writes the metadata file it is given, imagetools
   * create logs its arguments, imagetools inspect --raw answers from INDEX (or INDEX_<tag's last part>:
   * `unmade`, not found until create made it, then INDEX); with FRESH, a tag create has not made yet is
   * not found; an image by its digest, as the build pushed it, from PUSHED.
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
if (a[0] === 'image' && a[1] === 'inspect') {
  if (!process.env.LOADED) { process.stderr.write('Error: No such image'); process.exit(1); }
  process.stdout.write(process.env.LOADED);
  process.exit(0);
}
if (a[1] === 'imagetools' && a[2] === 'inspect' && a.includes('{{json .Image}}')) {
  process.stdout.write(process.env.CONFIG);
  process.exit(0);
}
const made = process.env.DOCKER_LOG + '.tags';
if (a[1] === 'imagetools' && a[2] === 'inspect' && a.at(-1).includes('@sha256:')) {
  const pushed = process.env.PUSHED ? JSON.parse(process.env.PUSHED) : ${JSON.stringify(PUSHED)};
  const answer = pushed[a.at(-1).split('@')[1]];
  if (!answer) { process.stderr.write('ERROR: ' + a.at(-1) + ': not found'); process.exit(1); }
  process.stdout.write(answer);
  process.exit(0);
}
if (a[1] === 'imagetools' && a[2] === 'create') {
  a.forEach((v, i) => { if (v === '--tag') fs.appendFileSync(made, a[i + 1] + '\\n'); });
  process.exit(0);
}
if (a[1] === 'imagetools' && a[2] === 'inspect') {
  if (process.env.FRESH && !(fs.existsSync(made) ? fs.readFileSync(made, 'utf8').split('\\n') : []).includes(a.at(-1))) {
    process.stderr.write('ERROR: ' + a.at(-1) + ': not found'); process.exit(1);
  }
  const tag = a.at(-1).split(':').at(-1);
  const created = fs.existsSync(made) && fs.readFileSync(made, 'utf8').split('\\n').includes(a.at(-1));
  let answer = process.env['INDEX_' + tag.replace(/\\W/g, '_')] ?? process.env.INDEX;
  if (answer === 'unmade') answer = created ? process.env.INDEX : 'missing';
  if (answer === 'missing') { process.stderr.write('ERROR: ' + a.at(-1) + ': not found'); process.exit(1); }
  if (answer === 'down') { process.stderr.write('ERROR: failed to do request: connection refused'); process.exit(1); }
  process.stdout.write(answer);
}`,
    );
    return bin;
  };
  // As `imagetools create` makes it of what this run pushed (PUSHED): each platform's image and its
  // attestation.
  const index = (platforms: string[], attestations = platforms.length, digests: Record<string, string> = {}) =>
    JSON.stringify({
      manifests: [
        ...platforms.map((p) => ({
          digest: digests[p] ?? (p === 'linux/amd64' ? IMAGE_A : IMAGE_B),
          platform: { os: p.split('/')[0], architecture: p.split('/')[1] },
        })),
        ...Array.from({ length: attestations }, (_, i) => ({
          digest: [ATTESTATION_A, ATTESTATION_B][i] ?? `sha256:${'5'.repeat(64)}`,
          platform: { os: 'unknown', architecture: 'unknown' },
          annotations: ATTESTATION,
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
      { DOCKER_LOG: log, INDEX: index(['linux/amd64', 'linux/arm64']), FRESH: '1' },
      bin,
    );
    expect(r.status, r.stderr).toBe(0);
    const inspect = (tag: string) => ['buildx', 'imagetools', 'inspect', '--raw', tag];
    const [askedFirst, askedSecond, pushedA, pushedB, create, ...inspects] = calls(log);
    // Each tag asked about first: neither published yet. Then what this run pushed, before anything is
    // published: the index it makes must list it and nothing else.
    expect([askedFirst, askedSecond]).toEqual([inspect(`${DOCKER_IMAGE}:2026-12-11`), inspect(`${DOCKER_IMAGE}:latest`)]);
    expect([pushedA, pushedB]).toEqual([inspect(`${DOCKER_IMAGE}@${DIGEST_A}`), inspect(`${DOCKER_IMAGE}@${DIGEST_B}`)]);
    expect(create!.slice(0, 3)).toEqual(['buildx', 'imagetools', 'create']);
    expect(create!.slice(-2)).toEqual([`${DOCKER_IMAGE}@${DIGEST_A}`, `${DOCKER_IMAGE}@${DIGEST_B}`]);
    expect(inspects).toEqual([inspect(`${DOCKER_IMAGE}:2026-12-11`), inspect(`${DOCKER_IMAGE}:latest`)]);
  });

  it(
    'gives the digest of the image it made for its attestation, and none for an image an earlier run published',
    () => {
      const bin = docker();
      const dir = join(scratch, 'digests-output');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'linux-amd64'), `${DIGEST_A}\n`);
      writeFileSync(join(dir, 'linux-arm64'), `${DIGEST_B}\n`);
      const files = [join(dir, 'linux-amd64'), join(dir, 'linux-arm64')];
      const both = index(['linux/amd64', 'linux/arm64']);
      const tags = `${DOCKER_IMAGE}:2026-12-11 ${DOCKER_IMAGE}:latest`;
      let runs = 0;
      const run = (args: string[], extra: Record<string, string>) => {
        const out = join(scratch, `output-${++runs}`);
        writeFileSync(out, '');
        const r = runScript(
          ['merge', ...args, ...files],
          { DOCKER_LOG: join(scratch, `output-${runs}.log`), GITHUB_OUTPUT: out, ...extra },
          bin,
        );
        return { ...r, output: readFileSync(out, 'utf8') };
      };
      // Made by this run, of what it pushed (each platform an index of its image and the image's attestation,
      // which the index made lists in their stead): the index's digest, as the registry has its bytes.
      const made = run(['--version', '2026-12-11', '--tags', tags, '--output', 'standard'], { INDEX: both, FRESH: '1' });
      expect(made.status, made.stderr).toBe(0);
      expect(made.output).toBe(`standard=${digestOf(both)}\n`);
      // Published already, whole, or a tag missing made from one published already, of other images than this
      // run pushed: an earlier run's image, never attested by this one.
      const earlier = index(['linux/amd64', 'linux/arm64'], 2, { 'linux/arm64': `sha256:${'c'.repeat(64)}` });
      const kept = run(['--tags', `${DOCKER_IMAGE}:2026-12-11`, '--output', 'standard'], { INDEX: earlier });
      expect(kept.status, kept.stderr).toBe(0);
      expect(kept.output).toBe('standard=\n');
      const half = run(['--tags', tags, '--output', 'standard'], { INDEX: earlier, INDEX_latest: 'unmade' });
      expect(half.status, half.stderr).toBe(0);
      expect(calls(join(scratch, `output-${runs}.log`)).filter((c) => c[2] === 'create')).toHaveLength(1);
      expect(half.output).toBe('standard=\n');
      // Published already of what this run pushed: by an earlier attempt of this run (Re-run failed jobs, after
      // one that failed once it was published), so its digest, whole or with a tag missing.
      const again = run(['--tags', tags, '--output', 'standard'], { INDEX: both });
      expect(again.status, again.stderr).toBe(0);
      expect(again.output).toBe(`standard=${digestOf(both)}\n`);
      const rest = run(['--tags', tags, '--output', 'standard'], { INDEX: both, INDEX_latest: 'unmade' });
      expect(rest.status, rest.stderr).toBe(0);
      expect(rest.output).toBe(`standard=${digestOf(both)}\n`);
      // Of what this run pushed and more: not this run's image alone, so nothing.
      const more = run(['--tags', tags, '--output', 'standard'], { INDEX: index(['linux/amd64', 'linux/arm64'], 3) });
      expect(more.status, more.stderr).toBe(0);
      expect(more.output).toBe('standard=\n');
      // What it pushed cannot be read, every tag published: stops, as nothing can be said of it.
      const unknown = run(['--tags', tags, '--output', 'standard'], { INDEX: both, PUSHED: '{}' });
      expect(unknown.status).toBe(1);
      expect(unknown.stderr).toContain(`${DIGEST_A} cannot be read`);
      expect(unknown.output).toBe('');
      // No tag: refused before anything is asked.
      const none = run(['--tags', '', '--output', 'standard'], { INDEX: both });
      expect(none.status).toBe(1);
      expect(none.stderr).toContain('No tag to publish under');
      expect(existsSync(join(scratch, `output-${runs}.log`))).toBe(false);
      // Made now, but read back naming other images than this run's: fails, with no digest to attest.
      const other = run(['--tags', tags, '--output', 'standard'], {
        INDEX: earlier,
        FRESH: '1',
      });
      expect(other.status).toBe(1);
      expect(other.stderr).toContain(`${DOCKER_IMAGE}:2026-12-11 lists `);
      expect(other.stderr).toContain(`sha256:${'c'.repeat(64)}, not what this run pushed: `);
      expect(other.output).toBe('');
      // The index this run's digests name, not the images in them (as `imagetools create` never makes it): refused.
      const flat = run(['--tags', tags, '--output', 'standard'], {
        INDEX: index(['linux/amd64', 'linux/arm64'], 2, { 'linux/amd64': DIGEST_A, 'linux/arm64': DIGEST_B }),
        FRESH: '1',
      });
      expect(flat.status).toBe(1);
      expect(flat.output).toBe('');
      // What it pushed cannot be read: stops before anything is published, so that a run again makes it.
      const unread = run(['--tags', tags, '--output', 'standard'], {
        INDEX: both,
        FRESH: '1',
        PUSHED: JSON.stringify({ [DIGEST_A]: PUSHED[DIGEST_A] }),
      });
      expect(unread.status).toBe(1);
      expect(unread.stderr).toContain(`${DIGEST_B} cannot be read`);
      expect(unread.output).toBe('');
      expect(calls(join(scratch, `output-${runs}.log`)).some((c) => c[2] === 'create')).toBe(false);
      // Without --output, nothing written; a name that is not one: refused before anything is asked.
      const quiet = run(['--tags', tags], { INDEX: both, FRESH: '1' });
      expect(quiet.status, quiet.stderr).toBe(0);
      expect(quiet.output).toBe('');
      const bad = run(['--tags', tags, '--output', 'a=b'], { INDEX: both, FRESH: '1' });
      expect(bad.status).toBe(1);
      expect(bad.stderr).toContain('--output a=b: a name of lowercase letters, digits and _');
      expect(existsSync(join(scratch, `output-${runs}.log`))).toBe(false);
    },
    // A dozen runs of the script, each starting tsx.
    stuck(30_000),
  );

  it("never moves a version's tag published already: keeps it, publishes only the tags missing, and stops on one it cannot read or that lacks a platform", () => {
    const bin = docker();
    const dir = join(scratch, 'digests-kept');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'linux-amd64'), `${DIGEST_A}\n`);
    writeFileSync(join(dir, 'linux-arm64'), `${DIGEST_B}\n`);
    const files = [join(dir, 'linux-amd64'), join(dir, 'linux-arm64')];
    const both = index(['linux/amd64', 'linux/arm64']);
    const creates = (log: string) => calls(log).filter((c) => c[2] === 'create');
    // Published already, whole: kept, nothing created.
    const keptLog = join(scratch, 'kept.log');
    const kept = runScript(
      ['merge', '--version', '2026-12-11', '--tags', `${DOCKER_IMAGE}:2026-12-11`, ...files],
      { DOCKER_LOG: keptLog, INDEX: both },
      bin,
    );
    expect(kept.status, kept.stderr).toBe(0);
    expect(kept.stdout).toContain(`${DOCKER_IMAGE}:2026-12-11 is published already: kept as it is`);
    expect(creates(keptLog)).toEqual([]);
    // One tag there, one missing: only the missing one is made, from the one there (its index as it is,
    // not this run's digests), and read back the same as it.
    const halfLog = join(scratch, 'half.log');
    const tags = `${DOCKER_IMAGE}:2026-12-11 ${DOCKER_IMAGE}:2026-12-11-offline`;
    const half = runScript(
      ['merge', '--tags', tags, ...files],
      { DOCKER_LOG: halfLog, INDEX: both, INDEX_2026_12_11_offline: 'unmade' },
      bin,
    );
    expect(half.status, half.stderr).toBe(0);
    expect(creates(halfLog)).toEqual([
      ['buildx', 'imagetools', 'create', '--tag', `${DOCKER_IMAGE}:2026-12-11-offline`, `${DOCKER_IMAGE}:2026-12-11`],
    ]);
    expect(calls(halfLog).at(-1)).toEqual(['buildx', 'imagetools', 'inspect', '--raw', `${DOCKER_IMAGE}:2026-12-11-offline`]);
    // Made, but naming another index than the one there: refused.
    const otherLog = join(scratch, 'other.log');
    const other = runScript(
      ['merge', '--tags', tags, ...files],
      {
        DOCKER_LOG: otherLog,
        INDEX: index(['linux/amd64', 'linux/arm64'], 3),
        INDEX_2026_12_11: both,
        INDEX_2026_12_11_offline: 'unmade',
      },
      bin,
    );
    expect(other.status).toBe(1);
    expect(other.stderr).toContain(`${DOCKER_IMAGE}:2026-12-11-offline names another image than ${DOCKER_IMAGE}:2026-12-11`);
    // A tag there without every platform: refused, nothing made.
    const partLog = join(scratch, 'part.log');
    const part = runScript(
      ['merge', '--tags', `${DOCKER_IMAGE}:2026-12-11`, ...files],
      { DOCKER_LOG: partLog, INDEX: index(['linux/amd64']) },
      bin,
    );
    expect(part.status).toBe(1);
    expect(part.stderr).toContain('is published already, with linux/amd64 and 1 attestations: delete it on the registry');
    expect(creates(partLog)).toEqual([]);
    // The registry not answering: stops, nothing made.
    const downLog = join(scratch, 'down.log');
    const down = runScript(['merge', '--tags', `${DOCKER_IMAGE}:2026-12-11`, ...files], { DOCKER_LOG: downLog, INDEX: 'down' }, bin);
    expect(down.status).toBe(1);
    expect(down.stderr).toContain('cannot be read');
    expect(creates(downLog)).toEqual([]);
  });

  it('takes a pushed image for the one checked only when its layers are the same', () => {
    const bin = docker();
    const file = join(scratch, 'same-linux-arm64');
    writeFileSync(file, `${DIGEST_A}\n`);
    const layers = [`sha256:${'1'.repeat(64)}`, `sha256:${'2'.repeat(64)}`];
    const config = (ids: string[]) => JSON.stringify({ architecture: 'arm64', os: 'linux', rootfs: { type: 'layers', diff_ids: ids } });
    const log = join(scratch, 'same.log');
    const env = (extra: Record<string, string>) => ({
      DOCKER_LOG: log,
      DOCKER_IMAGE: 'localhost:5000/harness-relay',
      GITHUB_ACTIONS: 'true',
      ...extra,
    });
    const args = ['same', 'harness-relay:publish', '--platform', 'linux/arm64', file];
    const ok = runScript(args, env({ LOADED: JSON.stringify(layers), CONFIG: config(layers) }), bin);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout).toContain('is harness-relay:publish, the image checked: 2 layers, the same');
    expect(calls(log).slice(-2)).toEqual([
      ['image', 'inspect', '--format', '{{json .RootFS.Layers}}', 'harness-relay:publish'],
      ['buildx', 'imagetools', 'inspect', '--format', '{{json .Image}}', `localhost:5000/harness-relay@${DIGEST_A}`],
    ]);
    // Built again (another layer): not the image checked, and the job stops before its digest goes on.
    const rebuilt = runScript(args, env({ LOADED: JSON.stringify(layers), CONFIG: config([layers[0]!, `sha256:${'3'.repeat(64)}`]) }), bin);
    expect(rebuilt.status).toBe(1);
    expect(rebuilt.stderr).toContain(`::error::localhost:5000/harness-relay@${DIGEST_A} is not the image checked`);
    const gone = runScript(args, env({ CONFIG: config(layers) }), bin);
    expect(gone.status).toBe(1);
    expect(gone.stderr).toContain('harness-relay:publish cannot be read');
    writeFileSync(file, 'nothing\n');
    expect(runScript(args, env({}), bin).stderr).toContain('holds no digest');
    expect(runScript(['same', 'harness-relay:publish', file], env({}), bin).stderr).toContain('Usage');
  });

  it("points latest and offline at GitHub's newest release's images, leaving one that is not published yet where it is", () => {
    const bin = docker();
    const gh = mkdtempSync(join(scratch, 'gh-latest-'));
    standIn(
      gh,
      'gh',
      `if (process.argv[3] !== 'repos/Agentic-System-Lab/harness-relay/releases/latest') process.exit(1);
process.stdout.write(JSON.stringify({ tag_name: process.env.NEWEST }));`,
    );
    const both = index(['linux/amd64', 'linux/arm64']);
    const log = join(scratch, 'latest.log');
    const env = (extra: Record<string, string>) => ({
      DOCKER_LOG: log,
      GITHUB_REPOSITORY: 'Agentic-System-Lab/harness-relay',
      NEWEST: '2026-12-11',
      ...extra,
    });
    const run = (extra: Record<string, string>) => runScript(['latest'], env(extra), `${gh}${delimiter}${bin}`);
    const r = run({ INDEX: both, INDEX_2026_12_11_offline: 'missing' });
    expect(r.status, r.stderr).toBe(0);
    const digest = `sha256:${createHash('sha256').update(both).digest('hex')}`;
    const create = calls(log).find((c) => c[2] === 'create')!;
    expect(create).toEqual(mergeArgs(DOCKER_IMAGE, [`${DOCKER_IMAGE}:latest`], [digest], '2026-12-11'));
    expect(calls(log).filter((c) => c[2] === 'create')).toHaveLength(1);
    expect(r.stdout).toContain(`${DOCKER_IMAGE}:latest is ${DOCKER_IMAGE}:2026-12-11: linux/amd64, linux/arm64, 2 attestations`);
    expect(r.stdout).toContain(`${DOCKER_IMAGE}:2026-12-11-offline is not published yet: ${DOCKER_IMAGE}:offline stays where it is`);
    // A registry that cannot be reached is no image not published yet: it fails.
    const down = run({ INDEX: 'down' });
    expect(down.status).toBe(1);
    expect(down.stderr).toContain('cannot be read');
    // Read back with another platform than the newest's: it fails.
    const apart = run({ INDEX: both, INDEX_latest: index(['linux/amd64']), INDEX_offline: index(['linux/amd64']) });
    expect(apart.status).toBe(1);
    expect(apart.stderr).toContain(`${DOCKER_IMAGE}:latest has linux/amd64, not ${DOCKER_IMAGE}:2026-12-11's linux/amd64, linux/arm64`);
    // No newest release, or a newest that is no release version: nothing moves.
    writeFileSync(log, '');
    for (const newest of ['', '2026-12-11-rc']) {
      const none = run({ NEWEST: newest, INDEX: both });
      expect(none.status, none.stderr).toBe(0);
      expect(none.stdout).toContain(`${DOCKER_IMAGE}:latest stays where it is`);
    }
    expect(readFileSync(log, 'utf8')).toBe('');
  });

  it('fails when a tag lacks a platform or its attestation, or names another image than the first', () => {
    const bin = docker();
    const dir = join(scratch, 'digests');
    const files = [join(dir, 'linux-amd64'), join(dir, 'linux-arm64')];
    const tags = `${DOCKER_IMAGE}:2026-12-11 ${DOCKER_IMAGE}:latest`;
    // Each run its own log, and so its own registry: the tags one run made are not there for the next.
    let runs = 0;
    const env = (extra: Record<string, string>) => ({ DOCKER_LOG: join(scratch, `merge-fail-${++runs}.log`), FRESH: '1', ...extra });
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

type Step = {
  name?: string;
  id?: string;
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
};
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

  it('runs only when the Release workflow calls it or by hand, never for a push or a pull request, and may only read the repository but to attest', () => {
    expect(Object.keys(wf.on).sort()).toEqual(['workflow_call', 'workflow_dispatch']);
    expect(wf.permissions).toEqual({ contents: 'read' });
    for (const [name, job] of Object.entries(jobs)) if (name !== 'attest') expect(job.permissions, name).toBeUndefined();
    // The one job that signs, which runs nothing of the repository's own: no checkout, no npm, only a check
    // of two commits.
    expect(jobs.attest!.permissions).toEqual(ATTEST_PERMISSIONS);
    expect(steps('attest').some((s) => s.uses?.startsWith('actions/checkout@') || s.uses?.startsWith('actions/setup-node@'))).toBe(false);
    expect(
      steps('attest')
        .filter((s) => s.run)
        .map((s) => s.id),
    ).toEqual(['own']);
  });

  it('publishes to Docker Hub as DOCKERHUB_IMAGE says, agenticsystemlab/harness-relay by default', () => {
    expect(wf.env.DOCKER_IMAGE).toBe(`\${{ vars.DOCKERHUB_IMAGE || '${DOCKER_IMAGE}' }}`);
  });

  it("checks the release and the secrets first, and builds only on what it found: the release's own commit", () => {
    expect(jobs.build!.needs).toBe('plan');
    const plan = steps('plan').find((s) => s.id === 'plan')!;
    expect(plan.env?.VERSION).toBe('${{ inputs.version }}');
    expect(plan.run).toContain('node scripts/docker/publish.ts plan "$VERSION"');
    expect(plan.run!.indexOf('SECRETS_SET')).toBeLessThan(plan.run!.indexOf('scripts/docker/publish.ts plan'));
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
    expect(steps('build')[smoke]!.run).toBe('node scripts/docker/publish.ts smoke harness-relay:publish --flavor "$FLAVOR"');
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
        ...['build', 'publish', 'attest', 'latest'].flatMap(() => ['${{ secrets.DOCKERHUB_USERNAME }}', '${{ secrets.DOCKERHUB_TOKEN }}']),
      ].sort(),
    );
    for (const job of ['build', 'publish', 'attest', 'latest']) {
      for (const s of steps(job)) {
        const uses = JSON.stringify(s).includes('secrets.');
        expect(uses, `${job}: ${s.name ?? s.uses}`).toBe(s.uses?.startsWith('docker/login-action@') ?? false);
      }
    }
  });

  it("publishes under the version only once both platforms are pushed and compared, never waiting on another version's run", () => {
    expect(jobs.publish!.needs).toEqual(['plan', 'build']);
    // One run at a time for a version (the Release workflow's and one by hand), the later keeping what the
    // earlier published; another version's run never waits on it.
    expect(jobs.publish!.concurrency).toEqual({ group: 'docker-hub-${{ inputs.version }}', 'cancel-in-progress': false });
    expect(jobs.publish!.concurrency!.group).not.toBe(jobs.latest!.concurrency!.group);
    const plan = at('publish', (s) => s.id === 'plan');
    const standard = at('publish', (s) => s.id === 'standard');
    const offline = at('publish', (s) => s.id === 'offline');
    expect(plan).toBeGreaterThan(-1);
    expect(plan).toBeLessThan(standard);
    expect(standard).toBeLessThan(offline);
    const one = steps('publish')[standard]!;
    const other = steps('publish')[offline]!;
    expect(one.env?.TAGS).toBe('${{ steps.plan.outputs.tags }}');
    expect(other.env?.OFFLINE_TAGS).toBe('${{ steps.plan.outputs.offline_tags }}');
    // Each image's digest, when this run made it, for the attest job.
    expect(one.run).toBe(
      'node scripts/docker/publish.ts merge --version "$VERSION" --tags "$TAGS" --output standard "$RUNNER_TEMP"/digests/standard/*',
    );
    expect(other.run).toContain(
      'node scripts/docker/publish.ts merge --version "$VERSION" --tags "$OFFLINE_TAGS" --output offline "$RUNNER_TEMP"/digests/offline/*',
    );
    expect(jobs.publish!.outputs).toEqual({
      standard: '${{ steps.standard.outputs.standard }}',
      offline: '${{ steps.offline.outputs.offline }}',
    });
    // Each flavor's digests apart, so that neither image is put together from the other's.
    const downloads = steps('publish').filter((s) => s.uses?.startsWith('actions/download-artifact@'));
    expect(downloads.map((d) => d.with)).toEqual([
      { pattern: 'docker-digest-standard-*', 'merge-multiple': true, path: '${{ runner.temp }}/digests/standard' },
      { pattern: 'docker-digest-offline-*', 'merge-multiple': true, path: '${{ runner.temp }}/digests/offline' },
    ]);
  });

  it('uploads a digest only once what was pushed is the image checked', () => {
    const push = at('build', (s) => s.name === 'Push it by its digest');
    const same = at('build', (s) => s.name === 'Check that it is the image checked');
    const upload = at('build', (s) => s.uses?.startsWith('actions/upload-artifact@') ?? false);
    expect(push).toBeLessThan(same);
    expect(same).toBeLessThan(upload);
    expect(steps('build')[same]!.run).toBe(
      'node scripts/docker/publish.ts same harness-relay:publish --platform "$PLATFORM" "$RUNNER_TEMP/digests/${{ matrix.file }}"',
    );
  });

  it('points latest and offline at the newest release last, one run at a time, whichever release the run published', () => {
    expect(jobs.latest!.needs).toBe('publish');
    expect(jobs.latest!.concurrency).toEqual({ group: 'docker-hub-latest', 'cancel-in-progress': false });
    const step = steps('latest').find((s) => s.run?.includes('scripts/docker/publish.ts latest'))!;
    expect(step.run).toBe('node scripts/docker/publish.ts latest');
    expect(step.env?.GH_TOKEN).toBe('${{ github.token }}');
    expect(Object.keys(jobs)).toEqual(['plan', 'build', 'publish', 'attest', 'latest']);
  });

  it('attests each image this run made from its own commit, never one an earlier run published, a job each, after publish (even one that failed after one image), with latest never waiting on it', () => {
    const attest = jobs.attest!;
    expect(attest.needs).toEqual(['plan', 'publish']);
    expect(attest.if).toBe("${{ !cancelled() && (needs.publish.outputs.standard != '' || needs.publish.outputs.offline != '') }}");
    expect(jobs.latest!.needs).toBe('publish');
    // A job for each image, neither stopping the other: running a failed one again never signs the other twice.
    expect(attest.strategy).toEqual({
      'fail-fast': false,
      matrix: {
        include: [
          { flavor: 'standard', suffix: '' },
          { flavor: 'offline', suffix: '-offline' },
        ],
      },
    });
    // Made by this run (its digest), from the commit the run is on, which its provenance names as the source;
    // else nothing signed in to nor attested, with a warning when it was built from another commit.
    const [own, login, sign, ...more] = steps('attest');
    expect(more).toEqual([]);
    expect(own!.id).toBe('own');
    expect(own!.env).toEqual({
      DIGEST: '${{ needs.publish.outputs[matrix.flavor] }}',
      BUILT: '${{ needs.plan.outputs.commit }}',
      SUBJECT: 'docker.io/${{ env.DOCKER_IMAGE }}',
      GH_TOKEN: '${{ github.token }}',
    });
    expect(own!.run).toContain('if [ -z "$DIGEST" ]; then\n  echo "Nothing to attest');
    expect(own!.run).toContain('elif [ "$BUILT" != "$GITHUB_SHA" ]; then\n  echo "::warning::Not attested');
    // Its storage record for this repository, which actions/attest makes last, found already: attested whole by
    // an earlier attempt of this run (only its builds give the digest), not again. (What it does: the next test.)
    expect(own!.run).toContain('gh api "orgs/$GITHUB_REPOSITORY_OWNER/artifacts/$DIGEST/metadata/storage-records"');
    expect(own!.run!.match(/attest=true/g)).toHaveLength(1);
    const ifOwn = "${{ steps.own.outputs.attest == 'true' }}";
    expect(login!.uses).toMatch(/^docker\/login-action@/);
    expect(login!.if).toBe(ifOwn);
    // The repository never through a job's output, which GitHub drops when it holds a secret (the
    // DOCKERHUB_USERNAME is in its name): Docker Hub's, named with its registry as actions/attest asks.
    expect({ uses: sign!.uses, if: sign!.if, with: sign!.with }).toEqual({
      uses: 'actions/attest@v4',
      if: ifOwn,
      with: {
        'subject-name': 'docker.io/${{ env.DOCKER_IMAGE }}',
        'subject-digest': '${{ needs.publish.outputs[matrix.flavor] }}',
        'subject-version': '${{ inputs.version }}${{ matrix.suffix }}',
        'push-to-registry': true,
      },
    });
    expect(JSON.stringify(jobs.publish!.outputs)).not.toContain('subject');
  });
});

describe.skipIf(process.platform === 'win32')("the Docker Hub workflow's attest job, deciding whether to attest", () => {
  const wf = parse(read('.github/workflows/docker-publish.yml')) as Workflow;
  const own = wf.jobs.attest!.steps!.find((s) => s.id === 'own')!;
  const DIGEST = `sha256:${'d'.repeat(64)}`;
  /** The step's script as GitHub runs it (bash -eo pipefail), with gh answering GH_ANSWER: a count, else gh's error. */
  const decide = (env: Record<string, string>) => {
    const dir = mkdtempSync(join(scratch, 'own-'));
    standIn(
      dir,
      'gh',
      `require('node:fs').appendFileSync(process.env.GH_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
const answer = process.env.GH_ANSWER;
if (!/^\\d+$/.test(answer)) { process.stderr.write('gh: ' + answer + '\\n'); process.exit(1); }
process.stdout.write(answer + '\\n');`,
    );
    const output = join(dir, 'output');
    writeFileSync(output, '');
    const log = join(dir, 'gh.log');
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', own.run!], {
      encoding: 'utf8',
      env: {
        PATH: `${dir}${delimiter}${process.env.PATH}`,
        GITHUB_OUTPUT: output,
        RUNNER_TEMP: dir,
        GITHUB_SHA: COMMIT,
        GITHUB_REPOSITORY_OWNER: 'Agentic-System-Lab',
        SUBJECT: `docker.io/${DOCKER_IMAGE}`,
        GH_LOG: log,
        DIGEST,
        BUILT: COMMIT,
        GH_ANSWER: '0',
        ...env,
      },
    });
    const asked = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, attest: readFileSync(output, 'utf8') === 'attest=true\n', asked };
  };

  it('attests an image this run made from its own commit with no storage record yet, and with a warning when GitHub cannot say', () => {
    // GitHub's answer for a digest with no record: no artifacts found.
    for (const answer of ['0', 'no artifacts found (HTTP 404)']) {
      const r = decide({ GH_ANSWER: answer });
      expect(r.status, r.stderr).toBe(0);
      expect(r.attest).toBe(true);
      expect(r.stdout).not.toContain('::warning::');
      expect(r.asked).toEqual([
        JSON.stringify([
          'api',
          `orgs/Agentic-System-Lab/artifacts/${DIGEST}/metadata/storage-records`,
          '--jq',
          '[.storage_records[] | select(.name == env.SUBJECT)] | length',
        ]),
      ]);
    }
    // Perhaps a second time, never not at all: a refusal that lasted would leave it unattested for good.
    for (const answer of ['Bad Gateway (HTTP 502)', 'Not Found (HTTP 404)']) {
      const down = decide({ GH_ANSWER: answer });
      expect(down.status, down.stderr).toBe(0);
      expect(down.attest).toBe(true);
      expect(down.stdout).toContain(`::warning::GitHub could not say whether ${DIGEST} is recorded already (gh: ${answer} ): attested`);
    }
  });

  it('never attests one recorded already, one an earlier run made, or one built from another commit', () => {
    const recorded = decide({ GH_ANSWER: '1' });
    expect(recorded.status, recorded.stderr).toBe(0);
    expect(recorded.attest).toBe(false);
    expect(recorded.stdout).toContain(`Attested already, by an earlier attempt of this run, and recorded: ${DIGEST}`);
    const earlier = decide({ DIGEST: '' });
    expect(earlier.status, earlier.stderr).toBe(0);
    expect(earlier.attest).toBe(false);
    expect(earlier.asked).toEqual([]);
    const other = decide({ BUILT: '1'.repeat(40) });
    expect(other.status, other.stderr).toBe(0);
    expect(other.attest).toBe(false);
    expect(other.stdout).toContain('::warning::Not attested');
    expect(other.asked).toEqual([]);
  });
});

describe('the Release workflow', () => {
  const release = parse(read('.github/workflows/release.yml')) as Workflow;
  const docker = release.jobs.docker!;

  it('publishes the image on Docker Hub for a release once it is out, never for a release candidate', () => {
    expect(docker.uses).toBe('./.github/workflows/docker-publish.yml');
    expect(docker.needs).toEqual(['version', 'release']);
    // !cancelled(), or GitHub's own success() skips it: a release skips the end-to-end tests before it.
    expect(docker.if).toBe("!cancelled() && needs.version.outputs.prerelease == 'false' && needs.release.result == 'success'");
    expect(docker.with).toEqual({ version: '${{ needs.version.outputs.tag }}' });
    // At most what its jobs ask for: the attest job's signing, attestations and storage records.
    expect(docker.permissions).toEqual(ATTEST_PERMISSIONS);
  });

  it('passes on the two Docker Hub secrets alone, never all of its own', () => {
    expect(docker.secrets).toEqual({
      DOCKERHUB_USERNAME: '${{ secrets.DOCKERHUB_USERNAME }}',
      DOCKERHUB_TOKEN: '${{ secrets.DOCKERHUB_TOKEN }}',
    });
  });
});

/**
 * Harness Relay's images on Docker Hub (docs/docker.md, "The image on Docker Hub"), two flavors of one
 * repository, for linux/amd64 and linux/arm64, which the Docker Hub workflow
 * (.github/workflows/docker-publish.yml) publishes once a release is out, never for a release candidate:
 *   - `standard`, the Dockerfile's `relay` stage (no agent CLI, Node's own ids): tagged with the
 *     release's version, and `latest` while that release is GitHub's newest;
 *   - `offline`, its `offline` stage (the same, with voice input's engine, models and speaker separation,
 *     and Cua's program): `<version>-offline`, and `offline` while that release is the newest.
 * A version's tag, once published, is never moved: a run again keeps it as it is.
 * Each platform is built on a runner of its own processor, never emulated, started and checked there, then
 * pushed by its digest, with its provenance and SBOM, and what was pushed compared with what was checked,
 * layer for layer; the platforms are then put together as one image under the version's tag, and checked
 * there; last, `latest` and `offline` are pointed at GitHub's newest release's images, whichever release
 * the run published. The Docker workflow (docker.yml) runs the same steps against a
 * registry on its runner, and builds with `build --flavor offline --load` the image the check of a machine
 * without internet builds on (scripts/docker/check.ts --offline).
 *
 * Usage (plain node: Node's own modules and erasable TypeScript):
 *   node scripts/docker/publish.ts plan <version>
 *       the release's commit and each flavor's version tag (`tags`, `offline_tags`), and whether it is the
 *       newest (`latest`), asked of GitHub through gh (GITHUB_REPOSITORY, GH_TOKEN), to $GITHUB_OUTPUT;
 *       refuses a release candidate, a draft, a pre-release, a version GitHub has no release of, and a
 *       release whose commit has no Dockerfile with both stages or no copy of this script
 *   node scripts/docker/publish.ts build [--flavor standard|offline] [--platform linux/<arch>] [--version <v>]
 *                                        [--commit <sha>] (--load <name> | --push --digest-file <file>)
 *       the flavor's stage (`standard` by default), loaded into Docker as <name>, or pushed to
 *       DOCKER_IMAGE by its digest, which is written to <file>
 *   node scripts/docker/publish.ts smoke <image> [--flavor standard|offline]
 *       starts it as it is and checks it: healthy, a sign-in link, Node's own ids, /app read-only, no
 *       agent CLI, no NODE_ENV; for `offline`, signed in, what it comes with as Harness Relay sees it
 *       (check.ts's checkOfflineImage: voice input transcribing with its files, Cua)
 *   node scripts/docker/publish.ts same <image> --platform linux/<arch> <digest file>
 *       whether the image pushed by the digest in the file is <image>, the one loaded and checked, layer
 *       for layer: a build pushed again from the builder's cache, never one built anew
 *   node scripts/docker/publish.ts merge --tags "<ref> <ref>…" [--output <name>] <digest file>…
 *       the digests (each file named for its platform, linux-amd64) put together as one image under the
 *       tags the registry does not have yet, then each tag checked to name it, with every platform and its
 *       attestations; a tag it has already is kept as it is. With --output, to $GITHUB_OUTPUT: <name>, the
 *       digest of the version's image when it is of these digests and nothing else (made now, or by an
 *       earlier attempt of the same run, which Re-run failed jobs gives the same digests), which the
 *       workflow's `attest` job signs GitHub's build provenance for; empty for one an earlier run made
 *   node scripts/docker/publish.ts latest
 *       `latest` and `offline` pointed at GitHub's newest release's images (GITHUB_REPOSITORY, GH_TOKEN),
 *       once they are published; each left where it is until then
 *
 * DOCKER_IMAGE names the repository: agenticsystemlab/harness-relay unless set (the workflow's
 * DOCKERHUB_IMAGE variable; a registry on the runner in docker.yml).
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apiOf, checkOfflineImage, signIn, signInFrom } from './check.ts';
import { actionsData, parseVersion } from '../release.ts';

/** Docker Hub's repository the Release workflow publishes to, unless DOCKER_IMAGE names another. */
export const DOCKER_IMAGE = 'agenticsystemlab/harness-relay';
/** The platforms published, each built on a runner of its own processor. */
export const PLATFORMS = ['linux/amd64', 'linux/arm64'] as const;
/**
 * The images published, in one repository: each one's Dockerfile stage, what its tags add to the version,
 * and the tag that follows the newest release (`latest`, `offline`).
 */
export const FLAVORS = {
  standard: { target: 'relay', suffix: '', newest: 'latest' },
  offline: { target: 'offline', suffix: '-offline', newest: 'offline' },
} as const;
export type Flavor = keyof typeof FLAVORS;

/** A flavor by its name, as `--flavor` gives it (`standard` when not given). */
export function flavorOf(name: string | undefined): Flavor {
  const f = name ?? 'standard';
  if (!Object.hasOwn(FLAVORS, f)) throw new Error(`--flavor ${f}: ${Object.keys(FLAVORS).join(' or ')}`);
  return f as Flavor;
}
const SOURCE = 'https://github.com/Agentic-System-Lab/harness-relay';

const SEGMENT = '[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*';
const IMAGE = new RegExp(`^(?:[a-z0-9]+(?:[.-][a-z0-9]+)*(?::\\d{1,5})?/)?${SEGMENT}(?:/${SEGMENT})*$`);

/** A repository as Docker names one, without a tag or digest: `namespace/name`, or `host[:port]/name`. */
export function validImage(name: string): boolean {
  return name.includes('/') && IMAGE.test(name);
}

/** What GitHub says of a release (its draft and pre-release flags). */
export interface ReleaseFacts {
  draft: boolean;
  prerelease: boolean;
}

export type Plan = { ok: true; version: string; tags: string[]; latest: boolean } | { ok: false; error: string };

/**
 * The tag a release's image of a flavor is published under: its version (with the flavor's suffix,
 * `-offline`); and whether it is GitHub's newest release (`newest`, the latest release's tag), whose images
 * `latest` and `offline` follow (`latestPlan()`, moved by the workflow's last job, never by this plan).
 * Only a release that is out: never a release candidate, a draft or a pre-release.
 */
export function publishPlan(
  image: string,
  version: string,
  release: ReleaseFacts | undefined,
  newest: string | undefined,
  flavor: Flavor = 'standard',
): Plan {
  const fail = (error: string): Plan => ({ ok: false, error });
  if (!validImage(image)) return fail(`"${image}" is not a repository as Docker names one (namespace/name, in lower case).`);
  const parsed = parseVersion(version);
  if (!parsed.ok) return fail(parsed.error);
  const v = parsed.value.version;
  if (parsed.value.rc) return fail(`${v} is a release candidate: Docker Hub gets releases only.`);
  if (!release) return fail(`GitHub has no release ${v}: an image is published only for a release that is out.`);
  if (release.draft) return fail(`The release ${v} is a draft: an image is published only for a release that is out.`);
  if (release.prerelease) return fail(`The release ${v} is a pre-release on GitHub: Docker Hub gets releases only.`);
  return { ok: true, version: v, tags: [`${image}:${v}${FLAVORS[flavor].suffix}`], latest: newest === v };
}

/**
 * What a release's commit lacks to be published on Docker Hub, or undefined when it has it all: its
 * Dockerfile with both images' stages (`relay`, `offline`) and this script, which the workflow runs from
 * that commit. A release from before them can never be published, and is refused before anything is built.
 */
export function missingAt(dockerfile: string | undefined, hasScript: boolean): string | undefined {
  if (dockerfile === undefined) return 'no Dockerfile';
  const stages = ['relay', 'offline'].filter((stage) => !new RegExp(`^FROM\\s+\\S+\\s+AS\\s+${stage}\\s*$`, 'im').test(dockerfile));
  if (stages.length) return `no ${stages.join(' or ')} stage in its Dockerfile`;
  if (!hasScript) return 'no scripts/docker/publish.ts';
  return undefined;
}

/**
 * Where a flavor's moving tag goes (`latest`, `offline`): the image of GitHub's newest release (`newest`, the
 * latest release's tag), whichever release a run published, so that the runs, one at a time, always leave it
 * there, and a run GitHub cancels while it waits for its turn loses nothing. Undefined while there is none,
 * or for a tag that is not a release's version.
 */
export function latestPlan(
  image: string,
  newest: string | undefined,
  flavor: Flavor,
): { version: string; from: string; to: string } | undefined {
  if (!validImage(image) || !newest) return undefined;
  const parsed = parseVersion(newest);
  if (!parsed.ok || parsed.value.rc || parsed.value.version !== newest) return undefined;
  const { suffix, newest: moving } = FLAVORS[flavor];
  return { version: newest, from: `${image}:${newest}${suffix}`, to: `${image}:${moving}` };
}

export interface BuildOptions {
  /** Which image: `standard` (the `relay` stage) unless given. */
  flavor?: Flavor;
  /** `linux/amd64` or `linux/arm64`; the engine's own when not given. */
  platform?: string;
  /** The release's version and commit, for the image's labels. */
  version?: string;
  commit?: string;
  /** Loaded into Docker under this name, without attestations. */
  load?: string;
  /** Or pushed to this repository by its digest, written to the metadata file. */
  push?: { image: string; metadataFile: string };
  /** The build's context: the checkout. */
  context: string;
}

/** `docker buildx build` for the flavor's stage, as `build` runs it. */
export function buildArgs(o: BuildOptions): string[] {
  if (o.platform !== undefined && !(PLATFORMS as readonly string[]).includes(o.platform))
    throw new Error(`--platform ${o.platform}: ${PLATFORMS.join(' or ')}`);
  if (o.version !== undefined) {
    const v = parseVersion(o.version);
    if (!v.ok) throw new Error(`--version: ${v.error}`);
  }
  if (o.commit !== undefined && !/^[0-9a-f]{40}$/.test(o.commit)) throw new Error(`--commit ${o.commit}: a commit's full hash`);
  if (Boolean(o.load) === Boolean(o.push)) throw new Error('Either --load <name> or --push');
  const flavor = o.flavor ?? 'standard';
  const args = ['buildx', 'build', '--target', FLAVORS[flavor].target];
  if (o.platform) args.push('--platform', o.platform);
  const labels: [string, string][] = [
    ['org.opencontainers.image.title', flavor === 'offline' ? 'Harness Relay (offline)' : 'Harness Relay'],
    [
      'org.opencontainers.image.description',
      flavor === 'offline'
        ? 'Coding-agent CLIs working together in one chat, in your browser; with voice input and Cua, for a machine without internet'
        : 'Coding-agent CLIs working together in one chat, in your browser',
    ],
    ['org.opencontainers.image.source', SOURCE],
    ['org.opencontainers.image.documentation', `${SOURCE}/blob/main/docs/docker.md`],
  ];
  if (o.version) labels.push(['org.opencontainers.image.version', o.version.trim()]);
  if (o.commit) labels.push(['org.opencontainers.image.revision', o.commit]);
  for (const [k, v] of labels) args.push('--label', `${k}=${v}`);
  if (o.load) {
    args.push('--provenance=false', '--sbom=false', '--load', '--tag', o.load);
  } else if (o.push) {
    if (!validImage(o.push.image)) throw new Error(`"${o.push.image}" is not a repository as Docker names one`);
    args.push(
      '--provenance=mode=max',
      '--sbom=true',
      '--output',
      `type=image,name=${o.push.image},push-by-digest=true,name-canonical=true,push=true`,
      '--metadata-file',
      o.push.metadataFile,
    );
  }
  args.push(o.context);
  return args;
}

/** The digest a pushed build's metadata file names (`containerimage.digest`). */
export function digestFrom(metadata: string): string {
  const digest = (JSON.parse(metadata) as Record<string, unknown>)['containerimage.digest'];
  if (typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest))
    throw new Error(`No image digest in the build's metadata: ${metadata.slice(0, 300)}`);
  return digest;
}

/** A digest file's platform, from its name (`linux-amd64` → `linux/amd64`). */
export function platformOfFile(file: string): string {
  const platform = basename(file).replace('-', '/');
  if (!(PLATFORMS as readonly string[]).includes(platform))
    throw new Error(`${file}: a digest file is named for its platform (${PLATFORMS.map((p) => p.replace('/', '-')).join(', ')})`);
  return platform;
}

/** `docker buildx imagetools create` putting the platforms' digests together under the tags. */
function checkTags(image: string, tags: readonly string[]): void {
  if (!validImage(image)) throw new Error(`"${image}" is not a repository as Docker names one`);
  if (!tags.length) throw new Error('No tag to publish under');
  for (const t of tags)
    if (!t.startsWith(`${image}:`) || !/^[\w][\w.-]{0,127}$/.test(t.slice(image.length + 1)))
      throw new Error(`${t} is not a tag of ${image}`);
}

export function mergeArgs(image: string, tags: readonly string[], digests: readonly string[], version?: string): string[] {
  checkTags(image, tags);
  if (!digests.length) throw new Error('No digest to publish');
  for (const d of digests) if (!/^sha256:[0-9a-f]{64}$/.test(d)) throw new Error(`${d} is not a digest`);
  const annotations: [string, string][] = [['org.opencontainers.image.source', SOURCE]];
  if (version) annotations.push(['org.opencontainers.image.version', version]);
  return [
    'buildx',
    'imagetools',
    'create',
    ...annotations.flatMap(([k, v]) => ['--annotation', `index:${k}=${v}`]),
    ...tags.flatMap((t) => ['--tag', t]),
    ...digests.map((d) => `${image}@${d}`),
  ];
}

/**
 * `docker buildx imagetools create` for tags that name the image another tag of the version names already:
 * its index as it is (one source and no annotation, which buildx copies byte for byte).
 */
export function copyArgs(image: string, tags: readonly string[], from: string): string[] {
  checkTags(image, tags);
  checkTags(image, [from]);
  return ['buildx', 'imagetools', 'create', ...tags.flatMap((t) => ['--tag', t]), from];
}

/**
 * An image's layers (their diff IDs, sha256 of each layer's contents), from its config as
 * `imagetools inspect --format '{{json .Image}}'` gives it: the config itself for an image of one platform,
 * else the platform's of a map of them.
 */
export function configLayers(json: string, platform: string): string[] {
  const parsed = JSON.parse(json) as { rootfs?: { diff_ids?: unknown } } & Record<string, { rootfs?: { diff_ids?: unknown } }>;
  const config = parsed && typeof parsed === 'object' && 'rootfs' in parsed ? parsed : parsed?.[platform];
  const ids = config?.rootfs?.diff_ids;
  if (!Array.isArray(ids) || !ids.length || !ids.every((d) => typeof d === 'string' && /^sha256:[0-9a-f]{64}$/.test(d)))
    throw new Error(`No layers of ${platform} in the image's config`);
  return ids as string[];
}

/** Whether two images' layers are the same, in the same order: one image, whatever registry or store holds it. */
export function sameLayers(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((d, i) => d === b[i]);
}

/** An image index as a registry gives it (`imagetools inspect --raw`): its platforms and attestations. */
export function indexContents(raw: string): { platforms: string[]; attestations: number } {
  const index = JSON.parse(raw) as {
    manifests?: { platform?: { os?: string; architecture?: string }; annotations?: Record<string, string> }[];
  };
  if (!Array.isArray(index.manifests)) throw new Error('Not an image index');
  const platforms: string[] = [];
  let attestations = 0;
  for (const m of index.manifests) {
    if (m.annotations?.['vnd.docker.reference.type'] === 'attestation-manifest') attestations++;
    else if (m.platform?.os && m.platform.architecture) platforms.push(`${m.platform.os}/${m.platform.architecture}`);
  }
  return { platforms: platforms.sort(), attestations };
}

/**
 * The digests an image index lists (`imagetools inspect --raw`), its platforms' images and their attestations,
 * sorted; for a manifest of one image, which lists none, undefined.
 */
export function listedDigests(raw: string): string[] | undefined {
  const index = JSON.parse(raw) as { manifests?: { digest?: unknown }[] };
  return Array.isArray(index.manifests) ? index.manifests.map((m) => String(m.digest)).sort() : undefined;
}

/** An image's digest from its manifest's bytes as the registry gives them (`imagetools inspect --raw`). */
export const digestOf = (raw: string): string => `sha256:${createHash('sha256').update(raw, 'utf8').digest('hex')}`;

// --- The command line ------------------------------------------------------------------------------

type Run = (args: string[], options?: { timeoutMs?: number; quiet?: boolean }) => SpawnSyncReturns<string>;

const root = fileURLToPath(new URL('../..', import.meta.url));

const docker: Run = (args, { timeoutMs = 120_000, quiet = true } = {}) =>
  spawnSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    stdio: quiet ? 'pipe' : 'inherit',
  });

function say(error: string): void {
  console.error(process.env.GITHUB_ACTIONS === 'true' ? `::error::${actionsData(error)}` : error);
}

function output(values: Record<string, string>): void {
  for (const [k, v] of Object.entries(values)) console.log(`${k}=${v}`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      Object.entries(values)
        .map(([k, v]) => `${k}=${v}\n`)
        .join(''),
    );
}

function image(): string {
  return process.env.DOCKER_IMAGE?.trim() || DOCKER_IMAGE;
}

/** gh's answer to a GET of GitHub's API, or undefined when GitHub has no such thing (404). */
function gh(path: string): unknown {
  const r = spawnSync('gh', ['api', path], { encoding: 'utf8', timeout: 60_000 });
  if (r.status === 0) return JSON.parse(r.stdout);
  if (/\(HTTP 404\)/.test(r.stderr ?? '')) return undefined;
  throw new Error(`gh api ${path}: ${(r.stderr || String(r.error ?? '')).trim().split('\n').at(-1)}`);
}

async function plan(version: string | undefined): Promise<number> {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!version || !repo) {
    say('Usage: node scripts/docker/publish.ts plan <version>, with GITHUB_REPOSITORY (and GH_TOKEN) set');
    return 2;
  }
  const parsed = parseVersion(version);
  if (!parsed.ok) {
    say(parsed.error);
    return 1;
  }
  const v = parsed.value.version;
  const release = gh(`repos/${repo}/releases/tags/${encodeURIComponent(v)}`) as ReleaseFacts | undefined;
  const newest = (gh(`repos/${repo}/releases/latest`) as { tag_name?: string } | undefined)?.tag_name;
  const facts = release && { draft: Boolean(release.draft), prerelease: Boolean(release.prerelease) };
  const p = publishPlan(image(), v, facts, newest);
  const offline = publishPlan(image(), v, facts, newest, 'offline');
  if (!p.ok || !offline.ok) {
    say(p.ok ? (offline as { error: string }).error : p.error);
    return 1;
  }
  // The commit the release's tag names (the Release workflow makes it on a commit, not as a tag object).
  let ref = gh(`repos/${repo}/git/ref/tags/${encodeURIComponent(v)}`) as { object?: { type?: string; sha?: string } } | undefined;
  for (let hops = 0; ref?.object?.type === 'tag' && hops < 5; hops++) ref = gh(`repos/${repo}/git/tags/${ref.object.sha}`) as typeof ref;
  const commit = ref?.object?.type === 'commit' ? ref.object.sha : undefined;
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) {
    say(`GitHub has no tag ${v} on a commit.`);
    return 1;
  }
  // What the release's commit has: the workflow builds it, and runs this script from it.
  const file = gh(`repos/${repo}/contents/Dockerfile?ref=${commit}`) as { content?: string; encoding?: string } | undefined;
  const dockerfile =
    file?.encoding === 'base64' && file.content !== undefined ? Buffer.from(file.content, 'base64').toString('utf8') : undefined;
  const missing = missingAt(dockerfile, gh(`repos/${repo}/contents/scripts/docker/publish.ts?ref=${commit}`) !== undefined);
  if (missing) {
    say(`${v} (${commit}) came before Harness Relay's Docker images, with ${missing}: it cannot be published on Docker Hub.`);
    return 1;
  }
  console.log(
    `${v} (${commit}): ${[...p.tags, ...offline.tags].join(', ')}${p.latest ? ', the newest' : `; not the newest, which is ${newest ?? 'no release'}`}`,
  );
  output({ commit, tags: p.tags.join(' '), offline_tags: offline.tags.join(' '), latest: String(p.latest) });
  return 0;
}

function option(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const value = args[i + 1];
  if (value === undefined || value.startsWith('--')) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return value;
}

function build(args: string[]): number {
  const rest = [...args];
  const push = rest.includes('--push');
  if (push) rest.splice(rest.indexOf('--push'), 1);
  const flavor = flavorOf(option(rest, '--flavor'));
  const platform = option(rest, '--platform');
  const version = option(rest, '--version');
  const commit = option(rest, '--commit');
  const load = option(rest, '--load');
  const digestFile = option(rest, '--digest-file');
  if (rest.length) throw new Error(`Unknown ${rest.join(' ')}`);
  if (push && !digestFile) throw new Error('--push needs --digest-file <file>');
  const scratch = mkdtempSync(join(tmpdir(), 'relay-docker-publish-'));
  const metadataFile = join(scratch, 'metadata.json');
  const argv = buildArgs({
    flavor,
    platform,
    version,
    commit,
    load,
    push: push ? { image: image(), metadataFile } : undefined,
    context: root,
  });
  console.log(`docker ${argv.join(' ')}`);
  try {
    const r = docker(argv, { timeoutMs: 60 * 60_000, quiet: false });
    if (r.status !== 0) {
      say(`The image did not build${r.error ? `: ${r.error.message}` : ''}`);
      return 1;
    }
    if (push && digestFile) {
      const digest = digestFrom(readFileSync(metadataFile, 'utf8'));
      writeFileSync(digestFile, `${digest}\n`);
      console.log(`Pushed ${image()}@${digest} (${flavor}${platform ? `, ${platform}` : ''})`);
    }
    return 0;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

async function smoke(args: string[]): Promise<number> {
  const rest = [...args];
  const flavor = flavorOf(option(rest, '--flavor'));
  const [name, ...extra] = rest;
  if (!name || extra.length) {
    say('Usage: node scripts/docker/publish.ts smoke <image> [--flavor standard|offline]');
    return 2;
  }
  const container = `relay-publish-check-${randomBytes(4).toString('hex')}`;
  const failed: string[] = [];
  const check = (what: string, ok: boolean, note = '') => {
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}${note ? `  — ${note}` : ''}`);
    if (!ok) failed.push(what);
    return ok;
  };
  // Its port on a free one of 127.0.0.1, for the offline image's checks through Harness Relay's API (addressed
  // as the container's own 127.0.0.1:8787, which the server takes).
  const run = docker(['run', '-d', '--name', container, '-p', '127.0.0.1::8787', name], { timeoutMs: 10 * 60_000 });
  if (run.status !== 0) {
    say(`${name} did not start: ${(run.stderr || run.stdout).trim().slice(-400)}`);
    return 1;
  }
  try {
    const until = Date.now() + 150_000;
    let status = '';
    while (Date.now() < until) {
      status = docker(['inspect', '--format', '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}', container]).stdout.trim();
      if (status === 'healthy' || status === 'unhealthy' || !status) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    check('healthy (its HEALTHCHECK)', status === 'healthy', status);
    const logs = docker(['logs', container]);
    const link = signInFrom(`${logs.stdout}${logs.stderr}`);
    check('prints a sign-in link', link?.port === 8787, link?.url ?? `${logs.stdout}${logs.stderr}`.slice(-400));
    const exec = (command: string[]) => docker(['exec', container, ...command]);
    const ids = exec(['sh', '-c', 'echo "$(id -u):$(id -g)"']).stdout.trim();
    check("runs as Node's own user (1000:1000), not root", ids === '1000:1000', ids);
    check('cannot change /app', exec(['sh', '-c', 'test ! -w /app && ! touch /app/x 2>/dev/null']).status === 0);
    const clis = exec(['sh', '-c', 'ls -A /opt/relay-clis/bin']);
    check('comes with no agent CLI', clis.status === 0 && clis.stdout.trim() === '', clis.stdout.trim() || clis.stderr.trim());
    check('no NODE_ENV', exec(['printenv', 'NODE_ENV']).status === 1);
    if (flavor === 'offline') {
      const published = Number(/:(\d+)\s*$/.exec(docker(['port', container, '8787/tcp']).stdout.trim().split('\n')[0] ?? '')?.[1]);
      const login = link && published ? await signIn(published, link.code, '127.0.0.1:8787') : new Error('no sign-in link or port');
      if (check('signs a browser in with the printed code', !(login instanceof Error), login instanceof Error ? login.message : ''))
        await checkOfflineImage(
          apiOf(published, (login as { cookie: string }).cookie, (login as { key: string }).key, '127.0.0.1:8787'),
          check,
          exec,
        );
    }
  } finally {
    if (failed.length) console.log(docker(['logs', '--tail', '40', container]).stdout);
    docker(['rm', '-f', '-v', container]);
  }
  if (failed.length) say(`${name}: ${failed.join('; ')}`);
  return failed.length ? 1 : 0;
}

function merge(args: string[]): number {
  const rest = [...args];
  const tags = (option(rest, '--tags') ?? '').split(/\s+/).filter(Boolean);
  const version = option(rest, '--version');
  const name = option(rest, '--output');
  if (name !== undefined && !/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`--output ${name}: a name of lowercase letters, digits and _`);
  if (!tags.length) throw new Error('No tag to publish under');
  if (!rest.length) throw new Error('No digest file');
  const platforms = rest.map(platformOfFile);
  if (new Set(platforms).size !== platforms.length) throw new Error(`One digest file for each platform: ${platforms.join(', ')}`);
  const digests = rest.map((f) => readFileSync(f, 'utf8').trim());
  const expected = [...platforms].sort();
  // A version's image never changes: a tag published already is kept as it is (a run again by hand, for the
  // flavor its last run did not publish, leaves the other one alone), and one the registry cannot say
  // stops the run.
  const fresh: string[] = [];
  let published: { tag: string; raw: string } | undefined;
  for (const tag of tags) {
    const known = docker(['buildx', 'imagetools', 'inspect', '--raw', tag]);
    if (known.status !== 0) {
      if (!/not found|manifest unknown/i.test(known.stderr)) {
        say(`${tag} cannot be read: ${known.stderr.trim().slice(-300)}`);
        return 1;
      }
      fresh.push(tag);
      continue;
    }
    const { platforms: has, attestations } = indexContents(known.stdout);
    if (has.join() !== expected.join() || attestations < expected.length) {
      say(
        `${tag} is published already, with ${has.join(', ') || 'no platform'} and ${attestations} attestations: delete it on the registry to publish it again`,
      );
      return 1;
    }
    console.log(`${tag} is published already: kept as it is, as a version's image never changes`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`${tag}\` was published already: kept as it is.\n`);
    published ??= { tag, raw: known.stdout };
  }
  // What this run pushed, read before anything is published, so that a registry that cannot say stops the run
  // with nothing published: each platform an index of its image and the image's attestation, which
  // `imagetools create` lists in the index it makes, in their stead. Its provenance makes it this run's own.
  const pushed: string[] = [];
  for (const d of digests) {
    if (!/^sha256:[0-9a-f]{64}$/.test(d)) throw new Error(`${d} is not a digest`);
    const raw = docker(['buildx', 'imagetools', 'inspect', '--raw', `${image()}@${d}`]);
    if (raw.status !== 0) {
      say(`${d} cannot be read: ${raw.stderr.trim().slice(-300)}`);
      return 1;
    }
    pushed.push(...(listedDigests(raw.stdout) ?? [d]));
  }
  pushed.sort();
  // What the attestation is of: the version's image when it is of what this run pushed and nothing else,
  // whichever attempt of the run published it (Re-run failed jobs, after one that failed once it was
  // published); else nothing, an earlier run having made it.
  const made = (raw: string) => {
    const digest = listedDigests(raw)?.join() === pushed.join() ? digestOf(raw) : '';
    if (digest) console.log(`${tags.join(', ')}: ${digest}, of what this run pushed`);
    if (name !== undefined) output({ [name]: digest });
  };
  if (!fresh.length) {
    made(published!.raw);
    return 0;
  }
  // Every tag of a version names one image: those missing are made from one published already, if any,
  // else from this run's digests.
  const argv = published ? copyArgs(image(), fresh, published.tag) : mergeArgs(image(), fresh, digests, version);
  console.log(`docker ${argv.join(' ')}`);
  const r = docker(argv, { timeoutMs: 10 * 60_000, quiet: false });
  if (r.status !== 0) {
    say(`The image was not published under ${fresh.join(', ')}`);
    return 1;
  }
  // Each tag, as the registry now has it: the same index (the one published already, if any), with every
  // platform and an attestation each.
  let first = published?.raw;
  const reference = published?.tag ?? fresh[0];
  for (const tag of fresh) {
    const raw = docker(['buildx', 'imagetools', 'inspect', '--raw', tag]);
    if (raw.status !== 0) {
      say(`${tag} cannot be read back: ${raw.stderr.trim().slice(-300)}`);
      return 1;
    }
    const { platforms: has, attestations } = indexContents(raw.stdout);
    if (has.join() !== expected.join() || attestations < expected.length) {
      say(`${tag} has ${has.join(', ') || 'no platform'} and ${attestations} attestations, not ${expected.join(', ')} with one each`);
      return 1;
    }
    if (first !== undefined && raw.stdout !== first) {
      say(`${tag} names another image than ${reference}`);
      return 1;
    }
    first = raw.stdout;
    console.log(`${tag}: ${has.join(', ')}, ${attestations} attestations`);
  }
  // Made now from this run's digests: of what it pushed and nothing else, as its attestation will say.
  const listed = listedDigests(first!) ?? [];
  if (!published && listed.join() !== pushed.join()) {
    say(`${fresh[0]} lists ${listed.join(', ')}, not what this run pushed: ${pushed.join(', ')}`);
    return 1;
  }
  made(first!);
  return 0;
}

function same(args: string[]): number {
  const rest = [...args];
  const platform = option(rest, '--platform');
  const [local, file, ...more] = rest;
  if (!local || !file || more.length || !platform)
    throw new Error('Usage: node scripts/docker/publish.ts same <image> --platform linux/<arch> <digest file>');
  const digest = readFileSync(file, 'utf8').trim();
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new Error(`${file} holds no digest`);
  const pushed = `${image()}@${digest}`;
  const loaded = docker(['image', 'inspect', '--format', '{{json .RootFS.Layers}}', local]);
  if (loaded.status !== 0) throw new Error(`${local} cannot be read: ${loaded.stderr.trim().slice(-300)}`);
  const config = docker(['buildx', 'imagetools', 'inspect', '--format', '{{json .Image}}', pushed]);
  if (config.status !== 0) throw new Error(`${pushed} cannot be read back: ${config.stderr.trim().slice(-300)}`);
  const checked = JSON.parse(loaded.stdout) as string[];
  const published = configLayers(config.stdout, platform);
  if (!sameLayers(checked, published)) {
    say(
      `${pushed} is not the image checked (${local}): its layers differ, so it was built again rather than pushed from the build checked`,
    );
    return 1;
  }
  console.log(`${pushed} is ${local}, the image checked: ${published.length} layers, the same`);
  return 0;
}

async function latest(): Promise<number> {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) {
    say('Usage: node scripts/docker/publish.ts latest, with GITHUB_REPOSITORY (and GH_TOKEN) set');
    return 2;
  }
  const newest = (gh(`repos/${repo}/releases/latest`) as { tag_name?: string } | undefined)?.tag_name;
  let failed = 0;
  for (const flavor of Object.keys(FLAVORS) as Flavor[]) {
    const p = latestPlan(image(), newest, flavor);
    const moving = `${image()}:${FLAVORS[flavor].newest}`;
    if (!p) {
      console.log(`GitHub's newest release is ${newest || 'none'}: ${moving} stays where it is.`);
      continue;
    }
    const found = docker(['buildx', 'imagetools', 'inspect', '--raw', p.from]);
    if (found.status !== 0) {
      // Not published yet (its run is still going, and moves it once it is), or not readable now.
      if (/not found|manifest unknown/i.test(found.stderr)) {
        console.log(`${p.from} is not published yet: ${p.to} stays where it is, and that release's own run moves it.`);
        continue;
      }
      say(`${p.from} cannot be read: ${found.stderr.trim().slice(-300)}`);
      failed++;
      continue;
    }
    const digest = `sha256:${createHash('sha256').update(found.stdout).digest('hex')}`;
    const argv = mergeArgs(image(), [p.to], [digest], p.version);
    console.log(`docker ${argv.join(' ')}`);
    const r = docker(argv, { timeoutMs: 10 * 60_000, quiet: false });
    const back = r.status === 0 ? docker(['buildx', 'imagetools', 'inspect', '--raw', p.to]) : undefined;
    if (!back || back.status !== 0) {
      say(`${p.to} was not pointed at ${p.from}`);
      failed++;
      continue;
    }
    const want = indexContents(found.stdout);
    const has = indexContents(back.stdout);
    if (has.platforms.join() !== want.platforms.join() || has.attestations !== want.attestations) {
      say(`${p.to} has ${has.platforms.join(', ')}, not ${p.from}'s ${want.platforms.join(', ')}`);
      failed++;
      continue;
    }
    console.log(`${p.to} is ${p.from}: ${has.platforms.join(', ')}, ${has.attestations} attestations`);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`${p.to}\` is \`${p.from}\`, GitHub's newest release.\n`);
  }
  return failed ? 1 : 0;
}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  try {
    if (command === 'plan') return await plan(args[0]);
    if (command === 'build') return build(args);
    if (command === 'smoke') return await smoke(args);
    if (command === 'same') return same(args);
    if (command === 'merge') return merge(args);
    if (command === 'latest') return await latest();
  } catch (err) {
    say(err instanceof Error ? err.message : String(err));
    return 1;
  }
  say('Usage: node scripts/docker/publish.ts plan|build|smoke|same|merge|latest … (see the comment at its top)');
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

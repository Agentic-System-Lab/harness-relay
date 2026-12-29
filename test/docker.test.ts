import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { stuck } from './timeouts';
import { parse } from 'yaml';
import { MODEL } from '../scripts/cli-check/model';
import { clineAgent } from '../src/server/agents/cline';
import { gooseAgent } from '../src/server/agents/goose';
import { opencodeAgent } from '../src/server/agents/opencode';
import { openhandsAgent } from '../src/server/agents/openhands';
import { piAgent } from '../src/server/agents/pi';
import {
  ENDPOINT_ID,
  MODEL_ID,
  MODEL_PORT,
  OFFLINE_CLIS,
  OFFLINE_CUA,
  OFFLINE_OPEN_CLIS,
  OFFLINE_VOICE_DIR,
  OFFLINE_VOICE_MODELS,
  containerIds,
  cookieOf,
  expectedClis,
  lastReply,
  offlineCompose,
  offlinePermission,
  sandboxSummary,
  signInFrom,
  silentWav,
} from '../scripts/docker/check';
import { IMAGE_VOICE_MODELS, buildSettings } from '../scripts/docker/offline';
import { FLAVORS } from '../scripts/docker/publish';
import { parseDirectComputer } from '../src/server/computer/direct';
import { readConfig } from '../src/server/config';
import { wavSeconds } from '../src/server/voice';
import { IMAGE_CLIS, installClis, parseClis, refusal, type ImageInstaller } from '../scripts/docker/clis';
import { BROWSER, BROWSER_PACKAGES, browserArch, browserUrls, installBrowser } from '../scripts/docker/browser';
import { BROWSER_CHECK, browserCheckResult, namesChromium, pinnedBrowserVersion } from '../scripts/docker/check';
import { CLI_RECIPES, installedProgram } from '../src/server/cliInstall';
import { CHECKED_VERSIONS } from '../src/shared/cliVersions';
import {
  ENDPOINT_ID_RE,
  OPEN_PROVIDERS,
  PROVIDERS,
  VOICE_MODELS,
  isEndpointCli,
  type BuiltinProvider as Provider,
} from '../src/shared/types';
import { DEFAULT_PORT } from '../src/server/ports';
import { hostTmpRefusal } from '../src/server/relaySandbox';
import { LINUX_NEEDS } from '../src/server/sandboxSetup';
import { loginLines, signInLink } from '../src/server/signin';

// The Docker image (Dockerfile, compose.yaml, .dockerignore, docker/entrypoint.sh; docs/docker.md),
// as written: what the Docker workflow (.github/workflows/docker.yml) builds and runs for real with
// scripts/docker/check.ts, here checked offline against the server it packs.

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  scripts: Record<string, string>;
  engines: { node: string };
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  optionalDependencies?: Record<string, string>;
};

// --- compose.yaml ------------------------------------------------------------------------------------

interface Service {
  build: { context: string; args: Record<string, string> };
  image: string;
  restart: string;
  ports: string[];
  environment: Record<string, string>;
  volumes: string[];
  security_opt: string[];
  devices: string[];
  shm_size: string;
  stop_grace_period: string;
  [key: string]: unknown;
}
const compose = parse(read('compose.yaml')) as { name: string; services: Record<string, Service>; volumes: Record<string, unknown> };
const relay = compose.services.relay!;

/** What Compose makes of `${NAME:-default}` with these variables (unset or empty: the default). */
const interpolate = (text: string, env: Record<string, string> = {}) =>
  text.replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_, name: string, fallback = '') => env[name] || fallback);

// --- Dockerfile --------------------------------------------------------------------------------------

/** The Dockerfile's instructions, in order: continued lines joined, comments left out. */
function instructions(text: string): { op: string; args: string }[] {
  const lines = text.split('\n').filter((l) => !/^\s*#/.test(l));
  return lines
    .join('\n')
    .replace(/\\\n/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [, op, args] = /^(\w+)\s+([\s\S]*)$/.exec(l)!;
      return { op: op!.toUpperCase(), args: args!.trim() };
    });
}
const dockerfile = instructions(read('Dockerfile'));
/** A stage's instructions, from its FROM to the next one. */
function stageAt(at: number): { op: string; args: string }[] {
  const next = dockerfile.findIndex((i, n) => n > at && i.op === 'FROM');
  return dockerfile.slice(at, next < 0 ? undefined : next);
}
const stage = (name: string) => {
  const at = dockerfile.findIndex((i) => i.op === 'FROM' && new RegExp(`\\bAS ${name}$`).test(i.args));
  expect(at, name).toBeGreaterThan(-1);
  return stageAt(at);
};
/** The image Docker Hub has (docker-publish.yml builds --target relay), which the last stage is built on. */
const published = stage('relay');
/** The last stage: RELAY_BASE (`relay`, or that image from a registry) with your ids, packages and CLIs. */
const final = stageAt(dockerfile.findLastIndex((i) => i.op === 'FROM'));
/** `ENV a=b c=d` as an object (values without spaces, as ours are). */
const envOf = (stage: { op: string; args: string }[]) =>
  Object.fromEntries(
    stage
      .filter((i) => i.op === 'ENV')
      .flatMap((i) => i.args.split(/\s+/))
      .map((pair) => pair.split('=') as [string, string]),
  );
const imageEnv = envOf(published);

// --- .dockerignore -----------------------------------------------------------------------------------

/** A .dockerignore pattern as Docker reads it: from the context's root, `*` within a folder, `**` across. */
function patternRegExp(pattern: string): RegExp {
  const clean = pattern.replace(/^\/+/, '').replace(/\/+$/, '');
  let re = '';
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]!;
    if (c === '*' && clean[i + 1] === '*') {
      re += clean[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += clean[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const ignorePatterns = read('.dockerignore')
  .split('\n')
  .map((l) => l.trim())
  .filter((l) => l && !l.startsWith('#'))
  .map((l) => ({ keep: l.startsWith('!'), re: patternRegExp(l.replace(/^!/, '')) }));

/** Whether `docker build` gets this file (a path from the repository's root): the last pattern it, or a folder above it, matches decides. */
function inContext(path: string): boolean {
  const parts = path.split('/');
  const candidates = parts.map((_, i) => parts.slice(0, i + 1).join('/'));
  let excluded = false;
  for (const p of ignorePatterns) if (candidates.some((c) => p.re.test(c))) excluded = !p.keep;
  return !excluded;
}

/** Every file under a folder of the repository, as paths from its root. */
function filesUnder(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.isDirectory()) walk(path);
      else out.push(relative(ROOT, path).split(sep).join('/'));
    }
  };
  walk(join(ROOT, dir));
  return out;
}

describe('compose.yaml', () => {
  it('publishes the port on 127.0.0.1 only, whatever it is set to, and the server listens on the same one', () => {
    expect(relay.ports.length).toBeGreaterThan(0);
    for (const port of relay.ports) expect(port.startsWith('127.0.0.1:'), port).toBe(true);
    expect(relay.ports.map((p) => interpolate(p))).toEqual([`127.0.0.1:${DEFAULT_PORT}:${DEFAULT_PORT}`]);
    expect(interpolate(relay.environment.PORT!)).toBe(String(DEFAULT_PORT));
    const port = { RELAY_PORT: '9123' };
    expect(relay.ports.map((p) => interpolate(p, port))).toEqual(['127.0.0.1:9123:9123']);
    expect(interpolate(relay.environment.PORT!, port)).toBe('9123');
    // Names the server answers to besides localhost: none unless set (the server reads an empty list).
    expect(interpolate(relay.environment.RELAY_ALLOWED_HOSTS!)).toBe('');
    expect(interpolate(relay.environment.RELAY_ALLOWED_HOSTS!, { RELAY_ALLOWED_HOSTS: 'box.tail1.ts.net' })).toBe('box.tail1.ts.net');
  });

  it('keeps the data folder and the home folder in volumes, and mounts the workspace where the image expects it', () => {
    const mounts = relay.volumes.map((v) => interpolate(v));
    expect(mounts).toContain(`data:${imageEnv.RELAY_DATA_DIR}`);
    expect(mounts).toContain('home:/home/node');
    expect(mounts).toContain(`./workspace:${imageEnv.RELAY_DEFAULT_CWD}`);
    expect(relay.volumes.map((v) => interpolate(v, { RELAY_WORKSPACE: '/srv/projects' }))).toContain('/srv/projects:/workspace');
    expect(Object.keys(compose.volumes).sort()).toEqual(['data', 'home']);
    // Never the Docker engine itself: an agent with it would have the machine.
    for (const v of relay.volumes) expect(v).not.toMatch(/docker\.sock/);
  });

  it('gives bubblewrap what it needs for the sandboxes, and nothing more than that', () => {
    expect(relay.security_opt.map((o) => interpolate(o))).toEqual([
      'seccomp=unconfined',
      'apparmor=unconfined',
      'systempaths=unconfined',
      'no-new-privileges=true',
    ]);
    // On Ubuntu 23.10 and later, the container's own AppArmor profile, which may make user namespaces.
    expect(relay.security_opt.map((o) => interpolate(o, { RELAY_APPARMOR: 'harness-relay' }))).toContain('apparmor=harness-relay');
    expect(relay.devices).toEqual(['/dev/net/tun']);
    // And /dev/shm for Chromium, beyond Docker's 64 MB.
    expect(relay.shm_size).toBe('1gb');
    for (const key of ['privileged', 'cap_add', 'network_mode', 'pid', 'ipc', 'userns_mode', 'user'])
      expect(relay[key], key).toBeUndefined();
  });

  it("builds from this checkout unless RELAY_BASE names Harness Relay's image from a registry", () => {
    // The Dockerfile's own default, a stage of its own, before the stages that start from it.
    const global = dockerfile.slice(
      0,
      dockerfile.findIndex((i) => i.op === 'FROM'),
    );
    expect(global.map((i) => i.args)).toContain('RELAY_BASE=relay');
    expect(interpolate(relay.build.args.RELAY_BASE!)).toBe('relay');
    expect(interpolate(relay.build.args.RELAY_BASE!, { RELAY_BASE: 'agenticsystemlab/harness-relay:2026-12-11' })).toBe(
      'agenticsystemlab/harness-relay:2026-12-11',
    );
  });

  it("builds with the user's ids, never root's, as the Dockerfile's defaults", () => {
    expect(relay.build.context).toBe('.');
    expect(interpolate(relay.build.args.RELAY_UID!)).toBe('1000');
    expect(interpolate(relay.build.args.RELAY_GID!)).toBe('1000');
    expect(interpolate(relay.build.args.RELAY_UID!, { RELAY_UID: '501' })).toBe('501');
    // Packages of the user's choice (chromium for the browser tools), none by default; under its name
    // before too, which a `.env` may still have.
    for (const name of ['RELAY_PACKAGES', 'RELAY_APT_PACKAGES']) {
      expect(interpolate(relay.build.args[name]!), name).toBe('');
      expect(interpolate(relay.build.args[name]!, { [name]: 'chromium' }), name).toBe('chromium');
    }
    const args = Object.fromEntries(dockerfile.filter((i) => i.op === 'ARG').map((i) => i.args.split('=') as [string, string]));
    expect(args.RELAY_UID).toBe('1000');
    expect(args.RELAY_GID).toBe('1000');
    expect(args.RELAY_PACKAGES).toBe('""');
    expect(args.RELAY_APT_PACKAGES).toBe('""');
    // The CLIs the image comes with, for a machine without internet: none by default.
    expect(interpolate(relay.build.args.RELAY_CLIS!)).toBe('');
    expect(interpolate(relay.build.args.RELAY_CLIS!, { RELAY_CLIS: 'all' })).toBe('all');
    expect(args.RELAY_CLIS).toBe('""');
    expect(interpolate(relay.image)).toBe('harness-relay:local');
    expect(interpolate(relay.image, { RELAY_IMAGE: 'registry.example.internal/harness-relay:offline' })).toBe(
      'registry.example.internal/harness-relay:offline',
    );
    expect(relay.restart).toBe('unless-stopped');
  });

  it('waits longer than the server takes to stop its agents and close its database', () => {
    // The server's shutdown exits by itself after 10 seconds (src/server/index.ts).
    expect(read('src/server/index.ts')).toMatch(/\}, 10_000\)\.unref\(\);/);
    expect(Number(/^(\d+)s$/.exec(relay.stop_grace_period)?.[1])).toBeGreaterThan(10);
  });
});

describe('Dockerfile', () => {
  it('builds on the Node.js major package.json supports; the CLIs and the last stage on RELAY_BASE', () => {
    const major = /(\d+)/.exec(pkg.engines.node)![1];
    expect(dockerfile.find((i) => i.op === 'ARG' && i.args.startsWith('NODE_VERSION='))?.args).toBe(`NODE_VERSION=${major}`);
    const froms = dockerfile.filter((i) => i.op === 'FROM').map((i) => i.args);
    expect(froms).toEqual([
      'node:${NODE_VERSION}-trixie AS build',
      'node:${NODE_VERSION}-trixie AS packages',
      'node:${NODE_VERSION}-trixie-slim AS node',
      'cgr.dev/chainguard/wolfi-base:latest AS relay',
      'relay AS offline',
      '${RELAY_BASE} AS clis',
      '${RELAY_BASE}',
    ]);
  });

  it('runs as its own user, never root, with the server on every address of the container and its data in /data', () => {
    expect(published.filter((i) => i.op === 'USER').map((i) => i.args)).toEqual(['node']);
    // The last stage changes things as root, then gives the image back to node.
    expect(final.filter((i) => i.op === 'USER').map((i) => i.args)).toEqual(['root', 'node']);
    expect(final.at(-1)).toEqual({ op: 'USER', args: 'node' });
    expect(imageEnv).toMatchObject({
      HOST: '0.0.0.0',
      PORT: String(DEFAULT_PORT),
      RELAY_DATA_DIR: '/data',
      RELAY_DEFAULT_CWD: '/workspace',
      // No system keyring in a container: secrets encrypted in the database (src/server/secrets.ts).
      RELAY_KEYRING: 'off',
    });
    expect(read('src/server/secrets.ts')).toContain("process.env.RELAY_KEYRING === 'off'");
    // Short enough for the relay sandbox's sockets.
    expect(hostTmpRefusal(imageEnv.RELAY_DATA_DIR!, 'linux')).toBeUndefined();
    // Agents' commands inherit it: their projects' npm install would leave out development tools.
    expect(Object.keys(envOf(dockerfile))).not.toContain('NODE_ENV');
    expect(published.find((i) => i.op === 'EXPOSE')?.args).toBe(String(DEFAULT_PORT));
  });

  it('runs the image Docker Hub has as it is: the last stage changes no setting of it', () => {
    // Its environment, command, health check and port are the published image's, whatever RELAY_BASE is.
    expect(final.map((i) => i.op).filter((op) => !['FROM', 'USER', 'ARG', 'RUN', 'COPY'].includes(op))).toEqual([]);
    // Nothing from the build context: building on an image from a registry needs only this Dockerfile.
    expect(final.filter((i) => i.op === 'COPY').map((i) => i.args)).toEqual(['--from=clis /opt/relay-clis /opt/relay-clis']);
  });

  // The published stage's packages, as Wolfi names them, and the names the sandboxes' setup gives
  // Debian's where Wolfi's differ.
  const wolfiInstall = () => published.find((i) => i.op === 'RUN' && i.args.includes('apk add'))!.args;
  const WOLFI_NAMES: Record<string, string> = { 'util-linux': 'util-linux-misc' };

  it('installs what the sandboxes need on Linux, as the dev container does, and tini; your packages in the last stage', () => {
    const packages = wolfiInstall().split(/\s+/);
    const devcontainer = /apt-get install -y --no-install-recommends ([^\n]+)/
      .exec(read('.devcontainer/setup.sh'))![1]!
      .trim()
      .split(/\s+/);
    expect(devcontainer).toEqual(expect.arrayContaining(['bubblewrap', 'socat', 'ripgrep', 'slirp4netns']));
    // Every package Settings' sandbox setup looks for on Linux (Copilot's unshare and nsenter among them).
    const needs = LINUX_NEEDS.map((n) => (typeof n.pkg === 'string' ? n.pkg : n.pkg.apt));
    expect(needs).toContain('util-linux');
    for (const p of [...devcontainer, ...needs, 'tini']) expect(packages, p).toContain(WOLFI_NAMES[p] ?? p);
    // The image Docker Hub has takes none of yours: the last stage adds them, on either base.
    expect(wolfiInstall()).not.toMatch(/RELAY_(APT_)?PACKAGES/);
    expect(published.some((i) => i.op === 'ARG' && /^RELAY_(APT_)?PACKAGES/.test(i.args))).toBe(false);
    const own = final.find((i) => i.op === 'RUN')!.args.replace(/\s+/g, ' ');
    expect(final).toContainEqual({ op: 'ARG', args: 'RELAY_PACKAGES=""' });
    expect(final).toContainEqual({ op: 'ARG', args: 'RELAY_APT_PACKAGES=""' });
    expect(own).toContain('for name in $RELAY_PACKAGES $RELAY_APT_PACKAGES; do');
    // With apk on Wolfi; with apt on a Debian base (Docker Hub's images before Wolfi, as RELAY_BASE).
    expect(own).toContain('if command -v apk >/dev/null 2>&1; then apk add --no-cache $packages;');
    expect(own).toContain('apt-get install -y --no-install-recommends $packages;');
    expect(own).toContain('rm -rf /var/lib/apt/lists/*;');
  });

  it('publishes an image on Wolfi with every update it has, and nothing it does not run', () => {
    const install = wolfiInstall();
    // The updates Wolfi has when it is built, before the packages: a scan finds none it could fix.
    expect(install.indexOf('apk upgrade --no-cache')).toBeGreaterThanOrEqual(0);
    expect(install.indexOf('apk upgrade --no-cache')).toBeLessThan(install.indexOf('apk add --no-cache'));
    const packages = install.split(/\s+/);
    // What the server, the CLIs' installers (Goose's bzip2, unzip, xz; Antigravity's and Muse Code's
    // shasum, perl-utils), voice input's engine (ggml's OpenMP, libgomp; libstdc++) and agents' usual
    // commands run (bash and the GNU tools in place of BusyBox's; getent, posix-libc-utils), and what
    // makes `node` and gives it your ids (shadow).
    for (const p of [
      'bash',
      'coreutils',
      'findutils',
      'grep',
      'sed',
      'gawk',
      'diffutils',
      'gnutar',
      'gzip',
      'ca-certificates-bundle',
      'curl',
      'git',
      'openssl',
      'perl',
      'perl-utils',
      'python-3.13',
      'procps',
      'posix-libc-utils',
      'tzdata',
      'unzip',
      'bzip2',
      'xz',
      'libstdc++',
      'libgomp',
      'shadow',
    ])
      expect(packages, p).toContain(p);
    // A compiler brings the kernel's headers (thousands of CVEs a scan counts on Debian), ssh its own:
    // RELAY_PACKAGES adds them, as docs/docker.md says.
    for (const p of ['build-base', 'gcc', 'make', 'linux-headers', 'openssh-client', 'openssh-server'])
      expect(packages, p).not.toContain(p);
    expect(read('docs/docker.md')).toContain('RELAY_PACKAGES="build-base openssh-client"');
    expect(read('docs/docker.zh-TW.md')).toContain('RELAY_PACKAGES="build-base openssh-client"');
    // Node.js, npm, corepack and Yarn are those of Node's own image of the release line package.json
    // supports (Wolfi's Node.js 24 lags its security releases, and its npm is another major), as that
    // image has them, but its entrypoint, which this image does not run.
    expect(published.filter((i) => i.op === 'COPY' && i.args.startsWith('--from=node')).map((i) => i.args)).toEqual([
      '--from=node /usr/local /usr/local',
      '--from=node /opt /opt',
    ]);
    expect(install).toContain('rm -f /usr/local/bin/docker-entrypoint.sh');
    expect(install).toContain('node --version && npm --version && yarn --version && corepack --version');
    // What those left in /tmp (their compile caches, root's), which the image's user could not use.
    expect(install.trimEnd().endsWith('rm -rf /tmp/*')).toBe(true);
    // Copilot's sandbox drives iptables without privilege: the nf_tables backend, as Debian's iptables
    // is by default (Wolfi's names lead to the legacy one, whose lock only root can take), checked as it
    // is built (and run by scripts/docker/check.ts).
    expect(install.replace(/\s+/g, ' ')).toContain(
      'for name in iptables iptables-restore iptables-save ip6tables ip6tables-restore ip6tables-save; do ln -sf xtables-nft-multi "/usr/bin/$name"; done',
    );
    expect(install).toContain('iptables -V | grep -q nf_tables');
    expect(read('scripts/docker/check.ts')).toContain("Copilot's sandbox can drive its iptables (the nf_tables backend)");
    // Node's own user, as Node's image has it: 1000:1000, with a home and bash.
    expect(install).toContain('groupadd -g 1000 node');
    expect(install).toContain('useradd -u 1000 -g node -m -d /home/node -s /bin/bash node');
    // The stages that only hand over files keep Node's full Debian image, of the same release as the slim one Node.js comes from.
    expect(
      dockerfile.filter((i) => i.op === 'FROM' && /-(trixie|bookworm)/.test(i.args)).map((i) => /-(trixie|bookworm)/.exec(i.args)![1]),
    ).toEqual(['trixie', 'trixie', 'trixie']);
    // sandbox-runtime's Windows sandbox ships SBOMs of what Microsoft built it with, which scanners take for
    // packages the image has.
    const packagesStage = dockerfile.find((i) => i.op === 'RUN' && i.args.includes('npm ci --omit=dev'))!.args;
    expect(packagesStage).toContain('rm -rf node_modules/@microsoft/mxc-sdk/bin/*/_manifest');
    // Where the glob looks, as the installed package has them: a version that moved them would leave them in.
    const bins = join(ROOT, 'node_modules/@microsoft/mxc-sdk/bin');
    expect(readdirSync(bins).filter((d) => existsSync(join(bins, d, '_manifest'))).length).toBeGreaterThan(0);
  });

  it("keeps bubblewrap off the path an Ubuntu machine's own profile for bwrap attaches to, also after your packages", () => {
    const install = wolfiInstall();
    expect(install).toContain('mv /usr/bin/bwrap /usr/local/bin/bwrap');
    // A program that runs /usr/bin/bwrap runs the moved one: AppArmor matches the path a link leads to.
    expect(install).toContain('ln -s /usr/local/bin/bwrap /usr/bin/bwrap');
    // A package of yours that brought bubblewrap's own again: moved back.
    expect(final.find((i) => i.op === 'RUN')!.args.replace(/\s+/g, ' ')).toContain(
      'if [ -n "$packages$browser" ] && [ ! -L /usr/bin/bwrap ]; then mv /usr/bin/bwrap /usr/local/bin/bwrap; ln -s /usr/local/bin/bwrap /usr/bin/bwrap; fi;',
    );
  });

  it("gives the image's user your ids in the last stage, on either base, never root's", () => {
    // The image Docker Hub has runs as Node's own node (1000:1000): no ids of anyone's built in.
    expect(published.some((i) => i.op === 'ARG' && /^RELAY_[UG]ID/.test(i.args))).toBe(false);
    expect(published.some((i) => /usermod|groupmod/.test(i.args))).toBe(false);
    const made = published.find((i) => i.op === 'RUN' && i.args.includes('install -d -o node -g node'))!.args;
    expect(made).toContain('install -d -o node -g node /data /workspace /home/node/.local/bin /home/node/.npm-global');
    expect(made).toContain('chown -R node:node /home/node');
    expect(final).toContainEqual({ op: 'ARG', args: 'RELAY_UID=1000' });
    expect(final).toContainEqual({ op: 'ARG', args: 'RELAY_GID=1000' });
    const own = final.find((i) => i.op === 'RUN')!.args.replace(/\s+/g, ' ');
    expect(own.startsWith('set -eu;')).toBe(true);
    expect(own).toContain(
      'if [ "$RELAY_UID" = 0 ] || [ "$RELAY_GID" = 0 ]; then echo "RELAY_UID and RELAY_GID may not be 0 (root)." >&2; exit 1; fi;',
    );
    // Only when they differ from the base's, and then every folder the base gave node is given again.
    expect(own).toContain('if [ "$(id -u node)" != "$RELAY_UID" ] || [ "$(id -g node)" != "$RELAY_GID" ]; then');
    expect(own).toContain(
      'groupmod -o -g "$RELAY_GID" node; usermod -o -u "$RELAY_UID" -g "$RELAY_GID" node; chown -R node:node /home/node /data /workspace;',
    );
  });

  // The last stage's script itself, run by /bin/sh with every program it starts a stand-in that only
  // says it ran (a PATH of those alone): what it does for each base's ids and each RELAY_APT_PACKAGES.
  it.skipIf(process.platform === 'win32')(
    "changes the ids only when they differ from the base's, and refuses root's",
    () => {
      const script = final.find((i) => i.op === 'RUN')!.args;
      const bin = mkdtempSync(join(tmpdir(), 'relay-last-stage-'));
      try {
        const log = join(bin, 'log');
        for (const name of ['groupmod', 'usermod', 'chown', 'apk', 'apt-get', 'rm', 'mv', 'ln'])
          writeFileSync(join(bin, name), `#!/bin/sh\necho "${name} $*" >> "${log}"\n`, { mode: 0o755 });
        // The browser's script, with the scratch folder it is given for its caches.
        const node = (exit: number) =>
          writeFileSync(join(bin, 'node'), `#!/bin/sh\necho "node $* (TMPDIR=$TMPDIR)" >> "${log}"\nexit ${exit}\n`, { mode: 0o755 });
        node(0);
        writeFileSync(join(bin, 'mktemp'), '#!/bin/sh\necho /tmp/relay-scratch\n', { mode: 0o755 });
        // iptables on the backend IPTABLES says (nf_tables, as the links give it).
        writeFileSync(join(bin, 'iptables'), '#!/bin/sh\necho "iptables v1.8.13 (${IPTABLES:-nf_tables})"\n', { mode: 0o755 });
        // The base's node: 1000:1000, as Node's image has it.
        writeFileSync(join(bin, 'id'), '#!/bin/sh\n[ "$1" = -u ] && echo "${BASE_UID:-1000}" || echo "${BASE_GID:-1000}"\n', {
          mode: 0o755,
        });
        // The base image's /app, where the last stage runs: with the browser's script (an image of this
        // Dockerfile), or without it (Docker Hub's Debian images).
        const app = join(bin, 'app');
        mkdirSync(join(app, 'scripts', 'docker'), { recursive: true });
        writeFileSync(join(app, 'scripts', 'docker', 'browser.ts'), '');
        const older = join(bin, 'older');
        mkdirSync(older);
        const run = (env: Record<string, string>, cwd = app) => {
          rmSync(log, { force: true });
          // -f: no glob expanded against this machine's own folders (a Linux runner has /var/lib/apt/lists).
          const r = spawnSync('/bin/sh', ['-f', '-c', script], {
            cwd,
            env: { PATH: bin, RELAY_UID: '1000', RELAY_GID: '1000', RELAY_PACKAGES: '', RELAY_APT_PACKAGES: '', ...env },
            encoding: 'utf8',
          });
          return { status: r.status, stderr: r.stderr, ran: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
        };
        // Docker Hub's image as it is: nothing to do.
        expect(run({})).toEqual({ status: 0, stderr: '', ran: [] });
        // Your ids: node gets them, and the folders the base gave it.
        expect(run({ RELAY_UID: '1001', RELAY_GID: '118' }).ran).toEqual([
          'groupmod -o -g 118 node',
          'usermod -o -u 1001 -g 118 node',
          'chown -R node:node /home/node /data /workspace',
        ]);
        // A base built with them already (from this checkout, in an older layout): left as it is.
        expect(run({ RELAY_UID: '1001', RELAY_GID: '118', BASE_UID: '1001', BASE_GID: '118' }).ran).toEqual([]);
        // Only the group differs: still both, so that node's primary group follows.
        expect(run({ RELAY_GID: '20' }).ran[0]).toBe('groupmod -o -g 20 node');
        // Root's refused, before anything is changed.
        for (const env of [{ RELAY_UID: '0' }, { RELAY_GID: '0' }] as Record<string, string>[]) {
          const r = run(env);
          expect(r.status).toBe(1);
          expect(r.stderr).toContain('RELAY_UID and RELAY_GID may not be 0 (root).');
          expect(r.ran).toEqual([]);
        }
        // Your packages with Wolfi's apk, then bubblewrap's own program moved back where the base keeps
        // it (on this machine /usr/bin/bwrap is no link: as when a package replaced the base's).
        const moved = ['mv /usr/bin/bwrap /usr/local/bin/bwrap', 'ln -s /usr/local/bin/bwrap /usr/bin/bwrap'];
        // And on Wolfi iptables' names on the nf_tables backend again, should a package have put back its own.
        const nft = ['iptables', 'iptables-restore', 'iptables-save', 'ip6tables', 'ip6tables-restore', 'ip6tables-save'].map(
          (name) => `ln -sf xtables-nft-multi /usr/bin/${name}`,
        );
        expect(run({ RELAY_PACKAGES: 'git-lfs font-noto' }).ran).toEqual(['apk add --no-cache git-lfs font-noto', ...moved, ...nft]);
        // chromium: the browser tools' Chromium, by the base image's own script, not Wolfi's package, its
        // scratch files in a folder of their own, removed after it.
        const browser = [
          'node --import tsx scripts/docker/browser.ts /opt/relay-browser /usr/bin/chromium (TMPDIR=/tmp/relay-scratch)',
          'rm -rf /tmp/relay-scratch',
        ];
        expect(run({ RELAY_PACKAGES: 'chromium font-noto' }).ran).toEqual(['apk add --no-cache font-noto', ...browser, ...moved, ...nft]);
        expect(run({ RELAY_PACKAGES: 'chromium' }).ran).toEqual([...browser, ...moved, ...nft]);
        // Under the name before, which a `.env` may still have, and with both.
        expect(run({ RELAY_APT_PACKAGES: 'chromium' }).ran).toEqual([...browser, ...moved, ...nft]);
        expect(run({ RELAY_PACKAGES: 'chromium', RELAY_APT_PACKAGES: 'git-lfs' }).ran).toEqual([
          'apk add --no-cache git-lfs',
          ...browser,
          ...moved,
          ...nft,
        ]);
        // A base without the script: the package manager's chromium.
        expect(run({ RELAY_PACKAGES: 'chromium' }, older).ran).toEqual(['apk add --no-cache chromium', ...moved, ...nft]);
        // iptables still on the legacy backend after that: the build stops, saying why, before the ids change.
        const legacy = run({ RELAY_PACKAGES: 'git-lfs', RELAY_UID: '1001', IPTABLES: 'legacy' });
        expect(legacy.status).toBe(1);
        expect(legacy.stderr).toContain("iptables is missing or not on the nf_tables backend, which Copilot's sandbox needs.");
        expect(legacy.ran).toEqual(['apk add --no-cache git-lfs', ...moved, ...nft]);
        // A step that fails stops it (set -e): no ids changed after a failed install, nor after a failed browser.
        node(1);
        const noBrowser = run({ RELAY_PACKAGES: 'chromium', RELAY_UID: '1001' });
        expect(noBrowser.status).not.toBe(0);
        expect(noBrowser.ran).toEqual([browser[0]]);
        writeFileSync(join(bin, 'apk'), `#!/bin/sh\necho "apk $*" >> "${log}"\nexit 1\n`, { mode: 0o755 });
        const failed = run({ RELAY_PACKAGES: 'nope chromium', RELAY_UID: '1001' });
        expect(failed.status).not.toBe(0);
        expect(failed.ran).toEqual(['apk add --no-cache nope']);
        // On a Debian base (an image Docker Hub had before Wolfi, as RELAY_BASE): no apk and no script, so
        // apt, chromium among them.
        rmSync(join(bin, 'apk'));
        expect(run({ RELAY_PACKAGES: 'chromium fonts-noto' }, older).ran).toEqual([
          'apt-get update',
          'apt-get install -y --no-install-recommends chromium fonts-noto',
          'rm -rf /var/lib/apt/lists/*',
          ...moved,
        ]);
        writeFileSync(join(bin, 'apt-get'), `#!/bin/sh\necho "apt-get $*" >> "${log}"\nexit 100\n`, { mode: 0o755 });
        const failedApt = run({ RELAY_APT_PACKAGES: 'nope', RELAY_UID: '1001' });
        expect(failedApt.status).not.toBe(0);
        expect(failedApt.ran).toEqual(['apt-get update']);
      } finally {
        rmSync(bin, { recursive: true, force: true });
      }
      // A shell for each of a dozen runs: seconds when the whole suite runs at once.
    },
    stuck(30_000),
  );

  it('starts the server as npm start does, behind tini and the entrypoint, and checks its health on a route that needs no sign-in', () => {
    expect(JSON.parse(published.find((i) => i.op === 'ENTRYPOINT')!.args)).toEqual([
      '/usr/bin/tini',
      '--',
      '/usr/local/bin/relay-entrypoint',
    ]);
    expect(published.find((i) => i.op === 'COPY' && i.args.includes('docker/entrypoint.sh'))?.args).toBe(
      '--chmod=0755 docker/entrypoint.sh /usr/local/bin/relay-entrypoint',
    );
    const cmd = JSON.parse(published.find((i) => i.op === 'CMD')!.args) as string[];
    expect(cmd).toEqual(['node', '--import', 'tsx', 'src/server/index.ts']);
    expect(pkg.scripts.start).toBe(`tsx ${cmd.at(-1)}`);
    const health = published.find((i) => i.op === 'HEALTHCHECK')!.args;
    expect(health).toContain('"http://127.0.0.1:${PORT}/api/auth"');
    expect(read('src/server/app.ts')).toMatch(/const OPEN = new Set\(\[[^\]]*'GET \/api\/auth'/);
    expect(published.find((i) => i.op === 'STOPSIGNAL')?.args).toBe('SIGTERM');
  });

  it('copies into the image only what runs, each from the build context, never the whole repository', () => {
    const copies = published.filter((i) => i.op === 'COPY');
    expect(copies.some((c) => /^\.\s/.test(c.args.replace(/^--\S+\s+/, '')))).toBe(false);
    for (const copy of copies.filter((c) => !c.args.includes('--from='))) {
      const sources = copy.args
        .split(/\s+/)
        .filter((a) => !a.startsWith('--'))
        .slice(0, -1);
      for (const source of sources) {
        expect(existsSync(join(ROOT, source)), source).toBe(true);
        expect(inContext(source), source).toBe(true);
      }
    }
    expect(copies.map((c) => c.args)).toEqual(
      expect.arrayContaining([
        '--from=packages /app/node_modules ./node_modules',
        '--from=build /app/dist/web ./dist/web',
        'scripts ./scripts',
      ]),
    );
  });

  it('installs the CLIs RELAY_CLIS names as Settings does, from the base image itself, in a stage of their own, and puts them on the PATH after your own', () => {
    const clis = stage('clis');
    expect(clis[0]!.args).toBe('${RELAY_BASE} AS clis');
    expect(clis.filter((i) => i.op === 'USER').map((i) => i.args)).toEqual(['root']);
    expect(clis.find((i) => i.op === 'ARG')?.args).toBe('RELAY_CLIS=""');
    // Nothing from the build context: the base image's own script and packages (tsx runs the script),
    // which the image Docker Hub has too.
    expect(clis.filter((i) => i.op === 'COPY')).toEqual([]);
    expect(existsSync(join(ROOT, 'scripts/docker/clis.ts'))).toBe(true);
    const install = clis.find((i) => i.op === 'RUN')!.args;
    // Only when it names some: the image people build by default installs none. Python's compiled
    // files written at build time: OpenHands' folder is read-only at run time.
    expect(install).toContain(
      'if [ -n "$RELAY_CLIS" ]; then UV_COMPILE_BYTECODE=1 node --import tsx scripts/docker/clis.ts /opt/relay-clis $RELAY_CLIS; fi',
    );
    // Nothing in it the user it runs as may write, uv's lock files included.
    // Root's first, whatever owner an archive carried (it could be the user it runs as), then read-only.
    expect(install.replace(/\s+/g, ' ')).toMatch(/&& chown -R root:root \/opt\/relay-clis && chmod -R go-w \/opt\/relay-clis$/);
    // The folder and its bin are the published image's own, so that the PATH names one that is there.
    expect(published.find((i) => i.op === 'RUN' && i.args.includes('install -d /opt/relay-clis/bin'))).toBeDefined();
    // On the PATH, after the home volume's folders: a CLI you install in the container's shell comes first.
    const path = imageEnv.PATH!.split(':');
    expect(path.indexOf('/opt/relay-clis/bin')).toBeGreaterThan(path.indexOf('/home/node/.npm-global/bin'));
    expect(path.indexOf('/opt/relay-clis/bin')).toBeLessThan(path.indexOf('$PATH'));
  });
});

describe("the Dockerfile's offline stage (the -offline tags)", () => {
  const offline = stage('offline');
  const run = offline.find((i) => i.op === 'RUN')!.args;

  it('is the published image with voice input’s files and Cua, installed by Settings’ own code, read-only for its user', () => {
    expect(offline[0]).toEqual({ op: 'FROM', args: 'relay AS offline' });
    expect(offline.filter((i) => i.op === 'USER').map((i) => i.args)).toEqual(['root', 'node']);
    expect(offline.at(-1)).toEqual({ op: 'USER', args: 'node' });
    expect(run).toContain(`node --import tsx scripts/docker/offline.ts ${OFFLINE_VOICE_DIR} /opt/relay-cua ${OFFLINE_CUA}`);
    // Root's first, whatever owner an archive carried (speaker separation's: 1001, which RELAY_UID can be).
    expect(run.replace(/\s+/g, ' ')).toContain(
      `chown -R root:root ${OFFLINE_VOICE_DIR} /opt/relay-cua; chmod -R go-w,a+rX ${OFFLINE_VOICE_DIR} /opt/relay-cua`,
    );
    // What the installs write besides goes to a scratch folder, removed: never the image's /data or home.
    expect(run).toMatch(/scratch=\$\(mktemp -d\);/);
    expect(run).toContain('RELAY_DATA_DIR="$scratch/data" TMPDIR="$scratch" HOME="$scratch/home"');
    expect(run.indexOf('rm -rf "$scratch"')).toBeGreaterThan(run.indexOf('scripts/docker/offline.ts'));
    expect(run).toMatch(/^set -eu;/);
  });

  it('has Harness Relay take those files as provided, and finds Cua on its PATH', () => {
    const env = envOf(offline);
    expect(env).toEqual({ RELAY_VOICE_DIR: OFFLINE_VOICE_DIR, RELAY_VOICE_PROVIDED: 'on' });
    expect(readConfig({ ...imageEnv, ...env })).toMatchObject({
      // The image's path as this system resolves it (D:\opt\relay-voice on Windows).
      config: { voiceDir: resolve(OFFLINE_VOICE_DIR), voiceProvided: true },
      problems: [],
    });
    expect(dirname(OFFLINE_CUA)).toBe('/usr/local/bin');
    expect(imageEnv.PATH).toMatch(/:\$PATH$/);
  });

  it('comes with every voice model Settings offers, and the checks expect them all', () => {
    expect([...IMAGE_VOICE_MODELS]).toEqual([...VOICE_MODELS]);
    expect([...OFFLINE_VOICE_MODELS]).toEqual([...VOICE_MODELS]);
  });

  it('installs with settings kept in memory only, on the cloud engine so that no install starts one by itself', () => {
    const settings = buildSettings();
    expect(settings.voice).toMatchObject({ mode: 'cloud', diarization: false });
    settings.setVoice({ model: 'small', diarization: true });
    expect(settings.voice).toMatchObject({ mode: 'cloud', model: 'small', diarization: true });
    expect(settings.backends.forRun()).toEqual({ apis: {}, endpoints: [] });
  });

  it('checks voice input with a recording as the browser makes one, which the server reads as such', () => {
    const wav = silentWav(2);
    expect(wavSeconds(wav)).toBe(2);
    expect(wav.readUInt32LE(24)).toBe(16_000);
    expect(wav.readUInt16LE(34)).toBe(16);
  });
});

describe('compose.computer.yaml', () => {
  type ComputerFile = {
    services: Record<string, Record<string, unknown>>;
    secrets: Record<string, Record<string, string>>;
  };
  const file = parse(read('compose.computer.yaml')) as ComputerFile;
  const computer = file.services.computer!;
  const relayAdds = file.services.relay!;

  it('points Harness Relay at the computer service, by its name and cua-spacesd’s port, with its token in a file', () => {
    const env = relayAdds.environment as Record<string, string>;
    expect(parseDirectComputer(env.RELAY_COMPUTER!)).toEqual({ host: 'computer', port: 3211 });
    expect(env.RELAY_COMPUTER_TOKEN_FILE).toBe('/run/secrets/relay_computer_token');
    expect(relayAdds.secrets).toEqual(['relay_computer_token']);
    expect(Object.keys(relayAdds).sort()).toEqual(['depends_on', 'environment', 'secrets']);
    expect(relayAdds.depends_on).toEqual(['computer']);
    // As the server reads it at startup: no problem, the computer taken.
    expect(readConfig(env)).toMatchObject({ config: { computer: { host: 'computer', port: 3211 } }, problems: [] });
    // Never the token itself in an environment of the server's, which agents' commands inherit.
    expect(JSON.stringify(relayAdds)).not.toContain('RELAY_COMPUTER_TOKEN}');
  });

  it('gives both the token from your .env as a secret, the desktop at the file its cua-spacesd reads', () => {
    expect(file.secrets).toEqual({ relay_computer_token: { environment: 'RELAY_COMPUTER_TOKEN' } });
    expect(computer.secrets).toEqual([{ source: 'relay_computer_token', target: '/etc/cua/env-token' }]);
  });

  it("runs Cua's own Linux desktop, pinned by its digest, with no port published and no privilege", () => {
    const image = interpolate(String(computer.image));
    expect(image).toMatch(/^ghcr\.io\/trycua\/linux:24\.04@sha256:[0-9a-f]{64}$/);
    expect(interpolate(String(computer.image), { RELAY_COMPUTER_IMAGE: 'registry.internal/cua/linux:24.04' })).toBe(
      'registry.internal/cua/linux:24.04',
    );
    expect(computer.ports).toBeUndefined();
    expect(computer.privileged).toBeUndefined();
    expect(computer.cap_add).toBeUndefined();
    expect(computer.volumes).toBeUndefined();
    expect(computer.devices).toBeUndefined();
    expect(computer.security_opt).toEqual(['no-new-privileges=true']);
    expect(computer.shm_size).toBe('2gb');
    expect(computer.restart).toBe('unless-stopped');
    expect(read('compose.computer.yaml')).not.toMatch(/docker\.sock/);
  });
});

describe('.dockerignore', () => {
  it('leaves out what is made here, what is yours and what the image never uses', () => {
    for (const path of [
      'node_modules/vite/package.json',
      'desktop/node_modules/electron/package.json',
      'dist/web/index.html',
      'data/relay.db',
      'data/secrets.key',
      'workspace/project/a.txt',
      '.env',
      'compose.override.yaml',
      '.git/HEAD',
      '.claude/worktrees/x/package.json',
      'test/store.test.ts',
      'e2e/specs/chat.spec.ts',
      'docs/docker.md',
      'desktop/src/main.ts',
      'site/index.html',
      'site/docs/install/index.html',
    ])
      expect(inContext(path), path).toBe(false);
  });

  it('keeps everything the image builds and runs: the server, the UI, its scripts and the OAuth guides the UI build reads', () => {
    for (const path of [
      'package.json',
      'package-lock.json',
      'tsconfig.json',
      'vite.config.ts',
      'LICENSE',
      'docker/entrypoint.sh',
      'src/web/index.html',
      'site/docs/tools/index.html',
      'site/zh-TW/docs/tools/index.html',
    ])
      expect(inContext(path), path).toBe(true);
    for (const path of [...filesUnder('src'), ...filesUnder('scripts')]) expect(inContext(path), path).toBe(true);
    // The pictures the guides show (scripts/oauth-guides.ts).
    const pictures = ['site/docs/tools/index.html', 'site/zh-TW/docs/tools/index.html'].flatMap((page) =>
      [...read(page).matchAll(/(?:\.\.\/)+assets\/media\/docs\/([\w.-]+\.(?:webp|png))/g)].map((m) => `site/assets/media/docs/${m[1]}`),
    );
    expect(pictures.length).toBeGreaterThan(0);
    for (const path of pictures) expect(inContext(path), path).toBe(true);
    // And the files vite.config.ts imports.
    for (const [, spec] of read('vite.config.ts').matchAll(/from '(\.\/[^']+)'/g)) expect(inContext(spec!.slice(2)), spec).toBe(true);
  });

  it('is matched as Docker matches it', () => {
    expect(patternRegExp('**/node_modules').test('a/b/node_modules')).toBe(true);
    expect(patternRegExp('**/node_modules').test('node_modules')).toBe(true);
    expect(patternRegExp('*.log').test('npm.log')).toBe(true);
    expect(patternRegExp('*.log').test('logs/npm.log')).toBe(false);
    expect(patternRegExp('site/').test('site')).toBe(true);
  });

  it('is in step with .gitignore for your own settings and the default workspace', () => {
    const gitignore = read('.gitignore').split('\n');
    for (const line of ['.env', 'compose.override.yaml', '/workspace/']) expect(gitignore).toContain(line);
  });
});

describe('the packages the image installs', () => {
  /** What the image runs, besides every file of the server: the scripts started in it (docs/docker.md, scripts/docker/check.ts). */
  const ENTRIES = [
    'scripts/login.ts',
    'scripts/sandbox-check.ts',
    'scripts/docker/clis.ts',
    'scripts/docker/browser.ts',
    'scripts/docker/check.ts',
    'scripts/cli-check/model.ts',
  ];
  const IMPORT = /(?:^|[\s;])(?:import|export)\s+(type\s+)?(?:[^'";]*?\bfrom\s*)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;

  /** The packages these files import at run time (not their types), with the repository's files they import followed. */
  function runtimePackages(entries: string[]): Map<string, string> {
    const packages = new Map<string, string>();
    const seen = new Set<string>();
    const queue = [...entries];
    while (queue.length) {
      const file = queue.pop()!;
      if (seen.has(file)) continue;
      seen.add(file);
      for (const m of read(file).matchAll(IMPORT)) {
        if (m[1]) continue;
        const spec = (m[2] ?? m[3])!;
        if (spec.startsWith('.')) {
          const base = resolve(ROOT, dirname(file), spec);
          const found = [base, `${base}.ts`, `${base}.tsx`, base.replace(/\.js$/, '.ts'), join(base, 'index.ts')].find(
            (p) => existsSync(p) && statSync(p).isFile(),
          );
          if (found && /\.(ts|tsx|js|mjs|cjs)$/.test(found)) queue.push(relative(ROOT, found).split(sep).join('/'));
        } else if (!spec.startsWith('node:') && !spec.startsWith('/') && !builtinModules.includes(spec)) {
          // Not a package: a built-in module, or a file by its path (the browser check's /app/src/…).
          const name = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]!;
          if (!packages.has(name)) packages.set(name, file);
        }
      }
    }
    return packages;
  }

  it('has every package the server and those scripts import, without the development ones (npm ci --omit=dev)', () => {
    const server = [...filesUnder('src/server'), ...filesUnder('src/shared')].filter((f) => /\.(ts|js|mjs|cjs)$/.test(f));
    const used = runtimePackages([...server, ...ENTRIES]);
    expect(used.has('yaml')).toBe(true); // the walk finds them
    const installed = { ...pkg.dependencies, ...pkg.optionalDependencies };
    for (const [name, file] of used) expect(installed[name], `${name}, imported by ${file}`).toBeDefined();
  });

  it("has tsx, which runs the server (npm start, the image's CMD)", () => {
    expect(pkg.dependencies.tsx).toBeDefined();
    expect(pkg.devDependencies.tsx).toBeUndefined();
  });
});

describe('docker/entrypoint.sh', () => {
  const posix = process.platform !== 'win32';
  const root = posix && process.getuid?.() === 0;
  const tmp = mkdtempSync(join(tmpdir(), 'relay-docker-'));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));

  const entrypoint = (env: Record<string, string>, ...command: string[]) =>
    spawnSync('sh', [join(ROOT, 'docker/entrypoint.sh'), ...command], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
      encoding: 'utf8',
    });
  const folders = (name: string) => {
    const at = join(tmp, name);
    mkdirSync(join(at, 'workspace'), { recursive: true });
    return { RELAY_DATA_DIR: join(at, 'data'), HOME: join(at, 'home'), RELAY_DEFAULT_CWD: join(at, 'workspace') };
  };

  it.skipIf(!posix)('makes the data and home folders, then runs the command as given', () => {
    const env = folders('ok');
    const r = entrypoint(env, 'printf', '%s|', 'one', 'two words');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('one|two words|');
    expect(statSync(env.RELAY_DATA_DIR).isDirectory()).toBe(true);
    expect(statSync(env.HOME).isDirectory()).toBe(true);
    // Root is told it should not be.
    if (root) expect(r.stderr).toContain('Running as root');
    else expect(r.stderr).toBe('');
  });

  it.skipIf(!posix)('stops before the server when it cannot write its data folder, and says how to fix it', () => {
    const env = folders('file');
    writeFileSync(join(tmp, 'file', 'not-a-folder'), '');
    const r = entrypoint({ ...env, RELAY_DATA_DIR: join(tmp, 'file', 'not-a-folder', 'data') }, 'echo', 'started');
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('not-a-folder/data is not writable');
    expect(r.stderr).toContain('sudo chown -R');
    expect(r.stderr).toContain('RELAY_UID=$(id -u) RELAY_GID=$(id -g) docker compose up -d --build');
  });

  it.skipIf(!posix)('warns of a missing workspace, and starts all the same', () => {
    const env = { ...folders('missing'), RELAY_DEFAULT_CWD: join(tmp, 'missing', 'nowhere') };
    const r = entrypoint(env, 'echo', 'started');
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe('started');
    expect(r.stderr).toContain('nowhere does not exist');
  });

  it.skipIf(!posix || root)('warns of a workspace it cannot write in, and starts all the same', () => {
    const env = folders('readonly');
    chmodSync(env.RELAY_DEFAULT_CWD, 0o555);
    try {
      const r = entrypoint(env, 'echo', 'started');
      expect(r.status).toBe(0);
      expect(r.stderr).toContain('is not writable by this container');
    } finally {
      chmodSync(env.RELAY_DEFAULT_CWD, 0o755);
    }
  });
});

describe('scripts/docker/check.ts', () => {
  it('finds the sign-in link the server prints in the container, and the one npm run login prints', () => {
    const logs = [
      `Harness Relay API listening on http://0.0.0.0:9001`,
      `Sign this browser in (once, within an hour): ${signInLink('ABCD-EF12', { host: '0.0.0.0', port: 9001 })}`,
    ].join('\n');
    expect(signInFrom(logs)).toEqual({ url: 'http://127.0.0.1:9001/#code=ABCD-EF12', port: 9001, code: 'ABCD-EF12' });
    // The last one, when it started more than once.
    expect(signInFrom(`${logs}\n${signInLink('WXYZ-9876', { host: '0.0.0.0', port: 9001 })}`)?.code).toBe('WXYZ-9876');
    const login = loginLines('GHJK-2345', { host: '0.0.0.0', port: 9001, built: true, devTools: false }).join('\n');
    expect(signInFrom(login)).toMatchObject({ port: 9001, code: 'GHJK-2345' });
    // Never Vite's.
    expect(signInFrom(signInLink('ABCD-EF12', { host: '127.0.0.1', port: 8787, dev: true }))).toBeUndefined();
    expect(signInFrom('nothing here')).toBeUndefined();
  });

  it('runs the container as the user running the check, but never as root', () => {
    expect(containerIds(1001, 118)).toEqual({ uid: 1001, gid: 118 });
    expect(containerIds(0, 0)).toEqual({ uid: 1000, gid: 1000 });
    expect(containerIds(501, 0)).toEqual({ uid: 1000, gid: 1000 });
    expect(containerIds(undefined, undefined)).toEqual({ uid: 1000, gid: 1000 });
  });

  it('gives the session cookie back as a browser would', () => {
    expect(cookieOf('relay_session=abc; Path=/api; HttpOnly; SameSite=Strict')).toBe('relay_session=abc');
    expect(cookieOf(['a=1; Path=/', 'b=2'])).toBe('a=1; b=2');
    expect(cookieOf(undefined)).toBe('');
  });

  it('sums up the sandbox check, which reports on stderr: its count, what failed and what it skipped', () => {
    const output = [
      'ok    available',
      'FAIL  network: example.com is reachable  — no route',
      'ok    escape: .git/config stays read-only',
      '',
      "skipped: Bun (not installed); the agent's memory on Linux (Yama ptrace_scope none)",
      '',
      '2/3 checks passed',
      '',
    ].join('\n');
    expect(sandboxSummary(output)).toBe(
      "2/3 checks passed\nFAIL  network: example.com is reachable  — no route\nskipped: Bun (not installed); the agent's memory on Linux (Yama ptrace_scope none)",
    );
    expect(sandboxSummary('3/3 checks passed; kept /tmp/relay-sbx-check-x\n')).toBe('3/3 checks passed; kept /tmp/relay-sbx-check-x');
    expect(sandboxSummary('Error: bwrap: No permissions to create new namespace')).toBeUndefined();
  });
});

describe('scripts/docker/clis.ts', () => {
  it('can put in the image the CLIs whose install is the version checked: those that run on your own model server with no sign-in', () => {
    // Claude Code, Codex and Copilot on an endpoint need no sign-in; Grok needs its own to start.
    expect([...IMAGE_CLIS].sort()).toEqual([...OPEN_PROVIDERS, ...PROVIDERS.filter((p) => isEndpointCli(p) && p !== 'grok')].sort());
    expect(IMAGE_CLIS).toEqual(PROVIDERS.filter((p) => IMAGE_CLIS.includes(p)));
    expect([...IMAGE_CLIS]).toEqual([...OFFLINE_CLIS]);
    // Each one's program named as the CLI is (the offline check finds them so).
    for (const p of IMAGE_CLIS) expect(basename(installedProgram(CLI_RECIPES[p], '/opt/relay-clis/x', 'linux')), p).toBe(p);
    for (const p of IMAGE_CLIS) expect(CHECKED_VERSIONS[p], p).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("reads RELAY_CLIS: names separated by spaces or commas, all for every one, each once, in Settings' order", () => {
    expect(parseClis(['all'])).toEqual({ clis: [...IMAGE_CLIS], refused: [] });
    expect(parseClis(['codex,claude', 'Codex'])).toEqual({ clis: ['claude', 'codex'], refused: [] });
    expect(parseClis(['pi', 'all'])).toEqual({ clis: [...IMAGE_CLIS], refused: [] });
    expect(parseClis(['claude, openhands ,'])).toEqual({ clis: ['claude', 'openhands'], refused: [] });
    expect(parseClis([])).toEqual({ clis: [], refused: [] });
    expect(parseClis(['claude', 'grok', 'nope'])).toEqual({ clis: ['claude'], refused: ['grok', 'nope'] });
  });

  it('refuses the CLIs that need their own service, pointing to Settings, and a name it does not know', () => {
    for (const p of ['grok', 'antigravity', 'muse']) expect(refusal(p)).toMatch(/Install it from its card in Settings/);
    expect(refusal('nope')).toBe(`nope is not a CLI the image can come with: ${IMAGE_CLIS.join(', ')}, or all.`);
  });

  // Links to the programs, made as the build makes them (not on Windows, where a link needs rights).
  it.skipIf(process.platform === 'win32')(
    'links each program it installed, all at once; one refused at once or failing leaves the others, and fails the build',
    async () => {
      const folder = mkdtempSync(join(tmpdir(), 'relay-clis-'));
      try {
        type Job = { state: 'running' | 'success' | 'failed'; error?: string; log?: string };
        const jobs = new Map<Provider, Job>();
        const versions: Partial<Record<Provider, string>> = { goose: CHECKED_VERSIONS.goose, pi: '0.0.1' };
        const fake = (changed: (p: Provider) => void): ImageInstaller =>
          ({
            folder: (p: Provider) => join(folder, p),
            view: (p: Provider) => ({ job: jobs.get(p), installed: versions[p] ? { version: versions[p] } : undefined }),
            install: (p: Provider) => {
              // Refused before anything starts, as Settings' installer refuses a copy there already.
              if (p === 'codex') throw new Error('Codex is installed already');
              const job: Job = { state: 'running' };
              jobs.set(p, job);
              // Ends later, as a download does: Cline fails, the others are installed.
              setTimeout(() => {
                Object.assign(job, p === 'cline' ? { state: 'failed', error: 'npm failed', log: 'npm ERR!' } : { state: 'success' });
                changed(p);
              }, 10);
              return {};
            },
          }) as unknown as ImageInstaller;
        const said: string[] = [];
        const say = {
          log: (s: string) => said.push(s),
          warn: (s: string) => said.push(`warn ${s}`),
          error: (s: string) => said.push(`error ${s}`),
        };
        expect(await installClis(folder, ['codex', 'goose', 'cline', 'pi'], fake, say)).toBe(1);
        // Each program linked into bin, where the image's PATH finds it.
        expect(readdirSync(join(folder, 'bin')).sort()).toEqual(['goose', 'pi']);
        for (const p of ['goose', 'pi'] as const)
          expect(resolve(join(folder, 'bin'), readlinkSync(join(folder, 'bin', p)))).toBe(
            installedProgram(CLI_RECIPES[p], join(folder, p), 'linux'),
          );
        expect(said).toContain(`error [clis] OpenAI Codex was not installed: Codex is installed already\n`);
        expect(said).toContain('error [clis] Cline was not installed: npm failed\nnpm ERR!');
        // A version other than the one checked only warns.
        expect(said).toContain(`warn [clis] Pi says it is 0.0.1, not ${CHECKED_VERSIONS.pi}`);
        expect(said.some((s) => s.startsWith('warn [clis] Goose'))).toBe(false);
        // Every one installed: 0.
        jobs.clear();
        rmSync(join(folder, 'bin'), { recursive: true });
        versions.pi = CHECKED_VERSIONS.pi;
        expect(await installClis(folder, ['goose', 'pi'], fake, say)).toBe(0);
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    },
  );
});

describe('scripts/docker/browser.ts', () => {
  it('gives the browser tools the Chromium the end-to-end tests run on, as Playwright publishes it, each build with its digest', () => {
    const browsers = JSON.parse(read('node_modules/playwright-core/browsers.json')) as {
      browsers: { name: string; browserVersion: string }[];
    };
    const playwright = browsers.browsers.find((b) => b.name === 'chromium')!.browserVersion;
    // A new Playwright comes with a new Chromium: the image's follows it.
    expect(
      BROWSER.version,
      `Playwright runs Chromium ${playwright}: paste what node --import tsx scripts/docker/browser.ts --pin prints`,
    ).toBe(playwright);
    const urls = browserUrls(BROWSER.version);
    for (const arch of ['x64', 'arm64'] as const) {
      expect(BROWSER.builds[arch].url).toBe(urls[arch]);
      expect(BROWSER.builds[arch].url.startsWith('https://')).toBe(true);
      expect(BROWSER.builds[arch].sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(BROWSER.builds[arch].size).toBeGreaterThan(50_000_000);
    }
    expect(BROWSER.builds.x64.sha256).not.toBe(BROWSER.builds.arm64.sha256);
  });

  it('builds for the processors Docker Hub has, and no other', () => {
    expect(browserArch('x64')).toBe('x64');
    expect(browserArch('arm64')).toBe('arm64');
    expect(browserArch('arm')).toBeUndefined();
    expect(browserArch('ppc64')).toBeUndefined();
  });

  it("installs the libraries it loads and fonts for Latin text, Chinese, Japanese and Korean, and emoji, never Wolfi's chromium", () => {
    expect(BROWSER_PACKAGES).toEqual(
      expect.arrayContaining([
        'libnss',
        'libnspr',
        'mesa-gbm',
        'pango',
        'fontconfig',
        'font-liberation',
        'font-wqy-zenhei',
        'font-noto-emoji',
        'ttf-dejavu',
      ]),
    );
    expect(BROWSER_PACKAGES).not.toContain('chromium');
    expect(new Set(BROWSER_PACKAGES).size).toBe(BROWSER_PACKAGES.length);
  });

  it.skipIf(process.platform === 'win32')(
    'refuses an archive whose digest is not the one kept, before anything is unpacked or linked',
    async () => {
      const bin = mkdtempSync(join(tmpdir(), 'relay-browser-'));
      const path = process.env.PATH;
      try {
        writeFileSync(join(bin, 'apk'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        // Writes something else where the archive goes.
        writeFileSync(
          join(bin, 'curl'),
          '#!/bin/sh\nwhile [ $# -gt 0 ]; do if [ "$1" = --output ]; then shift; echo tampered > "$1"; fi; shift; done\n',
          { mode: 0o755 },
        );
        writeFileSync(join(bin, 'unzip'), `#!/bin/sh\necho unzip >> "${join(bin, 'ran')}"\n`, { mode: 0o755 });
        process.env.PATH = `${bin}:${path}`;
        const folder = join(bin, 'opt', 'relay-browser');
        const link = join(bin, 'usr', 'bin', 'chromium');
        await expect(installBrowser(folder, link, 'arm64')).rejects.toThrow(
          new RegExp(`SHA-256 is [0-9a-f]{64}, not ${BROWSER.builds.arm64.sha256}`),
        );
        expect(existsSync(folder)).toBe(false);
        expect(existsSync(link)).toBe(false);
        expect(existsSync(join(bin, 'ran'))).toBe(false);
        // Nothing left beside the folder either.
        expect(readdirSync(join(bin, 'opt'))).toEqual([]);
        // Another program at the link (Wolfi's chromium package): refused before anything is installed.
        mkdirSync(dirname(link), { recursive: true });
        writeFileSync(link, '');
        await expect(installBrowser(folder, link, 'x64')).rejects.toThrow(/is there already, and not a link/);
        await expect(installBrowser(folder, join(bin, 'other'), 'ppc64')).rejects.toThrow(/\(ppc64\): x64 and arm64 only/);
      } finally {
        process.env.PATH = path;
        rmSync(bin, { recursive: true, force: true });
      }
    },
    stuck(30_000),
  );
});

describe("scripts/docker/check.ts's browser check", () => {
  it("runs the browser tools' own code in the container, on the Chromium found, through their own proxy", () => {
    for (const module of ['session', 'find', 'tools']) expect(BROWSER_CHECK).toContain(`from '/app/src/server/browser/${module}.ts'`);
    expect(BROWSER_CHECK).toContain('findBrowser()');
    expect(BROWSER_CHECK).toContain("process.argv.includes('--internet')");
    expect(pinnedBrowserVersion(ROOT)).toBe(BROWSER.version);
  });

  it('closes Chromium before it removes its profile, and says its result first', () => {
    // Chromium writes in its profile while it shuts down: a profile removed under it fails the removal,
    // and with it the check, whatever the steps found.
    const order = ["await browser.close('check')", 'browser.closeAll()', 'console.log(JSON.stringify(out))', 'rmSync(root'].map((part) =>
      BROWSER_CHECK.indexOf(part),
    );
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(BROWSER_CHECK.split('console.log(').length - 1).toBe(1);
  });

  it('reads its result from its last line, and nothing from output that is not one', () => {
    const line = JSON.stringify({ found: '/usr/bin/chromium', steps: { page: { ok: true, note: 'Start, 400 ms' } } });
    expect(browserCheckResult(`some warning\n${line}\n`)).toEqual(JSON.parse(line));
    expect(browserCheckResult('Error: Cannot find module\n')).toBeUndefined();
    expect(browserCheckResult('')).toBeUndefined();
    expect(browserCheckResult('42')).toBeUndefined();
  });

  it('is required where RELAY_PACKAGES, or its name before, names chromium', () => {
    expect(namesChromium({ RELAY_PACKAGES: 'chromium' })).toBe(true);
    expect(namesChromium({ RELAY_PACKAGES: 'git-lfs  chromium' })).toBe(true);
    expect(namesChromium({ RELAY_APT_PACKAGES: 'chromium' })).toBe(true);
    expect(namesChromium({ RELAY_PACKAGES: 'chromium-browser' })).toBe(false);
    expect(namesChromium({})).toBe(false);
  });
});

describe("scripts/docker/check.ts's offline check", () => {
  const yaml = offlineCompose(9123);
  // `!reset` is Compose's, which the YAML parser leaves as it is.
  const file = parse(yaml.replace('!reset ', '')) as {
    services: Record<
      string,
      { networks: string[]; ports?: string[]; entrypoint?: string[]; environment?: Record<string, string>; image?: string }
    >;
    networks: Record<string, { internal?: boolean } | null>;
  };

  it('runs Harness Relay on a network that reaches nothing else, with no port of its own, and the computer beside it there', () => {
    expect(yaml).toContain('    ports: !reset []');
    expect(file.services.relay!.networks).toEqual(['offline']);
    expect(file.networks.offline).toEqual({ internal: true });
    // compose.computer.yaml's desktop, which the check adds too, on that network alone.
    expect(file.services.computer).toEqual({ networks: ['offline'] });
    // Its lead member's own work, which its CLI's default model (its maker's) would do, is off.
    expect(file.services.relay!.environment).toEqual({ RELAY_SUGGESTIONS: 'off', RELAY_LONG_TERM_MEMORY: 'off', RELAY_CHAT_TITLES: 'off' });
  });

  it('puts the scripted model beside it on that network only, from the same image', () => {
    const model = file.services.model!;
    expect(model.networks).toEqual(['offline']);
    expect(model.image).toBe('${RELAY_IMAGE:-harness-relay:local}');
    expect(model.entrypoint).toEqual(['node', '--import', 'tsx', 'scripts/docker/check.ts', '--serve-model', String(MODEL_PORT)]);
    expect(MODEL_ID).toBe(MODEL);
    expect(ENDPOINT_ID).toMatch(ENDPOINT_ID_RE);
  });

  it('reaches Harness Relay through a door that publishes its port on 127.0.0.1 only, as compose.yaml does', () => {
    const door = file.services.door!;
    expect(door.networks).toEqual(['offline', 'outside']);
    expect(door.ports).toEqual(['127.0.0.1:9123:9123']);
    expect(door.entrypoint).toEqual(['socat', 'TCP-LISTEN:9123,fork,reuseaddr', 'TCP:relay:9123']);
    expect(file.networks.outside).toEqual({});
  });

  it('runs each turn read-only, in its sandbox, but where an open agent runs on Linux only with full access', () => {
    const linuxOnlyFull = new Set<string>(
      [opencodeAgent, gooseAgent, clineAgent, openhandsAgent, piAgent]
        .filter((a) => a.process.sandboxUnsupported?.('linux', {}))
        .map((a) => a.provider),
    );
    expect([...linuxOnlyFull]).toEqual(['opencode']);
    for (const cli of OFFLINE_CLIS) expect(offlinePermission(cli)).toBe(linuxOnlyFull.has(cli) ? 'full' : 'read-only');
  });

  it('expects every CLI when it builds the image, else those RELAY_CLIS names, else those the image has', () => {
    expect(expectedClis(true, '', [])).toEqual([...OFFLINE_CLIS]);
    expect(expectedClis(false, 'all', ['goose'])).toEqual([...OFFLINE_CLIS]);
    // A CLI missing from the image is then noticed.
    expect(expectedClis(false, 'pi, Goose', ['goose'])).toEqual(['goose', 'pi']);
    expect(expectedClis(false, undefined, ['pi', 'goose', 'other'])).toEqual(['pi', 'goose']);
  });

  it('takes the lead member it adopts for one of the open agents among them', () => {
    expect([...OFFLINE_OPEN_CLIS]).toEqual(OFFLINE_CLIS.filter((c) => (OPEN_PROVIDERS as readonly string[]).includes(c)));
  });

  it("reads a chat's last reply by a member: its text, how it ended and its error", () => {
    const user = { author: { kind: 'user' }, status: 'done', parts: [{ type: 'text', text: 'Reply [cli-check:reply:abc]' }] };
    expect(lastReply({ messages: [user] })).toBeUndefined();
    const reply = {
      author: { kind: 'agent' },
      status: 'done',
      parts: [
        { type: 'thinking', text: 'x' },
        { type: 'text', text: 'abc' },
        { type: 'text', text: '!' },
      ],
    };
    expect(lastReply({ messages: [user, reply] })).toEqual({ status: 'done', text: 'abc!' });
    expect(lastReply({ messages: [user, { author: { kind: 'agent' }, status: 'error', error: 'no route', parts: [] }] })).toEqual({
      status: 'error',
      text: '',
      error: 'no route',
    });
  });
});

describe('the Docker workflow', () => {
  const workflow = read('.github/workflows/docker.yml');
  it('runs for a change to what the image is made of, and checks the image it built', () => {
    const paths = (parse(workflow) as { on: { pull_request: { paths: string[] } } }).on.pull_request.paths;
    for (const path of [
      'Dockerfile',
      'compose.yaml',
      '.dockerignore',
      'docker/**',
      'package.json',
      'package-lock.json',
      'scripts/docker/**',
      '.github/workflows/docker.yml',
      // How Docker Hub's image is built and published, which the image without internet is built on.
      'scripts/release.ts',
      '.github/workflows/docker-publish.yml',
      // What the image for a machine without internet is made of, and its check's model.
      'compose.computer.yaml',
      'src/server/voice.ts',
      'src/server/diarization.ts',
      'src/server/portableInstall.ts',
      'src/server/computer/**',
      'scripts/cli-check/model.ts',
      'src/server/cliInstall.ts',
      'src/server/cliVersion.ts',
      'src/server/process.ts',
      'src/server/executable.ts',
      'src/shared/cliVersions.ts',
      // The lead member it adopts there, and how an open agent's run is refused below full access.
      'src/server/providers.ts',
      'src/server/agents/open.ts',
      // The computer beside it (RELAY_COMPUTER) and its token file kept from agents.
      'src/server/config.ts',
      'src/server/protect.ts',
      // The browser tools, checked on the Chromium the image is built with.
      'src/server/browser/**',
    ])
      expect(paths).toContain(path);
    expect(workflow).toContain('RELAY_UID=$(id -u) RELAY_GID=$(id -g) docker compose --progress plain build');
    expect(workflow).toContain('node scripts/docker/check.ts --no-build');
  });

  type Job = {
    'runs-on': string;
    strategy: { matrix: { arch: string[]; offline: boolean[]; include: { arch: string; runner: string }[] } };
    services?: Record<string, { image: string; ports: string[] }>;
    env?: Record<string, string>;
    steps: {
      name?: string;
      id?: string;
      uses?: string;
      run?: string;
      shell?: string;
      env?: Record<string, string>;
      with?: Record<string, string>;
    }[];
  };
  const jobs = (parse(workflow) as { jobs: Record<string, Job> }).jobs;

  it('builds and checks the image for a machine without internet too, on the image Docker Hub has, with every CLI it can come with', () => {
    const job = jobs.image!;
    expect(job.strategy.matrix.offline).toEqual([false, true]);
    const step = (name: string) => job.steps.find((s) => s.name === name)!;
    const build = step('Build the image');
    expect(build.env?.OFFLINE).toBe('${{ matrix.offline }}');
    // The offline image built as docker-publish.yml builds it, then the last stage on it, as people do.
    expect(build.run).toContain('node scripts/docker/publish.ts build --flavor offline --load harness-relay:published-offline');
    expect(build.run).toContain('export RELAY_BASE=harness-relay:published-offline RELAY_CLIS=all');
    expect(build.run!.indexOf('export RELAY_BASE')).toBeLessThan(build.run!.indexOf('docker compose --progress plain build'));
    expect(step('Check the image').env?.OFFLINE).toBe("${{ matrix.offline && '--offline' || '' }}");
    expect(workflow).toContain('node scripts/docker/check.ts --no-build $OFFLINE');
    // The other one with the browser tools' Chromium, as people build it for them, which the check checks.
    for (const name of ['Build the image', 'Check the image'])
      expect(step(name).env?.RELAY_PACKAGES).toBe("${{ !matrix.offline && 'chromium' || '' }}");
  });

  it('builds and checks both on x86_64 and on Arm, each on a runner of its own processor', () => {
    const job = jobs.image!;
    expect(job['runs-on']).toBe('${{ matrix.runner }}');
    expect(job.strategy.matrix.arch).toEqual(['x86_64', 'arm64']);
    expect(job.strategy.matrix.include).toEqual([
      { arch: 'x86_64', runner: 'ubuntu-latest' },
      { arch: 'arm64', runner: 'ubuntu-24.04-arm' },
    ]);
  });

  it("runs the Docker Hub workflow's steps against a registry on the runner: built, checked, pushed, compared, published, kept when published again, pointed at, pulled and started", () => {
    const job = jobs.publish!;
    expect(job.services?.registry?.image).toBe('registry:3');
    expect(job.env?.DOCKER_IMAGE).toBe('localhost:5000/harness-relay');
    // Each image, under its version's tag and the tag that follows the newest release (FLAVORS).
    expect((job.strategy.matrix as unknown as { include: Record<string, string>[] }).include).toEqual(
      (['standard', 'offline'] as const).map((flavor) => ({ flavor, suffix: FLAVORS[flavor].suffix, newest: FLAVORS[flavor].newest })),
    );
    expect(job.env?.FLAVOR).toBe('${{ matrix.flavor }}');
    const runs = job.steps.map((s) => s.run ?? '').filter(Boolean);
    const order = [
      'gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name',
      'node scripts/docker/publish.ts build --flavor "$FLAVOR" --platform linux/amd64 --version "$VERSION" --commit "$GITHUB_SHA" --load harness-relay:publish-check',
      'node scripts/docker/publish.ts smoke harness-relay:publish-check --flavor "$FLAVOR"',
      '--push --digest-file "$RUNNER_TEMP/digests/linux-amd64"',
      'node scripts/docker/publish.ts same harness-relay:publish-check --platform linux/amd64 "$RUNNER_TEMP/digests/linux-amd64"',
      'node scripts/docker/publish.ts merge --version "$VERSION" --tags "$DOCKER_IMAGE:$VERSION$SUFFIX" --output made "$RUNNER_TEMP"/digests/*',
      // The digest it gives the Docker Hub workflow's attestation: the one the registry itself gives.
      `test -n "$MADE" && test "$MADE" = "$(docker buildx imagetools inspect "$DOCKER_IMAGE:$VERSION$SUFFIX" --format '{{.Manifest.Digest}}')"`,
      // Published again, asked with another version annotation that a new index would carry: the tag kept
      // as it is, byte for byte, and of the same digests (as Re-run failed jobs has them), the same digest to
      // attest.
      'node scripts/docker/publish.ts merge --version "$VERSION-again" --tags "$DOCKER_IMAGE:$VERSION$SUFFIX" --output again',
      "grep -q 'is published already: kept as it is'",
      'grep -qx "again=$MADE" "$RUNNER_TEMP/again.txt"',
      'test "$before" = "$(docker buildx imagetools inspect --raw "$DOCKER_IMAGE:$VERSION$SUFFIX" | sha256sum)"',
      // Another build of the same, as a new run pushes it: another digest, the tag kept and nothing to attest.
      'node scripts/docker/publish.ts build --flavor "$FLAVOR" --platform linux/amd64 --version "$VERSION" --commit "$GITHUB_SHA" --push --digest-file "$RUNNER_TEMP/other/linux-amd64"',
      'test "$(cat "$RUNNER_TEMP/other/linux-amd64")" != "$(cat "$RUNNER_TEMP/digests/linux-amd64")"',
      'node scripts/docker/publish.ts merge --version "$VERSION" --tags "$DOCKER_IMAGE:$VERSION$SUFFIX" --output other "$RUNNER_TEMP"/other/*',
      'grep -q \'is published already: kept as it is\' "$RUNNER_TEMP/other.txt"',
      'grep -qx \'other=\' "$RUNNER_TEMP/other.txt"',
      'node scripts/docker/publish.ts latest',
      'docker image rm harness-relay:publish-check',
      'node scripts/docker/publish.ts smoke "$DOCKER_IMAGE:$NEWEST" --flavor "$FLAVOR"',
    ].map((text) => runs.findIndex((r) => r.includes(text)));
    expect(
      order.every((at) => at > -1),
      JSON.stringify(order),
    ).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Under bash's -o pipefail, so that an inspect that fails is not two empty hashes alike.
    expect(job.steps.find((s) => s.run?.includes('$VERSION-again'))?.shell).toBe('bash');
    expect(job.steps.find((s) => s.run?.includes('--output other'))?.shell).toBe('bash');
    for (const step of job.steps.filter((s) => s.run?.includes('$MADE'))) expect(step.env?.MADE).toBe('${{ steps.merge.outputs.made }}');
    expect(job.steps.filter((s) => s.run?.includes('$MADE'))).toHaveLength(2);
    expect(job.steps.find((s) => s.run?.includes('--output made'))?.id).toBe('merge');
    // BuildKit in a container, which reaches the runner's registry on its network.
    expect(job.steps.find((s) => s.uses?.startsWith('docker/setup-buildx-action@'))?.with?.['driver-opts']).toBe('network=host');
  });

  it("tries the container's own AppArmor profile before it changes the machine's AppArmor", () => {
    const profileAt = workflow.indexOf('probe harness-relay');
    const sysctlAt = workflow.indexOf('sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0');
    expect(workflow).toContain('sudo install -m 644 docker/harness-relay.apparmor /etc/apparmor.d/harness-relay');
    expect(workflow).toContain('sudo apparmor_parser -r /etc/apparmor.d/harness-relay');
    expect(workflow).toContain('echo "RELAY_APPARMOR=$1" >> "$GITHUB_ENV"');
    // Harness Relay's own sandbox, not bwrap alone: its nested namespace is what Ubuntu refuses.
    expect(workflow).toContain('npx tsx scripts/sandbox-check.ts --only available');
    expect(profileAt).toBeGreaterThan(-1);
    expect(sysctlAt).toBeGreaterThan(profileAt);
  });
});

describe("the container's AppArmor profile", () => {
  const profile = read('docker/harness-relay.apparmor');
  const rules = profile
    .split('\n')
    .filter((l) => !/^\s*#/.test(l))
    .join('\n');

  it('is named as compose.yaml and the docs name it, and lets bubblewrap make its user namespaces', () => {
    expect(rules).toMatch(/^abi <abi\/4\.0>,$/m);
    expect(rules).toMatch(/^profile harness-relay flags=\(unconfined\) \{$/m);
    expect(rules).toMatch(/^\s+userns,$/m);
    // The commands its header gives are the ones the guide gives.
    for (const doc of ['docs/docker.md', 'docs/docker.zh-TW.md']) {
      const guide = read(doc);
      expect(guide, doc).toContain('sudo install -m 644 docker/harness-relay.apparmor /etc/apparmor.d/harness-relay');
      expect(guide, doc).toContain('sudo apparmor_parser -r /etc/apparmor.d/harness-relay');
      expect(guide, doc).toContain('RELAY_APPARMOR=harness-relay');
    }
    expect(profile).toContain('sudo install -m 644 docker/harness-relay.apparmor /etc/apparmor.d/harness-relay');
  });

  it('allows nothing else of its own: no rule but userns, and no capability', () => {
    const body = rules.slice(rules.indexOf('{') + 1, rules.lastIndexOf('}'));
    const lines = body
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    expect(lines).toEqual(['userns,', 'include if exists <local/harness-relay>']);
  });
});

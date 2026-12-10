import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { containerIds, cookieOf, sandboxSummary, signInFrom } from '../scripts/docker-check';
import { DEFAULT_PORT } from '../src/server/ports';
import { hostTmpRefusal } from '../src/server/relaySandbox';
import { loginLines, signInLink } from '../src/server/signin';

// The Docker image (Dockerfile, compose.yaml, .dockerignore, docker/entrypoint.sh; docs/docker.md),
// as written: what the Docker workflow (.github/workflows/docker.yml) builds and runs for real with
// scripts/docker-check.ts, here checked offline against the server it packs.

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
/** The stage that runs: from the last FROM on. */
const final = dockerfile.slice(dockerfile.findLastIndex((i) => i.op === 'FROM'));
/** `ENV a=b c=d` as an object (values without spaces, as ours are). */
const envOf = (stage: { op: string; args: string }[]) =>
  Object.fromEntries(
    stage
      .filter((i) => i.op === 'ENV')
      .flatMap((i) => i.args.split(/\s+/))
      .map((pair) => pair.split('=') as [string, string]),
  );
const imageEnv = envOf(final);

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

  it("builds with the user's ids, never root's, as the Dockerfile's defaults", () => {
    expect(relay.build.context).toBe('.');
    expect(interpolate(relay.build.args.RELAY_UID!)).toBe('1000');
    expect(interpolate(relay.build.args.RELAY_GID!)).toBe('1000');
    expect(interpolate(relay.build.args.RELAY_UID!, { RELAY_UID: '501' })).toBe('501');
    // Debian packages of the user's choice (chromium for the browser tools), none by default.
    expect(interpolate(relay.build.args.RELAY_APT_PACKAGES!)).toBe('');
    expect(interpolate(relay.build.args.RELAY_APT_PACKAGES!, { RELAY_APT_PACKAGES: 'chromium' })).toBe('chromium');
    const args = Object.fromEntries(dockerfile.filter((i) => i.op === 'ARG').map((i) => i.args.split('=') as [string, string]));
    expect(args.RELAY_UID).toBe('1000');
    expect(args.RELAY_GID).toBe('1000');
    expect(args.RELAY_APT_PACKAGES).toBe('""');
    expect(interpolate(relay.image)).toBe('harness-relay:local');
    expect(relay.restart).toBe('unless-stopped');
  });

  it('waits longer than the server takes to stop its agents and close its database', () => {
    // The server's shutdown exits by itself after 10 seconds (src/server/index.ts).
    expect(read('src/server/index.ts')).toMatch(/\}, 10_000\)\.unref\(\);/);
    expect(Number(/^(\d+)s$/.exec(relay.stop_grace_period)?.[1])).toBeGreaterThan(10);
  });
});

describe('Dockerfile', () => {
  it('builds on the Node.js major package.json supports, in every stage', () => {
    const major = /(\d+)/.exec(pkg.engines.node)![1];
    expect(dockerfile.find((i) => i.op === 'ARG' && i.args.startsWith('NODE_VERSION='))?.args).toBe(`NODE_VERSION=${major}`);
    const froms = dockerfile.filter((i) => i.op === 'FROM');
    expect(froms).toHaveLength(3);
    for (const from of froms) expect(from.args).toMatch(/^node:\$\{NODE_VERSION\}-bookworm\b/);
  });

  it('runs as its own user, never root, with the server on every address of the container and its data in /data', () => {
    expect(final.filter((i) => i.op === 'USER').map((i) => i.args)).toEqual(['node']);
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
    expect(final.find((i) => i.op === 'EXPOSE')?.args).toBe(String(DEFAULT_PORT));
  });

  it('installs what the sandboxes need on Linux, as the dev container does, and tini', () => {
    const install = final.find((i) => i.op === 'RUN' && i.args.includes('apt-get install'))!.args;
    const devcontainer = /apt-get install -y --no-install-recommends ([^\n]+)/
      .exec(read('.devcontainer/setup.sh'))![1]!
      .trim()
      .split(/\s+/);
    expect(devcontainer).toEqual(expect.arrayContaining(['bubblewrap', 'socat', 'ripgrep', 'slirp4netns']));
    for (const p of [...devcontainer, 'tini', '$RELAY_APT_PACKAGES']) expect(install.split(/\s+/), p).toContain(p);
  });

  it("keeps bubblewrap off the path an Ubuntu machine's own profile for bwrap attaches to", () => {
    const install = final.find((i) => i.op === 'RUN' && i.args.includes('apt-get install'))!.args;
    expect(install).toContain('mv /usr/bin/bwrap /usr/local/bin/bwrap');
    // A program that runs /usr/bin/bwrap runs the moved one: AppArmor matches the path a link leads to.
    expect(install).toContain('ln -s /usr/local/bin/bwrap /usr/bin/bwrap');
  });

  it('starts the server as npm start does, behind tini and the entrypoint, and checks its health on a route that needs no sign-in', () => {
    expect(JSON.parse(final.find((i) => i.op === 'ENTRYPOINT')!.args)).toEqual(['/usr/bin/tini', '--', '/usr/local/bin/relay-entrypoint']);
    expect(final.find((i) => i.op === 'COPY' && i.args.includes('docker/entrypoint.sh'))?.args).toBe(
      '--chmod=0755 docker/entrypoint.sh /usr/local/bin/relay-entrypoint',
    );
    const cmd = JSON.parse(final.find((i) => i.op === 'CMD')!.args) as string[];
    expect(cmd).toEqual(['node', '--import', 'tsx', 'src/server/index.ts']);
    expect(pkg.scripts.start).toBe(`tsx ${cmd.at(-1)}`);
    const health = final.find((i) => i.op === 'HEALTHCHECK')!.args;
    expect(health).toContain('"http://127.0.0.1:${PORT}/api/auth"');
    expect(read('src/server/app.ts')).toMatch(/const OPEN = new Set\(\[[^\]]*'GET \/api\/auth'/);
    expect(final.find((i) => i.op === 'STOPSIGNAL')?.args).toBe('SIGTERM');
  });

  it('copies into the image only what runs, each from the build context, never the whole repository', () => {
    const copies = final.filter((i) => i.op === 'COPY');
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
      expect.arrayContaining(['--from=packages /app/node_modules ./node_modules', '--from=build /app/dist/web ./dist/web']),
    );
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
  /** What the image runs, besides every file of the server: the scripts started in it (docs/docker.md, scripts/docker-check.ts). */
  const ENTRIES = ['scripts/login.ts', 'scripts/sandbox-check.ts'];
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
        } else if (!spec.startsWith('node:') && !builtinModules.includes(spec)) {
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

describe('scripts/docker-check.ts', () => {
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
      'scripts/docker-check.ts',
      '.github/workflows/docker.yml',
    ])
      expect(paths).toContain(path);
    expect(workflow).toContain('RELAY_UID=$(id -u) RELAY_GID=$(id -g) docker compose --progress plain build');
    expect(workflow).toContain('node scripts/docker-check.ts --no-build');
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

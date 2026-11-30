import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { REPO } from '../site/assets/downloads.js';
import { DEFAULT_PORT } from '../src/server/ports';
import { CURL_NEED, LINUX_NEEDS, type LinuxNeed } from '../src/server/sandboxSetup';

// Harness Relay on redu.cloud (deploy/redu/, docs/redu-cloud.md): the files redu's deploy_compose runs,
// kept in step with the dev container, the sandboxes' packages, the release branch and the server.

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const dockerfile = read('deploy/redu/Dockerfile');
const compose = parse(read('deploy/redu/compose.yaml')) as {
  services: Record<
    string,
    { ports?: string[]; environment?: Record<string, string>; volumes?: string[]; security_opt?: string[]; devices?: string[] }
  >;
  volumes?: Record<string, unknown>;
};
const relay = compose.services.relay!;
/** devcontainer.json is JSON with comments, each a line of its own. */
const devcontainer = JSON.parse(read('.devcontainer/devcontainer.json').replace(/^\s*\/\/.*$/gm, '')) as {
  securityOpt: string[];
  runArgs: string[];
};
/** The Dockerfile's instructions, a line continued with `\` joined to it, comments left out. */
const instructions = dockerfile
  .replace(/\\\n/g, ' ')
  .split('\n')
  .map((line) => line.trim())
  .filter((line) => line && !line.startsWith('#'));
/** The `ENV NAME=value` pairs it sets. */
const env = Object.fromEntries(
  instructions
    .filter((line) => line.startsWith('ENV '))
    .flatMap((line) => line.slice(4).trim().split(/\s+/))
    .map((pair) => pair.split('=') as [string, string]),
);
/** redu.md's front matter. */
const recipe = parse(read('deploy/redu/redu.md').split(/^---$/m)[1]!) as {
  redu_schema: number;
  repo: string;
  plan: { tool: string; compose_file: string; service: string; port: number };
  quirks: string[];
};
const aptName = (need: LinuxNeed) => (typeof need.pkg === 'string' ? need.pkg : need.pkg.apt);

describe('Harness Relay on redu.cloud', () => {
  it('runs the container with the options bubblewrap needs, as the dev container does, and no more', () => {
    expect(relay.security_opt).toEqual(devcontainer.securityOpt);
    expect(relay.devices).toEqual(devcontainer.runArgs.map((arg) => arg.replace(/^--device=/, '')));
    expect(relay).not.toHaveProperty('privileged');
    expect(relay).not.toHaveProperty('cap_add');
    expect(relay).not.toHaveProperty('network_mode');
  });

  it("installs every package the sandboxes run on Linux, on Node.js's supported major", () => {
    const apt = instructions.find((line) => line.includes('apt-get install'))!;
    const packages = apt.split(/\s+/);
    // util-linux is one of Debian's essential packages, in every image.
    for (const need of [...LINUX_NEEDS, CURL_NEED].map(aptName).filter((name) => name !== 'util-linux')) {
      expect(packages, need).toContain(need);
    }
    expect(packages).toContain('git');
    const engines = (JSON.parse(read('package.json')) as { engines: { node: string } }).engines.node;
    expect(instructions[0]).toBe(`FROM node:${/\d+/.exec(engines)![0]}-bookworm-slim`);
  });

  it('builds the newest release, as the Codespaces button opens it', () => {
    const branch = /^\s*CODESPACES_BRANCH:\s*(\S+)\s*$/m.exec(read('.github/workflows/release.yml'))![1]!;
    expect(dockerfile).toContain(`git clone --depth 1 --branch ${branch} https://github.com/${REPO}.git .`);
    expect(recipe.repo).toBe(`https://github.com/${REPO}`);
  });

  it("listens on the container's every address on the server's port, as the node user, with a short data folder", () => {
    expect(env).toMatchObject({ HOST: '0.0.0.0', PORT: String(DEFAULT_PORT), RELAY_DATA_DIR: '/data', RELAY_DEFAULT_CWD: '/work' });
    expect(instructions).toContain(`EXPOSE ${DEFAULT_PORT}`);
    expect(instructions.filter((line) => line.startsWith('USER ')).at(-1)).toBe('USER node');
    expect(relay.ports).toEqual([`${DEFAULT_PORT}:${DEFAULT_PORT}`]);
    expect(recipe.plan.port).toBe(DEFAULT_PORT);
  });

  it('keeps the data, the working folder and the sign-ins in named volumes', () => {
    const mounts = Object.fromEntries(
      (relay.volumes ?? []).map((v) => v.split(':') as [string, string]).map(([name, path]) => [path, name]),
    );
    for (const path of [env.RELAY_DATA_DIR!, env.RELAY_DEFAULT_CWD!, '/home/node']) {
      expect(mounts[path], path).toBeDefined();
      expect(compose.volumes, path).toHaveProperty(mounts[path]!);
    }
  });

  it('takes the public name only from the deploy, and refuses to start without one', () => {
    expect(relay.environment).toEqual({ RELAY_ALLOWED_HOSTS: expect.stringMatching(/^\$\{RELAY_PUBLIC_HOST:\?.+\}$/) });
    expect(recipe.quirks.some((q) => q.includes('RELAY_PUBLIC_HOST'))).toBe(true);
  });

  it("is a recipe redu's agents read: deploy_compose, guided, for this folder's compose file and service", () => {
    expect(recipe.redu_schema).toBe(2);
    expect(recipe.plan).toMatchObject({ tool: 'deploy_compose', compose_file: 'compose.yaml', service: 'relay' });
    expect(existsSync(new URL(`../deploy/redu/${recipe.plan.compose_file}`, import.meta.url))).toBe(true);
    expect(compose.services).toHaveProperty(recipe.plan.service);
    expect(recipe.quirks[0]).toMatch(/^GUIDED/);
  });
});

/**
 * Harness Relay's Docker image, built and run as people run it (compose.yaml, docs/docker.md), and
 * checked: it starts healthy, prints a sign-in link that opens as printed, signs a browser in, refuses
 * a request addressed to another name, runs as its own user (not root) without write access to
 * Harness Relay itself, writes the workspace as the owner of the folder mounted there, keeps the sign-in
 * across a restart (the volumes), stops within its grace period, says why when it cannot write its data
 * folder, and, unless --no-sandbox, passes Harness Relay's own sandbox check inside the container
 * (scripts/sandbox-check.ts: what bubblewrap needs, from compose.yaml's options). The Docker workflow
 * (.github/workflows/docker.yml) runs it.
 *
 * Usage (Docker Engine with Compose v2; Linux, or Docker Desktop):
 *   node scripts/docker-check.ts [--no-build] [--no-sandbox] [--keep]
 *     --no-build    use the image built already (RELAY_IMAGE, else harness-relay:check)
 *     --no-sandbox  leave out the sandbox check, for a machine whose containers cannot reach the network
 *     --keep        leave the containers, volumes and workspace folder (their names are printed)
 *
 * It runs its own Compose project (`relay-check-…`) on a free port, with a workspace folder of its own
 * and its own volumes, and removes them at the end. It never reads or changes a `.env` or
 * `compose.override.yaml` of yours. Only Node's own modules and erasable TypeScript: CI runs it with
 * plain `node`, before (and without) npm ci.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** The sign-in link the server prints at start (src/server/signin.ts), and its code. */
export function signInFrom(logs: string): { url: string; port: number; code: string } | undefined {
  const all = [...logs.matchAll(/http:\/\/127\.0\.0\.1:(\d+)\/#code=([0-9A-Z]{4}-[0-9A-Z]{4})/g)];
  const last = all.at(-1);
  return last ? { url: last[0], port: Number(last[1]), code: last[2]! } : undefined;
}

/** The ids the container's user gets: yours, so that what it writes in the workspace is yours, but never root's. */
export function containerIds(uid: number | undefined, gid: number | undefined): { uid: number; gid: number } {
  return uid === undefined || gid === undefined || uid === 0 || gid === 0 ? { uid: 1000, gid: 1000 } : { uid, gid };
}

/** The session cookie a sign-in set (`Set-Cookie`), as a `Cookie` header gives it back. */
export function cookieOf(setCookie: string | string[] | undefined): string {
  return [setCookie ?? []]
    .flat()
    .map((c) => c.split(';')[0]!.trim())
    .filter(Boolean)
    .join('; ');
}

/** What scripts/sandbox-check.ts printed, in short: its count, the checks that failed and what it skipped. */
export function sandboxSummary(output: string): string | undefined {
  const count = [...output.matchAll(/^(\d+)\/(\d+) checks passed.*$/gm)].at(-1)?.[0];
  if (!count) return undefined;
  const lines = output.split('\n');
  const failed = lines.filter((l) => l.startsWith('FAIL'));
  const skipped = lines.filter((l) => l.startsWith('skipped: '));
  return [count, ...failed, ...skipped].join('\n');
}

interface Answer {
  status: number;
  body: string;
  setCookie?: string | string[];
}

/** One HTTP request to 127.0.0.1, with the Host it names (fetch would not send another). */
function http(
  port: number,
  path: string,
  o: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: o.method ?? 'GET',
        headers: { host: o.host ?? `127.0.0.1:${port}`, ...o.headers },
        timeout: 10_000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (body += chunk));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body, setCookie: res.headers['set-cookie'] }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end(o.body);
  });
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('no port'))));
    });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main(argv: string[]): Promise<number> {
  const known = ['--no-build', '--no-sandbox', '--keep'];
  const unknown = argv.filter((a) => !known.includes(a));
  if (unknown.length) {
    console.error(`Unknown option ${unknown.join(', ')}. Usage: node scripts/docker-check.ts [${known.join('] [')}]`);
    return 2;
  }
  const build = !argv.includes('--no-build');
  const sandbox = !argv.includes('--no-sandbox');
  const keep = argv.includes('--keep');

  const root = fileURLToPath(new URL('..', import.meta.url));
  const project = `relay-check-${randomBytes(4).toString('hex')}`;
  const port = await freePort();
  const ids = containerIds(process.getuid?.(), process.getgid?.());
  const workspace = mkdtempSync(join(tmpdir(), 'relay-docker-check-'));
  // Docker on Linux mounts the folder as it is: the container's user writes it as the same ids.
  chmodSync(workspace, 0o755);
  if (process.getuid?.() === 0) spawnSync('chown', [`${ids.uid}:${ids.gid}`, workspace]);
  const emptyEnv = join(workspace, '..', `${project}.env`);
  writeFileSync(emptyEnv, '');
  const image = process.env.RELAY_IMAGE?.trim() || 'harness-relay:check';
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RELAY_IMAGE: image,
    RELAY_PORT: String(port),
    RELAY_WORKSPACE: workspace,
    RELAY_UID: String(ids.uid),
    RELAY_GID: String(ids.gid),
    RELAY_ALLOWED_HOSTS: '',
  };

  const results: { name: string; ok: boolean; note: string }[] = [];
  const check = (name: string, ok: boolean, note = '') => {
    results.push({ name, ok, note });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${note ? `  — ${note}` : ''}`);
    return ok;
  };
  const run = (bin: string, args: string[], timeoutMs = 120_000): SpawnSyncReturns<string> =>
    spawnSync(bin, args, { cwd: root, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  // The repository's compose.yaml alone, with no .env: never a file of the user's.
  const compose = (args: string[], timeoutMs?: number, flags: string[] = []) =>
    run('docker', ['compose', ...flags, '-p', project, '-f', join(root, 'compose.yaml'), '--env-file', emptyEnv, ...args], timeoutMs);
  const exec = (command: string[], timeoutMs?: number) => compose(['exec', '-T', 'relay', ...command], timeoutMs);
  const tail = (r: SpawnSyncReturns<string>) => `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}`.trim().slice(-600);

  const health = async (container: string, withinMs: number): Promise<string> => {
    const until = Date.now() + withinMs;
    let status = '';
    while (Date.now() < until) {
      status = run('docker', ['inspect', '--format', '{{.State.Health.Status}}', container]).stdout.trim();
      if (status === 'healthy' || status === 'unhealthy') return status;
      await sleep(1000);
    }
    return status || 'none';
  };

  console.log(`Project ${project}, image ${image}, port ${port}, workspace ${workspace}, user ${ids.uid}:${ids.gid}`);
  try {
    if (build) {
      const b = compose(['build'], 1_800_000, ['--progress', 'plain']);
      if (!check('the image builds', b.status === 0, b.status === 0 ? image : tail(b))) return 1;
    }
    const up = compose(['up', '-d', '--no-build'], 300_000);
    if (!check('compose starts it', up.status === 0, up.status === 0 ? '' : tail(up))) return 1;
    const container = compose(['ps', '-q', 'relay']).stdout.trim();
    const started = Date.now();
    const status = await health(container, 120_000);
    if (!check('healthy (its HEALTHCHECK)', status === 'healthy', `${status} after ${((Date.now() - started) / 1000).toFixed(0)} s`)) {
      console.log(tail(compose(['logs', 'relay'])));
      return 1;
    }

    const logs = compose(['logs', '--no-log-prefix', 'relay']).stdout;
    const link = signInFrom(logs);
    check('prints a sign-in link on 127.0.0.1 and the published port', link?.port === port, link?.url ?? logs.slice(-300));
    check('no system keyring asked for', !/\[secrets\]/.test(logs));

    const before = await http(port, '/api/auth');
    check('answers on 127.0.0.1, not signed in', before.status === 200 && JSON.parse(before.body).signedIn === false, before.body);
    const foreign = await http(port, '/api/auth', { host: 'relay.example.com' });
    check('refuses a request addressed to another name', foreign.status === 403, `${foreign.status} ${foreign.body}`);

    let cookie = '';
    let key = '';
    if (link) {
      const login = await http(port, '/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: link.code }),
      });
      cookie = cookieOf(login.setCookie);
      key = login.status === 200 ? String(JSON.parse(login.body).key ?? '') : '';
      check('signs a browser in with the printed code', Boolean(key && cookie), `${login.status}`);
    }
    const signedIn = async () => {
      const r = await http(port, '/api/auth', { headers: { cookie, 'x-relay-key': key } });
      return r.status === 200 && JSON.parse(r.body).signedIn === true;
    };
    check('the browser is signed in', await signedIn());

    const login = exec(['npm', 'run', '--silent', 'login']);
    const again = signInFrom(login.stdout);
    check(
      'npm run login prints another link, and no npm run dev one',
      login.status === 0 && again?.port === port && !login.stdout.includes('npm run dev'),
      login.stdout.trim().split('\n').join(' | ') || tail(login),
    );

    const user = exec([
      'sh',
      '-c',
      'id -u; id -g; if [ -w /app ] || [ -w /app/src ]; then echo app-writable; fi; printenv NODE_ENV || true',
    ]);
    const [uid, gid, ...rest] = user.stdout.trim().split('\n');
    check(
      'runs as its own user, with your ids, never root',
      uid === String(ids.uid) && gid === String(ids.gid) && uid !== '0',
      `uid ${uid}, gid ${gid}`,
    );
    check('cannot change Harness Relay itself (/app)', !rest.includes('app-writable'));
    check('NODE_ENV is not set for agents', !rest.some((l) => l.trim()), rest.join(' '));

    const wrote = exec(['sh', '-c', 'echo from-the-container > /workspace/check.txt']);
    const file = join(workspace, 'check.txt');
    const owner = existsSync(file) ? statSync(file).uid : undefined;
    check(
      "writes the workspace, as the folder's owner",
      wrote.status === 0 && existsSync(file) && readFileSync(file, 'utf8').trim() === 'from-the-container' && owner === ids.uid,
      wrote.status === 0 ? `owner ${owner}` : tail(wrote),
    );

    if (sandbox) {
      // In the workspace, where a project's files are, as people run it: on a folder of this computer's,
      // not the container's own layered file system, where a run told the most protected paths takes
      // several times longer to start (20.4 s against 3.3 s, the check's limit 20).
      const sbx = exec(['env', 'SANDBOX_CHECK_DIR=/workspace', 'npx', 'tsx', 'scripts/sandbox-check.ts'], 900_000);
      // It reports on stderr: each check, what it skipped and the count.
      const said = `${sbx.stdout ?? ''}${sbx.stderr ?? ''}`;
      check("Harness Relay's own sandbox works in it (scripts/sandbox-check.ts)", sbx.status === 0, sandboxSummary(said) ?? tail(sbx));
    }

    const restart = compose(['restart', 'relay']);
    const afterRestart = restart.status === 0 ? await health(container, 120_000) : 'failed';
    check('keeps the sign-in across a restart (the data volume)', afterRestart === 'healthy' && (await signedIn()), afterRestart);

    const stopping = Date.now();
    const stop = compose(['stop', 'relay'], 60_000);
    const took = (Date.now() - stopping) / 1000;
    const exit = run('docker', ['inspect', '--format', '{{.State.ExitCode}}', container]).stdout.trim();
    check('stops within its grace period, cleanly', stop.status === 0 && took < 15 && exit === '0', `${took.toFixed(1)} s, exit ${exit}`);

    // Its data folder unwritable (a read-only container): it says why and how to fix it, and stops.
    const readOnly = run('docker', ['run', '--rm', '--read-only', image], 120_000);
    check(
      'says why when it cannot write its data folder',
      readOnly.status === 1 && /\/data is not writable/.test(readOnly.stderr),
      tail(readOnly).split('\n')[0] ?? '',
    );
  } finally {
    if (keep) console.log(`Kept: docker compose -p ${project} …, and ${workspace}`);
    else {
      compose(['down', '-v', '--remove-orphans'], 120_000);
      rmSync(workspace, { recursive: true, force: true });
    }
    rmSync(emptyEnv, { force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

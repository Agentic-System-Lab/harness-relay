/**
 * Harness Relay's Docker image, built and run as people run it (compose.yaml, docs/docker.md), and
 * checked: it starts healthy, prints a sign-in link that opens as printed, signs a browser in, refuses
 * a request addressed to another name, runs as its own user (not root) without write access to Harness
 * Relay itself, writes the workspace as the owner of the folder mounted there, keeps the sign-in across
 * a restart (the volumes), stops within its grace period, says why when it cannot write its data
 * folder, and, unless --no-sandbox, passes Harness Relay's own sandbox check inside the container
 * (scripts/sandbox-check.ts: what bubblewrap needs, from compose.yaml's options). Built with the
 * browser tools' Chromium (RELAY_PACKAGES=chromium, as it builds the image, or as RELAY_PACKAGES names
 * it with --no-build, or as the image has it), it checks that Chromium too: the version
 * scripts/docker/browser.ts installs, on the PATH, and the browser tools' own code opening a page with
 * it, following a link, taking a screenshot and, unless --no-sandbox, opening a page of the internet.
 * The Docker workflow (.github/workflows/docker.yml) runs it.
 *
 * With --offline, the image that comes with the agent CLIs (RELAY_CLIS=all; docs/docker.md, "Without
 * internet"), built as people build it there: on Harness Relay's image as Docker Hub has it (the
 * Dockerfile's `relay` stage, built first as scripts/docker/publish.ts builds it for Docker Hub, with
 * Node's own ids), named as RELAY_BASE, with every CLI and the given ids added by the last stage. Run
 * as a machine without internet runs it: on a network of its own that reaches nothing else
 * (`internal`), with a model server beside it on that network (the scripted model of
 * scripts/cli-check/model.ts, in a container of the same image), and its port reached through a door of
 * its own (socat, in another). It checks, besides the above, that the container reaches nothing on the
 * internet, that it comes with the CLIs, that it adopts an open agent as the lead member, which answers
 * there read-only, and that each of them answers a turn on the model server, as a member of a chat of
 * its own. The sandbox check needs the internet, so it is left out.
 *
 * Usage (Docker Engine with Compose v2.24.4 or later; Linux, or Docker Desktop):
 *   node scripts/docker/check.ts [--no-build] [--no-sandbox] [--offline] [--keep]
 *     --no-build    use the image built already (RELAY_IMAGE, else harness-relay:check); its Chromium
 *                   checked when RELAY_PACKAGES names it or the image has it
 *     --no-sandbox  leave out the sandbox check, for a machine whose containers cannot reach the network
 *     --offline     as a machine without internet runs it, with the CLIs the image comes with (above)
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

/**
 * The CLIs an image can come with (scripts/docker/clis.ts's `IMAGE_CLIS`, which test/docker.test.ts
 * holds equal): each one's program is named as the CLI is.
 */
export const OFFLINE_CLIS = ['claude', 'codex', 'copilot', 'opencode', 'goose', 'cline', 'openhands', 'pi'] as const;
/**
 * Those of them that are open agents (`OPEN_PROVIDERS`, held equal by test/docker.test.ts): on the
 * model server alone they are ready, where Claude Code, Codex and Copilot count as not signed in, so
 * the lead member a fresh installation adopts there is one of them.
 */
export const OFFLINE_OPEN_CLIS = ['opencode', 'goose', 'cline', 'openhands', 'pi'] as const;

/**
 * The CLIs the offline check expects in the image: every one when it builds it (`RELAY_CLIS=all`),
 * else those `RELAY_CLIS` names (`all`, or names apart, as scripts/docker/clis.ts reads them), else
 * those the image has.
 */
export function expectedClis(build: boolean, named: string | undefined, listed: readonly string[]): string[] {
  const words = (named ?? '')
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (build || words.includes('all')) return [...OFFLINE_CLIS];
  if (words.length) return OFFLINE_CLIS.filter((c) => words.includes(c));
  return listed.filter((c) => (OFFLINE_CLIS as readonly string[]).includes(c));
}

/** The permission each CLI's turn of the offline check runs with: read-only, so that its sandbox runs
 * in the container too, but for OpenCode, which runs on Linux only with full access (docs/open-agents.md,
 * "OpenCode"); the check's workspace is a scratch folder of its own. */
export function offlinePermission(cli: string): 'read-only' | 'full' {
  return cli === 'opencode' ? 'full' : 'read-only';
}

/** The port the offline check's model server listens on, in its container. */
export const MODEL_PORT = 8000;
/** The model it serves (scripts/cli-check/model.ts's `MODEL`), and the id of its endpoint in Settings. */
export const MODEL_ID = 'cli-check-model';
export const ENDPOINT_ID = 'stand-in';

/**
 * The Compose file the offline check adds to compose.yaml: Harness Relay on a network that reaches
 * nothing else (no port of its own), the scripted model on that network, and a door (socat) on it and
 * on another, which publishes Harness Relay's port on 127.0.0.1 as compose.yaml does. The lead
 * member's work in the background (chat titles, long-term memory, suggestions) is off, so that the
 * check's chats are the only runs: before a lead member is adopted it is Claude Code on its maker's
 * model, which no machine without internet reaches.
 */
export function offlineCompose(port: number): string {
  const image = '${RELAY_IMAGE:-harness-relay:local}';
  return [
    // compose.computer.yaml's desktop, on the same network, reaching nothing else either.
    'services:',
    '  computer:',
    '    networks: [offline]',
    '  relay:',
    '    ports: !reset []',
    '    networks: [offline]',
    '    environment:',
    "      RELAY_SUGGESTIONS: 'off'",
    "      RELAY_LONG_TERM_MEMORY: 'off'",
    "      RELAY_CHAT_TITLES: 'off'",
    '  model:',
    `    image: ${image}`,
    '    init: true',
    `    entrypoint: [node, --import, tsx, scripts/docker/check.ts, --serve-model, '${MODEL_PORT}']`,
    '    healthcheck: { disable: true }',
    '    networks: [offline]',
    '  door:',
    `    image: ${image}`,
    '    init: true',
    `    entrypoint: [socat, 'TCP-LISTEN:${port},fork,reuseaddr', 'TCP:relay:${port}']`,
    '    healthcheck: { disable: true }',
    `    ports: ['127.0.0.1:${port}:${port}']`,
    '    networks: [offline, outside]',
    'networks:',
    '  offline:',
    '    internal: true',
    '  outside: {}',
    '',
  ].join('\n');
}

/** The text of a chat's last reply by a member, how it ended, and its error. */
export function lastReply(conv: {
  messages?: { author?: { kind?: string }; status?: string; error?: string; parts?: { type?: string; text?: string }[] }[];
}): { status: string; text: string; error?: string } | undefined {
  const m = (conv.messages ?? []).filter((x) => x.author?.kind === 'agent').at(-1);
  if (!m) return undefined;
  const text = (m.parts ?? []).flatMap((p) => (p.type === 'text' && p.text ? [p.text] : [])).join('');
  return { status: m.status ?? '', text, ...(m.error ? { error: m.error } : {}) };
}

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

/** The voice models the offline image comes with: every one Settings offers (`VOICE_MODELS`, held equal by test/docker.test.ts). */
export const OFFLINE_VOICE_MODELS = ['small', 'large-v3-turbo-q5_0', 'distil-large-v3.5'] as const;

/** Where the offline image keeps them, and Cua's program (the Dockerfile's `offline` stage). */
export const OFFLINE_VOICE_DIR = '/opt/relay-voice';
export const OFFLINE_CUA = '/usr/local/bin/cua';

/** `seconds` of silence as voice input records it (16-bit PCM, mono, 16 kHz WAV), for a transcription. */
export function silentWav(seconds: number): Buffer {
  const rate = 16_000;
  const data = Math.round(seconds * rate) * 2;
  const wav = Buffer.alloc(44 + data);
  wav.write('RIFF', 0, 'ascii');
  wav.writeUInt32LE(36 + data, 4);
  wav.write('WAVE', 8, 'ascii');
  wav.write('fmt ', 12, 'ascii');
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36, 'ascii');
  wav.writeUInt32LE(data, 40);
  return wav;
}

/** A signed-in browser's request to Harness Relay's API, as the page sends it: its answer's JSON, or an error with its status. */
export type Api = (path: string, body?: unknown, method?: string, timeoutMs?: number) => Promise<any>;

/** The API for the browser `cookie` and `key` signed in, at `port` of 127.0.0.1, addressed to `host` (that port's, by default). */
export function apiOf(port: number, cookie: string, key: string, host = `127.0.0.1:${port}`): Api {
  return async (path, body, method = body === undefined ? 'GET' : 'POST', timeoutMs) => {
    const r = await http(port, path, {
      method,
      host,
      headers: {
        cookie,
        'x-relay-key': key,
        'x-relay-lang': 'en',
        origin: `http://${host}`,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      ...(timeoutMs ? { timeoutMs } : {}),
    });
    if (r.status < 200 || r.status >= 300)
      throw Object.assign(new Error(`${method} ${path}: ${r.status} ${r.body.slice(0, 300)}`), { status: r.status });
    return r.body ? JSON.parse(r.body) : undefined;
  };
}

/** Signs a browser in with a sign-in link's code: its cookie and key, or why not. */
export async function signIn(port: number, code: string, host = `127.0.0.1:${port}`): Promise<{ cookie: string; key: string } | Error> {
  const login = await http(port, '/api/auth/login', {
    method: 'POST',
    host,
    headers: { 'content-type': 'application/json', origin: `http://${host}` },
    body: JSON.stringify({ code }),
  });
  const cookie = cookieOf(login.setCookie);
  const key = login.status === 200 ? String(JSON.parse(login.body).key ?? '') : '';
  return key && cookie ? { cookie, key } : new Error(`${login.status} ${login.body.slice(0, 200)}`);
}

type Check = (name: string, ok: boolean, note?: string) => boolean;

/**
 * The browser tools' own code (src/server/browser/) on the Chromium the image comes with (`chromium` in
 * RELAY_PACKAGES, scripts/docker/browser.ts), run in the container as its user with `node --import tsx`
 * from a file in the workspace: the browser it finds, a page of its own (a server on 127.0.0.1 in the
 * container), a link followed, a screenshot, and with --internet a page of the internet, each through the
 * browser's own proxy. One JSON line: what it found, and each step's result.
 */
export const BROWSER_CHECK = `import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserService } from '/app/src/server/browser/session.ts';
import { findBrowser } from '/app/src/server/browser/find.ts';
import { browserTools } from '/app/src/server/browser/tools.ts';

const out = { found: findBrowser() ?? null, steps: {} };
const root = mkdtempSync(join(tmpdir(), 'relay-browser-check-'));
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  if (req.url === '/next') return res.end('<title>Next</title><h1>第二頁</h1>');
  res.end('<title>Start</title><h1>Harness Relay</h1><a href="/next">Next page</a>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const browser = new BrowserService({ dataDir: join(root, 'data'), executable: () => out.found ?? undefined, relayPorts: () => [9], idleMs: 60000 });
const ctx = {
  convId: 'check', agentId: 'a', agentName: 'Ada', messageId: 'm', cwd: root, permission: 'edit', unattended: false,
  lang: 'en', ask: async () => ({ allow: true }), signal: new AbortController().signal,
};
const step = async (name, run) => {
  const started = Date.now();
  try {
    out.steps[name] = { ok: true, note: \`\${await run()}, \${Date.now() - started} ms\` };
  } catch (err) {
    out.steps[name] = { ok: false, note: String(err && err.message ? err.message : err).slice(0, 400) };
  }
};
const titled = (page, title) => {
  if (page.title !== title) throw new Error(\`its title is \${JSON.stringify(page.title)}, not \${title}\`);
  return page.title;
};
try {
  if (out.found) {
    await step('page', async () => titled(await browser.open(ctx, \`http://127.0.0.1:\${port}/\`), 'Start'));
    await step('link', async () => titled(await browser.click(ctx, 1), 'Next'));
    await step('screenshot', async () => {
      const tool = browserTools(browser).find((t) => t.name === 'browser_screenshot');
      const shot = await tool.run({}, ctx);
      const image = shot && shot.images && shot.images[0];
      if (!image || image.mimeType !== 'image/png' || !image.data) throw new Error('no PNG image');
      return \`a PNG of \${Math.round((image.data.length * 3) / 4 / 1024)} KB\`;
    });
    if (process.argv.includes('--internet'))
      await step('internet', async () => titled(await browser.open(ctx, 'https://example.com/'), 'Example Domain'));
  }
} finally {
  // Chromium gone before its profile is removed: it writes there while it shuts down.
  await browser.close('check').catch(() => undefined);
  browser.closeAll();
  server.close();
}
console.log(JSON.stringify(out));
try {
  rmSync(root, { recursive: true, force: true, maxRetries: 3 });
} catch {
  // A scratch folder in the container's /tmp, which goes with it.
}
`;

export interface BrowserCheckResult {
  found: string | null;
  steps: Record<string, { ok: boolean; note: string }>;
}

/** The last line of the browser check's output, read; undefined when it printed none. */
export function browserCheckResult(stdout: string): BrowserCheckResult | undefined {
  const line = stdout.trim().split('\n').pop();
  try {
    const r = JSON.parse(line ?? '') as BrowserCheckResult;
    return typeof r === 'object' && r && 'steps' in r ? r : undefined;
  } catch {
    return undefined;
  }
}

/** Whether RELAY_PACKAGES (or its name before) names the browser tools' Chromium. */
export function namesChromium(env: NodeJS.ProcessEnv): boolean {
  return `${env.RELAY_PACKAGES ?? ''} ${env.RELAY_APT_PACKAGES ?? ''}`.split(/\s+/).includes('chromium');
}

/** Reads the pinned Chromium version that `scripts/docker/browser.ts` installs (from `src/server/browser/release.ts`). */
export function pinnedBrowserVersion(root: string): string {
  return /version: '([^']+)'/.exec(readFileSync(join(root, 'src', 'server', 'browser', 'release.ts'), 'utf8'))?.[1] ?? '?';
}

/**
 * The image's Chromium (RELAY_PACKAGES=chromium): on the PATH, the version scripts/docker/browser.ts
 * installs, and the browser tools' own (BROWSER_CHECK) opening pages with it.
 */
async function checkBrowser(
  check: Check,
  exec: (command: string[], timeoutMs?: number) => SpawnSyncReturns<string>,
  root: string,
  workspace: string,
  internet: boolean,
): Promise<void> {
  const version = pinnedBrowserVersion(root);
  const said = exec(['sh', '-c', 'chromium --version && readlink -f "$(command -v chromium)"']);
  const [line, target] = said.stdout.trim().split('\n');
  check(
    `comes with the browser tools' Chromium (RELAY_PACKAGES=chromium), ${version}, on the PATH`,
    said.status === 0 && Boolean(line?.trim().endsWith(` ${version}`)) && target === '/opt/relay-browser/chrome',
    said.status === 0 ? `${line?.trim()} → ${target}` : `${said.stdout}${said.stderr}`.trim().slice(-300),
  );
  const file = join(workspace, '.relay-browser-check.mjs');
  writeFileSync(file, BROWSER_CHECK);
  try {
    const r = exec(['node', '--import', 'tsx', '/workspace/.relay-browser-check.mjs', ...(internet ? ['--internet'] : [])], 300_000);
    const result = browserCheckResult(r.stdout);
    const failed = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim().slice(-400);
    check('the browser tools find it', result?.found === '/usr/bin/chromium', result ? String(result.found) : failed);
    const steps = (names: string[]) => names.map((n) => result?.steps[n]);
    const local = steps(['page', 'link', 'screenshot']);
    check(
      'the browser tools open a page with it, follow a link and take a screenshot',
      local.every((s) => s?.ok),
      result ? local.map((s, i) => `${['page', 'link', 'screenshot'][i]}: ${s?.note ?? 'not run'}`).join('; ') : failed,
    );
    if (internet) {
      const [web] = steps(['internet']);
      check('the browser tools open a page of the internet with it, through their proxy', Boolean(web?.ok), web?.note ?? failed);
    }
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * What the offline image comes with, as Harness Relay in it sees it (its own API): voice input's engine,
 * its three models and speaker separation, provided (nothing offered to download or remove, an install
 * refused), a recording transcribed with them as the user the container runs as; Cua's program at the
 * version Settings installs; and both folders read-only for that user.
 */
export async function checkOfflineImage(api: Api, check: Check, exec: (command: string[]) => SpawnSyncReturns<string>): Promise<void> {
  try {
    const voice = await api('/api/voice');
    const missing = OFFLINE_VOICE_MODELS.filter(
      (m) => !voice.models?.find((x: { id: string; downloaded?: boolean }) => x.id === m)?.downloaded,
    );
    check(
      "comes with voice input's engine, its three models and speaker separation, provided (RELAY_VOICE_PROVIDED)",
      voice.provided === true &&
        voice.dir === OFFLINE_VOICE_DIR &&
        voice.engine?.installed === true &&
        !missing.length &&
        voice.diarization?.installed === true &&
        voice.diarization?.provided === true,
      `engine ${voice.engine?.installed ? voice.engine.path : 'missing'}, models ${missing.length ? `missing ${missing.join(', ')}` : 'all'}, speaker separation ${voice.diarization?.installed ? 'there' : 'missing'}`,
    );
  } catch (err) {
    check(
      "comes with voice input's engine, its three models and speaker separation, provided (RELAY_VOICE_PROVIDED)",
      false,
      (err as Error).message,
    );
  }
  try {
    const started = Date.now();
    const r = await api('/api/voice/transcribe', { audio: silentWav(2).toString('base64') }, 'POST', 180_000);
    check(
      'transcribes a recording with them',
      typeof r?.text === 'string',
      `${((Date.now() - started) / 1000).toFixed(0)} s: "${String(r?.text).slice(0, 80)}"`,
    );
  } catch (err) {
    check('transcribes a recording with them', false, (err as Error).message);
  }
  const refused = await api('/api/voice/install', { model: 'small' }).then(
    () => 'installed',
    (err: Error & { status?: number }) => (err.status === 409 ? 'refused' : err.message),
  );
  check('offers no download of its own over them (an install refused)', refused === 'refused', refused);
  try {
    const computer = await api('/api/computer');
    check(
      'comes with Cua for the computer tools, at the version Settings installs',
      computer.cua?.path === OFFLINE_CUA && computer.cua.version === computer.installs,
      computer.cua ? `${computer.cua.version} at ${computer.cua.path}, Settings installs ${computer.installs}` : 'none found',
    );
  } catch (err) {
    check('comes with Cua for the computer tools, at the version Settings installs', false, (err as Error).message);
  }
  const ro = exec([
    'sh',
    '-c',
    `for d in ${OFFLINE_VOICE_DIR} /opt/relay-cua; do if [ -w "$d" ] || touch "$d/x" 2>/dev/null; then echo "$d writable"; fi; done; find ${OFFLINE_VOICE_DIR} /opt/relay-cua -writable | head -3`,
  ]);
  check('keeps them read-only for the user it runs as', ro.status === 0 && !ro.stdout.trim(), ro.stdout.trim() || ro.stderr.trim());
}

/** The first frame of the chat's computer that its panel's stream sends (`GET …/computer/screen`), or why none came. */
export function firstFrame(
  port: number,
  path: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ width: number; height: number } | Error> {
  return new Promise((resolve) => {
    let seen = '';
    const req = request({ host: '127.0.0.1', port, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        seen = (seen + chunk).slice(-4_000_000);
        for (const line of seen.split('\n')) {
          if (!line.startsWith('data: ')) continue;
          try {
            const e = JSON.parse(line.slice(6)) as { type?: string; width?: number; height?: number };
            if (e.type === 'frame' && e.width && e.height) {
              clearTimeout(timer);
              req.destroy();
              resolve({ width: e.width, height: e.height });
              return;
            }
          } catch {
            // A line not complete yet.
          }
        }
      });
      res.on('end', () => resolve(new Error(`the stream ended (${res.statusCode})`)));
    });
    const timer = setTimeout(() => {
      req.destroy();
      resolve(new Error(`no frame in ${timeoutMs / 1000} s`));
    }, timeoutMs);
    req.on('error', (err) => resolve(err));
    req.end();
  });
}

export interface Answer {
  status: number;
  body: string;
  setCookie?: string | string[];
}

/** One HTTP request to 127.0.0.1, with the Host it names (fetch would not send another). */
export function http(
  port: number,
  path: string,
  o: { method?: string; host?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: o.method ?? 'GET',
        headers: { host: o.host ?? `127.0.0.1:${port}`, ...o.headers },
        timeout: o.timeoutMs ?? 10_000,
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

/** The offline check's model server, in its container: the scripted model, every address, until stopped. */
async function serveModel(port: number): Promise<number> {
  const { startModel } = await import('../cli-check/model.ts');
  const model = await startModel({ reply: {} }, { host: '0.0.0.0', port });
  console.log(`[model] ${MODEL_ID} at ${model.url}`);
  await new Promise(() => undefined);
  return 0;
}

/**
 * The computer beside Harness Relay (compose.computer.yaml: RELAY_COMPUTER, its token in a file), on the
 * offline check's network: a chat connects to it, Settings' check says it answers, its screen comes to
 * the panel, a file goes into it and back, and its token is in no command line and in no environment
 * but the `cua` processes' (the agents' are looked at while they answer: watchTokenPlaces()).
 */
async function checkComputer(
  api: Api,
  check: Check,
  port: number,
  headers: Record<string, string>,
  exec: (command: string[], timeoutMs?: number) => SpawnSyncReturns<string>,
): Promise<void> {
  const tail = (r: SpawnSyncReturns<string>) => `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}`.trim().slice(-400);
  const name = 'connects a chat to the computer beside it (compose.computer.yaml)';
  try {
    // A chat of its own, with no message: the panel's Connect alone.
    const conv = await api('/api/conversations', {
      title: 'Computer',
      agents: [{ id: 'm1', name: 'Ada', provider: 'goose', role: '', model: `${ENDPOINT_ID}/${MODEL_ID}` }],
      settings: { mode: 'roundtable', rounds: 1, permission: 'read-only', approvals: 'deny', cwd: '/workspace' },
    });
    await api(`/api/conversations/${conv.id}/computer`, { action: 'start' });
    const started = Date.now();
    let view = await api(`/api/conversations/${conv.id}/computer`);
    while (Date.now() - started < 180_000 && (view.status === 'starting' || view.status === 'off')) {
      await sleep(2000);
      view = await api(`/api/conversations/${conv.id}/computer`);
    }
    const took = `${((Date.now() - started) / 1000).toFixed(0)} s`;
    if (
      !check(
        name,
        view.status === 'ready' && view.direct === 'computer:3211',
        `${view.status} (${view.direct ?? 'no address'}), ${took}${view.error ? `: ${view.error}` : ''}`,
      )
    )
      return;
    const settings = await api('/api/computer?check=1', undefined, 'GET', 60_000);
    check(
      'Settings says it answers, with no desktop image to download',
      settings.runtime?.ready === true && settings.direct?.address === 'computer:3211' && !settings.image && !settings.computers?.length,
      JSON.stringify({ runtime: settings.runtime, direct: settings.direct }),
    );
    const frame = await firstFrame(port, `/api/conversations/${conv.id}/computer/screen`, headers, 60_000);
    check(
      "its screen comes to the chat's panel",
      !(frame instanceof Error),
      frame instanceof Error ? frame.message : `${frame.width}×${frame.height}`,
    );
    // A file into the computer and back, as computer_upload and computer_download copy one: Cua's own
    // `sb cp` with the computer's direct sandbox, the token in that cua's environment alone, as the server
    // gives it (computer/launch.ts).
    const copy = exec(
      [
        'sh',
        '-c',
        'set -e; d=$(mktemp -d); echo "relay $$" > "$d/in.txt"; ' +
          'CUA_ENV_TOKEN=$(cat /run/secrets/relay_computer_token) cua sb cp "$d/in.txt" direct:computer:3211:/tmp/relay-check.txt; ' +
          'CUA_ENV_TOKEN=$(cat /run/secrets/relay_computer_token) cua sb cp direct:computer:3211:/tmp/relay-check.txt "$d/out.txt"; ' +
          'cmp "$d/in.txt" "$d/out.txt" && echo same; rm -rf "$d"',
      ],
      120_000,
    );
    check("a file goes into it and comes back the same (Cua's sb cp, direct)", copy.stdout.trim().endsWith('same'), tail(copy));
  } catch (err) {
    check(name, false, (err as Error).message);
  }
  // Where the token is in the container's running processes, the computer connected: never in a command
  // line, and in an environment only Cua's (`cua` and what it started), never the server's.
  const places = tokenPlaces(exec);
  check(
    "its token is in no process's command line, and in the environment of Cua's processes alone",
    'read' in places && tokenKept(places) && places.cua > 0,
    JSON.stringify(places),
  );
}

/** Where the computer's token is in the container's processes at one moment: TOKEN_PLACES's answer. */
type TokenPlaces = {
  read: number;
  server: boolean;
  cua: number;
  agents: number;
  args: string[];
  env: string[];
  /** Processes that keep themselves unreadable (not dumpable: the sandbox's seccomp helper), by command. */
  selfKept: string[];
  unread: string[];
};

function tokenPlaces(exec: (command: string[], timeoutMs?: number) => SpawnSyncReturns<string>): TokenPlaces | { error: string } {
  const where = exec(['node', '-e', TOKEN_PLACES], 30_000);
  try {
    return JSON.parse(where.stdout.trim().split('\n').at(-1) ?? '') as TokenPlaces;
  } catch {
    return { error: `${where.stdout ?? ''}${where.stderr ?? ''}${where.error ? String(where.error) : ''}`.trim().slice(-400) };
  }
}

/** Every process read, the server's environment without the token, and no other place for it but Cua's. */
const tokenKept = (p: TokenPlaces) => p.read > 0 && p.server && !p.args.length && !p.env.length && !p.unread.length;

/**
 * Looks at where the token is again and again until `until` settles (the CLIs answering their turns, the
 * computer connected): their processes, in Harness Relay's own sandbox or not, may not have it either.
 * Passes only when every look kept it and at least one saw an agent's process.
 */
async function watchTokenPlaces(
  check: Check,
  exec: (command: string[], timeoutMs?: number) => SpawnSyncReturns<string>,
  until: Promise<unknown>,
): Promise<void> {
  let settled = false;
  void until.finally(() => (settled = true));
  const looks: (TokenPlaces | { error: string })[] = [];
  do {
    looks.push(tokenPlaces(exec));
    await Promise.race([until, sleep(1000)]).catch(() => undefined);
  } while (!settled);
  const bad = looks.find((p) => !('read' in p) || !tokenKept(p));
  const agents = Math.max(0, ...looks.map((p) => ('agents' in p ? p.agents : 0)));
  const selfKept = [...new Set(looks.flatMap((p) => ('selfKept' in p ? p.selfKept : [])))];
  check(
    "its token is in no agent's environment while the CLIs answer",
    !bad && agents > 0,
    bad
      ? JSON.stringify(bad)
      : `${looks.length} looks, up to ${agents} of the agents' processes at once` +
          (selfKept.length ? `; not dumpable, so not read: ${selfKept.join(', ')}` : ''),
  );
}

/**
 * Run in the container as its user: which processes have the computer's token (read from its file here,
 * never given on a command line) in their command line or environment. `cua` processes, and theirs, may
 * have it in their environment; any other process, the server and its agents included, may not. A
 * process it cannot read is named (one that ended meanwhile is not), apart from one that keeps itself
 * unreadable. Prints one line of JSON.
 */
const TOKEN_PLACES = `
const fs = require('node:fs');
const token = fs.readFileSync('/run/secrets/relay_computer_token', 'utf8').trim();
const procs = new Map();
const unread = [];
const selfKept = [];
const gone = (err) => err.code === 'ENOENT' || err.code === 'ESRCH';
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const read = (pid, file) => fs.readFileSync('/proc/' + pid + '/' + file, 'utf8');
for (const pid of fs.readdirSync('/proc').filter((p) => /^\\d+$/.test(p) && p !== String(process.pid))) {
  // A process can be unreadable for a moment (starting a program, or ending): read again a few times.
  for (let tries = 1; ; tries++) {
    try {
      const cmd = read(pid, 'cmdline').split('\\0').filter(Boolean);
      const env = read(pid, 'environ');
      const ppid = read(pid, 'stat').split(') ').at(-1).split(' ')[1];
      procs.set(pid, { cmd, env, ppid });
      break;
    } catch (err) {
      if (gone(err)) break;
      if (tries < 6) {
        nap(50);
        continue;
      }
      // A process that is not dumpable (PR_SET_DUMPABLE 0: sandbox-runtime's apply-seccomp, in Harness
      // Relay's own sandbox, until it starts the command it wraps) has the files in its /proc folder given
      // to root while it runs as another user: no process of the container's user reads its environment.
      // Named by its command (its name when it has none); any other process that cannot be read fails the
      // check, and one that ended meanwhile is left out.
      let cmd = '';
      let own = false;
      try {
        cmd = read(pid, 'cmdline').split('\\0').filter(Boolean).join(' ').slice(0, 80) || '[' + read(pid, 'comm').trim() + ']';
        const uid = Number(/^Uid:\\s+(\\d+)/m.exec(read(pid, 'status'))[1]);
        own = err.code === 'EACCES' && fs.statSync('/proc/' + pid + '/environ').uid === 0 && uid !== 0;
      } catch (again) {
        if (gone(again)) break;
      }
      if (own) selfKept.push(cmd);
      else unread.push(pid + ' ' + err.code + ' ' + cmd);
      break;
    }
  }
}
const above = (pid, test) => { for (let p = procs.get(pid), hops = 0; p && hops < 64; p = procs.get(p.ppid), hops++) if (test(p)) return true; return false; };
const isCua = (p) => p.cmd.some((a) => /(^|\\/)cua$/.test(a));
const isServer = (p) => p.cmd.some((a) => /server\\/index\\.ts$/.test(a));
const out = { read: procs.size, server: false, cua: 0, agents: 0, args: [], env: [], selfKept, unread };
for (const [pid, p] of procs) {
  if (isServer(p)) out.server = !p.env.includes(token);
  else if (above(p.ppid, isServer) && !above(pid, isCua)) out.agents++;
  if (p.cmd.some((a) => a.includes(token))) out.args.push(p.cmd[0]);
  if (p.env.includes(token)) above(pid, isCua) ? out.cua++ : out.env.push(p.cmd.join(' ').slice(0, 80));
}
console.log(JSON.stringify(out));
`;

async function main(argv: string[]): Promise<number> {
  if (argv[0] === '--serve-model') return serveModel(Number(argv[1] ?? MODEL_PORT));
  const known = ['--no-build', '--no-sandbox', '--offline', '--keep'];
  const unknown = argv.filter((a) => !known.includes(a));
  if (unknown.length) {
    console.error(`Unknown option ${unknown.join(', ')}. Usage: node scripts/docker/check.ts [${known.join('] [')}]`);
    return 2;
  }
  const build = !argv.includes('--no-build');
  const offline = argv.includes('--offline');
  // It needs the internet (docs/docker.md, "Tested").
  const sandbox = !argv.includes('--no-sandbox') && !offline;
  const keep = argv.includes('--keep');

  const root = fileURLToPath(new URL('../..', import.meta.url));
  const project = `relay-check-${randomBytes(4).toString('hex')}`;
  const port = await freePort();
  const ids = containerIds(process.getuid?.(), process.getgid?.());
  const workspace = mkdtempSync(join(tmpdir(), 'relay-docker-check-'));
  // Docker on Linux mounts the folder as it is: the container's user writes it as the same ids.
  chmodSync(workspace, 0o755);
  if (process.getuid?.() === 0) spawnSync('chown', [`${ids.uid}:${ids.gid}`, workspace]);
  const emptyEnv = join(workspace, '..', `${project}.env`);
  // In place of .env: nothing but, for the offline check, the computer's token (compose.computer.yaml's
  // secret, as people give it in .env).
  writeFileSync(emptyEnv, offline ? `RELAY_COMPUTER_TOKEN=${randomBytes(32).toString('hex')}\n` : '');
  const image = process.env.RELAY_IMAGE?.trim() || 'harness-relay:check';
  // The offline image Docker Hub has, which the image for a machine without internet is built on, as RELAY_BASE.
  const base = `${image.replace(/:[\w][\w.-]*$/, '')}:published-offline`;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RELAY_IMAGE: image,
    RELAY_PORT: String(port),
    RELAY_WORKSPACE: workspace,
    RELAY_UID: String(ids.uid),
    RELAY_GID: String(ids.gid),
    RELAY_ALLOWED_HOSTS: '',
    // The CLIs the image comes with: none, or for the offline check every one it can, on the offline
    // image Docker Hub has; else built from this checkout.
    RELAY_CLIS: offline ? 'all' : '',
    RELAY_BASE: offline ? base : '',
    // The browser tools' Chromium, in the image built here (but the offline one, which Docker Hub has without it).
    RELAY_PACKAGES: offline ? '' : 'chromium',
    RELAY_APT_PACKAGES: '',
    // The computer beside Harness Relay (compose.computer.yaml), in the offline check: its token.
    // Its token comes from the env file, as people put it in .env; never one of the environment's own.
    RELAY_COMPUTER_TOKEN: undefined,
  };
  const override = join(workspace, '..', `${project}.offline.yaml`);
  if (offline) writeFileSync(override, offlineCompose(port));

  const results: { name: string; ok: boolean; note: string }[] = [];
  const check = (name: string, ok: boolean, note = '') => {
    results.push({ name, ok, note });
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${note ? `  — ${note}` : ''}`);
    return ok;
  };
  const run = (bin: string, args: string[], timeoutMs = 120_000): SpawnSyncReturns<string> =>
    spawnSync(bin, args, { cwd: root, env, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024 });
  // The repository's compose.yaml alone, with no .env: never a file of the user's.
  const files = ['-f', join(root, 'compose.yaml'), ...(offline ? ['-f', join(root, 'compose.computer.yaml'), '-f', override] : [])];
  const compose = (args: string[], timeoutMs?: number, flags: string[] = []) =>
    run('docker', ['compose', ...flags, '-p', project, ...files, '--env-file', emptyEnv, ...args], timeoutMs);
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

  console.log(
    `Project ${project}, image ${image}, port ${port}, workspace ${workspace}, user ${ids.uid}:${ids.gid}${offline ? ', without internet' : ''}`,
  );
  try {
    if (build && offline) {
      const b = run(
        process.execPath,
        [join(root, 'scripts', 'docker', 'publish.ts'), 'build', '--flavor', 'offline', '--load', base],
        2_400_000,
      );
      if (
        !check("the offline image Docker Hub has builds (the Dockerfile's offline stage)", b.status === 0, b.status === 0 ? base : tail(b))
      )
        return 1;
    }
    if (build) {
      const b = compose(['build'], 1_800_000, ['--progress', 'plain']);
      if (!check('the image builds', b.status === 0, b.status === 0 ? image : tail(b))) return 1;
    }
    const up = compose(['up', '-d', '--no-build'], 900_000);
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
      const login = await signIn(port, link.code);
      if (!(login instanceof Error)) ({ cookie, key } = login);
      check('signs a browser in with the printed code', !(login instanceof Error), login instanceof Error ? login.message : '');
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
    // Copilot's sandbox drives iptables without privilege, which only the nf_tables backend allows: on the
    // legacy one, whose lock only root can take, every command it runs is refused.
    const iptables = exec(['sh', '-c', 'iptables -V; ip6tables -V; iptables-restore -V; ip6tables-restore -V']);
    check(
      "Copilot's sandbox can drive its iptables (the nf_tables backend)",
      iptables.status === 0 && iptables.stdout.trim().split('\n').length === 4 && !/legacy/.test(iptables.stdout),
      iptables.stdout.trim().split('\n')[0] ?? iptables.stderr.trim(),
    );

    const wrote = exec(['sh', '-c', 'echo from-the-container > /workspace/check.txt']);
    const file = join(workspace, 'check.txt');
    const owner = existsSync(file) ? statSync(file).uid : undefined;
    check(
      "writes the workspace, as the folder's owner",
      wrote.status === 0 && existsSync(file) && readFileSync(file, 'utf8').trim() === 'from-the-container' && owner === ids.uid,
      wrote.status === 0 ? `owner ${owner}` : tail(wrote),
    );

    if (offline) {
      // Nothing on the internet, by name or by address; the model server, by its name on the network.
      const out = exec([
        'sh',
        '-c',
        'for u in https://registry.npmjs.org/ http://1.1.1.1/; do curl -sS -m 8 -o /dev/null "$u" 2>/dev/null && echo "reached $u"; done; true',
      ]);
      check(
        'reaches nothing on the internet',
        out.status === 0 && !out.stdout.includes('reached'),
        out.stdout.trim() || 'npm and 1.1.1.1 refused',
      );
      const models = exec(['curl', '-sS', '-m', '8', `http://model:${MODEL_PORT}/v1/models`]);
      check('reaches the model server beside it', models.stdout.includes(MODEL_ID), tail(models));

      const listed = exec(['ls', '/opt/relay-clis/bin']);
      const clis = listed.stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const expected = expectedClis(build, process.env.RELAY_CLIS, clis);
      check(
        'comes with the CLIs (RELAY_CLIS)',
        expected.length > 0 &&
          expected.every((c) => clis.includes(c)) &&
          clis.every((c) => (OFFLINE_CLIS as readonly string[]).includes(c)),
        clis.join(' ') || tail(listed),
      );

      const api = apiOf(port, cookie, key);
      await checkOfflineImage(api, check, exec);
      await checkComputer(api, check, port, { cookie, 'x-relay-key': key }, exec);
      try {
        await api(
          `/api/backends/endpoints/${ENDPOINT_ID}`,
          { name: 'Stand-in', baseUrl: `http://model:${MODEL_PORT}/v1`, models: [MODEL_ID] },
          'PUT',
        );
        // OpenHands needs a terminal in Harness Relay's own sandbox (docs/open-agents.md).
        if (expected.includes('openhands')) await api('/api/settings/providers/openhands', { sandboxTerminal: true }, 'PUT');
        check('takes the model server as an endpoint (Settings → Members → Model connections)', true, `http://model:${MODEL_PORT}/v1`);
      } catch (err) {
        check('takes the model server as an endpoint (Settings → Members → Model connections)', false, (err as Error).message);
      }

      // The lead member a fresh installation adopts once a member is ready (the cards asked for, as
      // Settings asks), checked once each CLI has answered below. Probing every CLI (`--version`,
      // auth checks including Copilot's ACP session) and the relay sandbox can exceed the 10 s
      // default HTTP timeout on a busy 2-vCPU runner.
      let lead: string | Error;
      try {
        await api('/api/providers?refresh=1', undefined, 'GET', 90_000);
        lead = ((await api('/api/settings')) as { lead: { provider: string } }).lead.provider;
      } catch (err) {
        lead = err as Error;
      }
      const answered = new Map<string, string>();

      // Each CLI in a chat of its own, all at once: one member on the endpoint's model, read-only in its
      // sandbox (OpenCode with full access, the only way it runs on Linux: offlinePermission()). Where the
      // computer's token is meanwhile is looked at again and again (watchTokenPlaces()).
      const turns = Promise.all(
        expected.map(async (cli) => {
          const nonce = randomBytes(6)
            .toString('hex')
            .replace(/[^0-9a-z]/g, '');
          const name = `${cli} answers a turn on the model server, without internet`;
          const started = Date.now();
          try {
            const conv = await api('/api/conversations', {
              title: `Offline ${cli}`,
              agents: [{ id: 'm1', name: 'Ada', provider: cli, role: '', model: `${ENDPOINT_ID}/${MODEL_ID}` }],
              settings: {
                mode: 'roundtable',
                rounds: 1,
                maxHops: 2,
                permission: offlinePermission(cli),
                approvals: 'deny',
                cwd: '/workspace',
              },
              firstMessage: `Reply with the marker only. [cli-check:reply:${nonce}]`,
            });
            let reply = lastReply(conv);
            while (Date.now() - started < 8 * 60_000 && (!reply || reply.status === 'streaming')) {
              await sleep(2000);
              reply = lastReply(await api(`/api/conversations/${conv.id}`));
            }
            const took = `${((Date.now() - started) / 1000).toFixed(0)} s`;
            const ok = reply?.status === 'done' && !reply.error && reply.text.includes(nonce);
            if (ok) answered.set(cli, offlinePermission(cli));
            check(
              name,
              ok,
              reply ? `${reply.status}, ${took}${reply.error ? `: ${reply.error.slice(0, 300)}` : ''}` : `no reply in ${took}`,
            );
          } catch (err) {
            check(name, false, (err as Error).message);
          }
        }),
      );
      await watchTokenPlaces(check, exec, turns);

      // Adopted, so an open agent (Claude Code, the lead before one is, counts as not signed in here),
      // one of the image's, whose turn above answered read-only, as the lead member's runs all are: so
      // not OpenCode, which runs on Linux with full access only.
      const leadCheck = 'adopts a lead member that answers here read-only (Settings → Members → Lead member)';
      if (lead instanceof Error) check(leadCheck, false, lead.message);
      else {
        const open = (OFFLINE_OPEN_CLIS as readonly string[]).includes(lead);
        check(
          leadCheck,
          open && expected.includes(lead) && answered.get(lead) === 'read-only',
          open ? `${lead}, its turn ${answered.get(lead) ?? 'not answered'}` : `${lead}: none adopted`,
        );
      }
    }

    // Built here with it, or by the Docker workflow, which names it as people do (RELAY_PACKAGES), or an
    // image built with it before (--no-build), which has its folder.
    const hasBrowser = () => exec(['test', '-e', '/opt/relay-browser/chrome']).status === 0;
    if (!offline && (build || namesChromium(process.env) || hasBrowser())) await checkBrowser(check, exec, root, workspace, sandbox);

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
    if (!keep) rmSync(override, { force: true });
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  return failed.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}

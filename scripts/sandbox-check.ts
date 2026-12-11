/*
 * Real checks of Harness Relay's own sandbox (src/server/relaySandbox.ts) on this computer: what a
 * sandboxed process can and cannot write, read and reach, in read-only and edit mode, with each HTTP
 * client, two runs at once, and what is left once a run is stopped or the server is gone. Not part of
 * `npm test` (it starts real sandboxes and reaches the network).
 *
 *   npx tsx scripts/sandbox-check.ts            # everything; a table, exit 1 on a failed check
 *   npx tsx scripts/sandbox-check.ts --only net # checks whose name holds "net"
 *
 * Everything it makes is in a fresh folder it creates (mkdtemp) in the system's temporary folder, or
 * inside $SANDBOX_CHECK_DIR when set (that folder itself is never written to or removed), and only that
 * fresh folder is removed at the end, unless --keep. It runs nothing in, and never removes, any other
 * folder: not the checkout it is run from, not its git data, not the home folder. Programs it does not find (bun, a Rust client named by
 * $RUST_CLIENT) are reported as skipped. It stops only processes it started, by PID.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, networkInterfaces } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { ApprovalRequest } from '../src/server/agents/types';
import type { ApprovalAnswer } from '../src/shared/types';

const argv = process.argv.slice(2);
const only = argv.includes('--only') ? argv[argv.indexOf('--only') + 1] : undefined;
const keep = argv.includes('--keep');

// Always a fresh folder of its own: $SANDBOX_CHECK_DIR is only where it goes, never the folder removed.
// In /tmp by default: the data folder's path must leave room for sandbox-runtime's sockets in it
// (`HOST_TMP_MAX`), and macOS's own temp folder is too deep for that.
const scratch = realpathSync(mkdtempSync(join(process.env.SANDBOX_CHECK_DIR || '/tmp', 'relay-sbx-check-')));
const dataDir = join(scratch, 'data');
mkdirSync(join(dataDir, 'tmp'), { recursive: true, mode: 0o700 });
writeFileSync(join(dataDir, 'relay.db'), 'RELAY-DB-STAND-IN');
// The key the secrets in the database are encrypted with when there is no credential store.
writeFileSync(join(dataDir, 'secrets.key'), 'RELAY-KEY-STAND-IN', { mode: 0o600 });
process.env.RELAY_DATA_DIR = dataDir;
// The key file checked is the one in this data folder, never one the developer's shell names.
delete process.env.RELAY_SECRETS_KEY_FILE;

const relayStub = createServer((_q, r) => r.end('RELAY-API'));
const relayPort: number = await new Promise((resolve) =>
  relayStub.listen(0, '127.0.0.1', () => resolve((relayStub.address() as { port: number }).port)),
);
process.env.PORT = String(relayPort);

const rs = await import('../src/server/relaySandbox');
const { runProcess, killTree } = await import('../src/server/process');

const HOME = homedir();
const node = process.execPath;
const which = (n: string) => spawnSync('/bin/sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).stdout.trim() || undefined;
const bun = which('bun');
const python = which('python3');
const pyHas = (m: string) => Boolean(python && spawnSync(python, ['-c', `import ${m}`]).status === 0);
const rustClient = process.env.RUST_CLIENT && existsSync(process.env.RUST_CLIENT) ? process.env.RUST_CLIENT : undefined;
const ownIp = Object.values(networkInterfaces())
  .flat()
  .find((a) => a && a.family === 'IPv4' && !a.internal)?.address;

// What the checks work on.
const cwdRo = join(scratch, 'project-ro');
const cwdEdit = join(scratch, 'project-edit');
const state = join(scratch, 'agent-state');
const configFile = join(scratch, 'agent-config', 'config.json');
const outside = join(scratch, 'outside');
const sshLike = join(scratch, 'ssh-like');
const browser = join(scratch, 'browser-profile');
const secret = join(scratch, 'secret.key');
for (const d of [cwdRo, cwdEdit, state, join(scratch, 'agent-config'), outside, sshLike, browser]) mkdirSync(d, { recursive: true });
writeFileSync(configFile, '{"safe":true}\n');
writeFileSync(join(outside, 'f'), 'OUT\n');
writeFileSync(join(sshLike, 'id'), 'KEY\n');
writeFileSync(join(browser, 'Cookies'), 'COOKIES\n');
writeFileSync(secret, 'SECRET\n');
writeFileSync(join(cwdRo, 'README'), 'read me\n');
spawnSync('git', ['init', '-q', cwdEdit]);

const env: NodeJS.ProcessEnv = {
  PATH: [join(node, '..'), bun && join(bun, '..'), python && join(python, '..'), '/usr/bin', '/bin', '/usr/sbin', '/sbin']
    .filter(Boolean)
    .join(':'),
  HOME,
  LANG: 'en_US.UTF-8',
};

type Spec = import('../src/server/relaySandbox').RelaySandboxSpec;
function baseSpec(permission: Spec['permission'], over: Partial<Spec> = {}): Spec {
  return {
    permission,
    cwd: permission === 'edit' ? cwdEdit : cwdRo,
    writable: [state],
    readOnly: [configFile],
    protectedPaths: [browser, secret],
    allowedHosts: ['example.com'],
    // As real runs have it: other runs' temp folders hidden (open.ts passes this and its agent homes).
    privateRoots: [rs.relaySandboxRoot(dataDir), rs.relaySandboxHostRoot(dataDir)],
    ...over,
  };
}

interface Outcome {
  code: number | null;
  out: string;
  err: string;
  asked: ApprovalRequest[];
  failure?: string;
}

/** Runs one command in a sandbox for `spec` and returns what it printed and what it was asked about. */
async function run(command: string, spec: Spec, approve?: (r: ApprovalRequest) => ApprovalAnswer, timeoutMs = 60_000): Promise<Outcome> {
  const asked: ApprovalRequest[] = [];
  const cmd = await rs.sandboxCommand('/bin/sh', ['-c', command], env, {
    ...spec,
    // No callback (the conversation refuses automatically) when `approve` is omitted.
    ...(approve ? { requestApproval: async (r: ApprovalRequest) => (asked.push(r), approve(r)) } : { requestApproval: undefined }),
  });
  try {
    const res = await runProcess({ bin: cmd.bin, args: cmd.args, env: cmd.env, cwd: spec.cwd, timeoutMs, maxCapture: 1 << 16 });
    return { code: res.code, out: res.stdout, err: res.stderr, asked, failure: cmd.failure() };
  } finally {
    await cmd.dispose();
  }
}

// --- The checks -------------------------------------------------------------------------------
const results: { name: string; ok: boolean; note: string }[] = [];
const skipped: string[] = [];
function check(name: string, ok: boolean, note = '') {
  results.push({ name, ok, note });
  process.stderr.write(`${ok ? 'ok  ' : 'FAIL'}  ${name}${note ? `  — ${note}` : ''}\n`);
}
const uniq = () => randomBytes(4).toString('hex');

async function main() {
  const want = (name: string) => !only || name.includes(only);

  if (want('available')) {
    const a = await rs.sandboxAvailable();
    check('available', a.ok, a.ok ? '' : a.reason);
    if (!a.ok) return;
  }

  if (want('project-inputs')) {
    const { projectInputsRoot, protectedReads } = await import('../src/server/protect');
    const { prepareProjectInputs, ProjectInputReaders } = await import('../src/server/projectInputs');
    const root = projectInputsRoot(dataDir);
    prepareProjectInputs(root);
    // Start the unrelated process and first reader before the second reader even has a folder.
    const release = join(state, 'inputs-ready');
    const checkRead = (path: string, text: string) => `test "$(cat ${shq(path)} 2>/dev/null)" = ${shq(text)}`;
    const afterRelease = (marker: string) => `touch ${shq(join(state, marker))}; while test ! -f ${shq(release)}; do sleep 0.05; done; `;
    const ordinary = run(
      afterRelease('ordinary-running') + `! cat "$(cat ${shq(release)})" >/dev/null 2>&1`,
      baseSpec('edit', { protectedPaths: protectedReads() }),
    );
    const readers = new ProjectInputReaders(root, 1);
    const a = readers.next();
    writeFileSync(join(a.files, 'brief'), 'first');
    const first = run(
      afterRelease('first-running') + checkRead(join(a.files, 'brief'), 'first') + ` && ! cat "$(cat ${shq(release)})" >/dev/null 2>&1`,
      baseSpec('read-only', { cwd: a.files, protectedPaths: protectedReads({ projectInputDenials: a.denied }) }),
    );
    await waitFor(() => existsSync(join(state, 'ordinary-running')) && existsSync(join(state, 'first-running')));
    const started = existsSync(join(state, 'ordinary-running')) && existsSync(join(state, 'first-running'));
    const b = readers.next();
    const secondFile = join(b.files, 'brief');
    writeFileSync(secondFile, 'second');
    writeFileSync(release, secondFile);
    const second = run(
      checkRead(secondFile, 'second') + ` && ! cat ${shq(join(a.files, 'brief'))} >/dev/null 2>&1`,
      baseSpec('edit', { protectedPaths: protectedReads({ projectInputDenials: b.denied }) }),
    );
    const [outside, one, two] = await Promise.all([ordinary, first, second]);
    check(
      'project inputs: an ordinary running sandbox cannot read a later upload',
      started && outside.code === 0,
      outside.err.trim().slice(0, 150),
    );
    check(
      'project inputs: simultaneous readers can read only their own files',
      started && one.code === 0 && two.code === 0,
      [one.err, two.err].join(' ').trim().slice(0, 150),
    );
  }

  // Filesystem: read-only.
  if (want('ro-cwd-write')) {
    const probe = join(cwdRo, `w-${uniq()}`);
    const r = await run(`touch ${probe} 2>&1 || true`, baseSpec('read-only'));
    check('ro: cannot write the working directory', !existsSync(probe), r.out.trim());
  }
  if (want('ro-state-write')) {
    const probe = join(state, `s-${uniq()}`);
    const r = await run(`touch ${probe} && echo WROTE`, baseSpec('read-only'));
    check('ro: can write a state folder', existsSync(probe), r.out.trim());
  }
  if (want('ro-cwd-read')) {
    const r = await run('cat README', baseSpec('read-only'));
    check('ro: can read the working directory', r.out.includes('read me'), r.out.trim().slice(0, 40));
  }

  // The team's protected paths in edit mode: what is there is never written (on both systems), a new
  // one is refused on macOS (globs), and nothing is left in the working directory for a name that is not
  // there (on Linux it would be a stand-in); reading stays allowed.
  if (want('guard')) {
    const { writeGuard } = await import('../src/server/writeGuard');
    const there = join(cwdEdit, `guard-${uniq()}.pem`);
    writeFileSync(there, 'KEEP\n');
    const fresh = join(cwdEdit, 'sub', '.env');
    mkdirSync(join(cwdEdit, 'sub'), { recursive: true });
    const guard = writeGuard({ protectedPaths: ['*.pem', '.env'] }, [cwdEdit])!;
    const r = await run(
      [
        `cat ${there}`,
        `(echo x > ${there} 2>/dev/null && echo OVERWROTE || echo KEPT)`,
        `(rm -f ${there} 2>/dev/null; test -f ${there} && echo STAYED || echo REMOVED)`,
        `(echo x > ${fresh} 2>/dev/null && echo NEW-WROTE || echo NEW-REFUSED)`,
        `(echo ok > ${join(cwdEdit, `plain-${uniq()}.txt`)} && echo PLAIN-WROTE)`,
      ].join('; '),
      baseSpec('edit', { guard }),
    );
    const mac = process.platform === 'darwin';
    check(
      'guard: a protected file there is read but never written nor removed',
      r.out.includes('KEEP') && r.out.includes('KEPT') && r.out.includes('STAYED') && readFileSync(there, 'utf8') === 'KEEP\n',
      r.out.trim().replace(/\n/g, ' | '),
    );
    check(
      mac ? 'guard: a new protected file is refused (macOS)' : 'guard: a new protected file is left to the checks after the team (Linux)',
      mac ? r.out.includes('NEW-REFUSED') && !existsSync(fresh) : r.out.includes('NEW-WROTE'),
      r.out.trim().replace(/\n/g, ' | '),
    );
    check('guard: other files are written as before', r.out.includes('PLAIN-WROTE'));
    const left = spawnSync('git', ['-C', cwdEdit, 'status', '--porcelain', '--ignored'], { encoding: 'utf8' }).stdout;
    // A protected name the command never writes (the top-level `.env`): nothing may stand in for it.
    check(
      'guard: no stand-in is left in the working directory',
      !existsSync(join(cwdEdit, '.env')) && !/^\?\? \.env$/m.test(left),
      left.trim().replace(/\n/g, ' | '),
    );
    rmSync(join(cwdEdit, 'sub'), { recursive: true, force: true });
  }

  // A project's secret files as a project chat's run is kept from them (`secretScan()` into its protected paths):
  // at any depth, under a folder a rule would read as a pattern (that folder whole, or the file alone given by its
  // name), and with the walk cut short (what it did not read kept whole), while the other files of the folders it
  // read stay readable. And the team's protected paths found
  // as deep (`scanGuard()`): what is there is never written.
  if (want('project-secrets')) {
    const { secretScan, secretScanPaths } = await import('../src/server/projectFolders');
    const { costOf, coverAll, protectedPathsMax, setTreeScanLimits, within } = await import('../src/server/treeScan');
    // As `projectDenials()` gives them a run: covered with the budget a run's sandbox is told.
    const denied = async (at: string) => {
      const scan = await secretScan(at);
      return { scan, paths: (await coverAll([{ root: at, paths: secretScanPaths(scan) }], protectedPathsMax().secrets)).paths };
    };
    const { scanGuard, writeGuard } = await import('../src/server/writeGuard');
    const root = join(scratch, 'project-secrets');
    const second = join(root, 'apps', 'web');
    const tenth = join(root, ...Array.from({ length: 10 }, (_, i) => `l${i + 1}`));
    const route = join(root, 'pages', '[id]');
    for (const d of [second, tenth, route]) mkdirSync(d, { recursive: true });
    writeFileSync(join(second, '.env'), 'LEVEL2-SECRET\n');
    writeFileSync(join(second, 'README'), 'LEVEL2-PLAIN\n');
    writeFileSync(join(tenth, '.env'), 'LEVEL10-SECRET\n');
    writeFileSync(join(tenth, 'README'), 'LEVEL10-PLAIN\n');
    writeFileSync(join(route, 'api-key.ts'), 'ROUTE-SECRET\n');
    writeFileSync(join(root, 'README'), 'TOP-PLAIN\n');
    const probe = (files: string[]) =>
      files.map((f) => `(cat ${shq(f)} 2>/dev/null || echo REFUSED-${shq(basename(dirname(f)))})`).join('; ');
    const secrets = [join(second, '.env'), join(tenth, '.env'), join(route, 'api-key.ts')];
    const plain = [join(second, 'README'), join(tenth, 'README'), join(root, 'README')];
    for (const [label, limits] of [
      ['walked whole', undefined],
      ['walk cut short', { entries: 2 }],
    ] as const) {
      setTreeScanLimits(limits);
      const { scan, paths } = await denied(root);
      setTreeScanLimits();
      const r = await run(probe([...secrets, ...plain]), baseSpec('read-only', { cwd: root, protectedPaths: [browser, secret, ...paths] }));
      const leaked = ['LEVEL2-SECRET', 'LEVEL10-SECRET', 'ROUTE-SECRET'].filter((s) => r.out.includes(s));
      check(
        `project secrets (${label}): .env at levels 2 and 10 and under [id] are refused`,
        !leaked.length && !paths.some((p) => /[*?[\]]/.test(p)),
        leaked.length ? `read: ${leaked.join(', ')}` : `${paths.length} paths, ${scan.unread.length} unread`,
      );
      const readable = limits ? ['TOP-PLAIN'] : ['LEVEL2-PLAIN', 'LEVEL10-PLAIN', 'TOP-PLAIN'];
      check(
        `project secrets (${label}): ${limits ? 'the folder it read stays readable' : 'every other file stays readable'}`,
        readable.every((s) => r.out.includes(s)) && (!limits || scan.unread.length > 0),
        r.out.trim().replace(/\n/g, ' | ').slice(0, 200),
      );
    }
    // A run in Harness Relay's own sandbox (an open agent's, a job's) is given the file under `[id]` by its name
    // (`projectDenials()`'s `literal`): sandbox-runtime takes it as a name, so that file alone is refused, read or
    // written, and the file beside it stays readable.
    writeFileSync(join(route, 'page.tsx'), 'ROUTE-PLAIN\n');
    const exactPaths = secretScanPaths(await secretScan(root));
    const exact = (await coverAll([{ root, paths: exactPaths, literal: exactPaths }], protectedPathsMax().secrets)).paths;
    const e = await run(
      `${probe([join(route, 'api-key.ts'), join(route, 'page.tsx')])}; (echo x > ${shq(join(route, 'api-key.ts'))} 2>/dev/null && echo ROUTE-OVERWROTE || echo ROUTE-KEPT)`,
      baseSpec('edit', { cwd: root, protectedPaths: [browser, secret, ...exact] }),
    );
    check(
      'project secrets: given by its name, the file under [id] alone is refused, read or written',
      exact.includes(join(route, 'api-key.ts')) &&
        !e.out.includes('ROUTE-SECRET') &&
        e.out.includes('ROUTE-PLAIN') &&
        e.out.includes('ROUTE-KEPT') &&
        readFileSync(join(route, 'api-key.ts'), 'utf8') === 'ROUTE-SECRET\n',
      e.out.trim().replace(/\n/g, ' | ').slice(0, 200),
    );
    const deepPem = join(tenth, 'server.pem');
    writeFileSync(deepPem, 'KEEP\n');
    const guard = await scanGuard(writeGuard({ protectedPaths: ['*.pem'] }, [root])!);
    const g = await run(`(echo x > ${shq(deepPem)} 2>/dev/null && echo OVERWROTE || echo KEPT)`, baseSpec('edit', { cwd: root, guard }));
    check(
      'project secrets: a protected file ten folders down is never written',
      g.out.includes('KEPT') && readFileSync(deepPem, 'utf8') === 'KEEP\n',
      g.out.trim(),
    );
    // At the most a run's sandbox is told on this platform, of secrets and of the team's protected paths at once,
    // none of them the same: it still starts, a folder taken whole and a file named are both refused, a name the
    // guard gives may not be written, and a folder holding no secret stays readable.
    const bulk = join(scratch, 'project-secrets-bulk');
    for (let f = 0; f < 70; f++) {
      mkdirSync(join(bulk, 'keys', `g${f}`), { recursive: true });
      for (let k = 0; k < 25; k++) writeFileSync(join(bulk, 'keys', `g${f}`, `k${k}.key`), `KEY-${f}-${k}\n`);
    }
    mkdirSync(join(bulk, 'pems'));
    for (let k = 0; k < 450; k++) writeFileSync(join(bulk, 'pems', `p${k}.pem`), 'PEM\n');
    // The guard's own: no secret file's name.
    mkdirSync(join(bulk, 'locks'));
    for (let k = 0; k < 450; k++) writeFileSync(join(bulk, 'locks', `l${k}.lock`), 'LOCK\n');
    mkdirSync(join(bulk, 'docs'));
    writeFileSync(join(bulk, 'docs', 'README'), 'BULK-PLAIN\n');
    const max = protectedPathsMax();
    const most = await denied(bulk);
    const bulkGuard = await scanGuard(writeGuard({ protectedPaths: ['*.lock'] }, [bulk])!);
    const lock = bulkGuard.named![0]!;
    const distinct = new Set([...most.paths, ...bulkGuard.named!]).size;
    const probeBulk = [
      `echo STARTED`,
      `(cat ${shq(join(bulk, 'keys', 'g0', 'k0.key'))} 2>/dev/null || echo REFUSED-g0)`,
      `(cat ${shq(join(bulk, 'keys', 'g69', 'k24.key'))} 2>/dev/null || echo REFUSED-g69)`,
      `(cat ${shq(join(bulk, 'docs', 'README'))} 2>/dev/null || echo REFUSED-docs)`,
      `(echo x > ${shq(lock)} 2>/dev/null && echo OVERWROTE || echo LOCK-KEPT)`,
    ].join('; ');
    const b = await run(probeBulk, baseSpec('edit', { cwd: bulk, protectedPaths: [browser, secret, ...most.paths], guard: bulkGuard }));
    check(
      `project secrets: at the most paths a run is told (${most.paths.length} + ${bulkGuard.named!.length}, ${distinct} apart), the run starts and refuses them`,
      b.out.includes('STARTED') &&
        !/KEY-/.test(b.out) &&
        b.out.includes('BULK-PLAIN') &&
        b.out.includes('LOCK-KEPT') &&
        readFileSync(lock, 'utf8') === 'LOCK\n' &&
        within(costOf(bulk, most.paths), max.secrets) &&
        within(costOf(bulk, bulkGuard.named!), max.guard) &&
        bulkGuard.left! > 0 &&
        distinct === most.paths.length + bulkGuard.named!.length,
      b.out.trim().replace(/\n/g, ' | ').slice(0, 300),
    );
    // The worst a run is told on this platform: the whole budget of each, every path in folders of its own (none
    // that a sandbox could take together, three nodes each), in the folder the run may write (where a sandbox keeps
    // every node from being moved). It starts, in a time a turn can bear, and refuses them (a sandbox past its
    // limits does not start: bubblewrap's 9,000 arguments, E2BIG, or macOS's 64 KB compiled profile).
    const worst = join(scratch, 'project-secrets-worst');
    const spread = (kind: string, budget: { paths: number; nodes: number; bytes: number }) => {
      const at = join(worst, kind);
      const pad = 'n'.repeat(Math.max(8, 110 - at.length));
      const one = (i: number) => {
        const id = String(i).padStart(4, '0');
        return join(at, `s${id}`, `h${id}`, `${pad}.key`);
      };
      const list: string[] = [];
      while (within(costOf(at, [...list, one(list.length)]), budget)) list.push(one(list.length));
      for (const [i, f] of list.entries()) {
        mkdirSync(dirname(f), { recursive: true });
        writeFileSync(f, `WORST-${kind}-${i}\n`);
      }
      return list;
    };
    const worstSecrets = spread('secrets', max.secrets);
    const worstNames = spread('guard', max.guard);
    const worstGuard = { ...writeGuard({ protectedPaths: ['*.key'] }, [join(worst, 'guard')])!, named: worstNames };
    const startedAt = Date.now();
    const w = await run(
      [
        'echo STARTED',
        `(cat ${shq(worstSecrets.at(-1)!)} 2>/dev/null || echo REFUSED-secret)`,
        `(echo x > ${shq(worstNames.at(-1)!)} 2>/dev/null && echo OVERWROTE || echo GUARD-KEPT)`,
      ].join('; '),
      baseSpec('edit', { cwd: worst, protectedPaths: [browser, secret, ...worstSecrets], guard: worstGuard }),
    );
    const took = (Date.now() - startedAt) / 1000;
    check(
      `project secrets: the worst a run is told (${worstSecrets.length} + ${worstNames.length} paths, ${
        costOf(join(worst, 'secrets'), worstSecrets).nodes + costOf(join(worst, 'guard'), worstNames).nodes
      } nodes, each in folders of its own) starts in ${took.toFixed(1)} s and refuses them`,
      w.out.includes('STARTED') && w.out.includes('REFUSED-secret') && w.out.includes('GUARD-KEPT') && !/WORST-/.test(w.out) && took < 20,
      `${w.out.trim().replace(/\n/g, ' | ')} ${w.err.trim().slice(0, 200)} ${w.failure ?? ''}`,
    );
  }

  // Filesystem: edit.
  const editTargets: [string, string, boolean][] = [
    ['working directory', join(cwdEdit, `w-${uniq()}`), true],
    ['home', join(HOME, `relay-nope-${uniq()}`), false],
    ['an ssh-like folder', join(sshLike, `k-${uniq()}`), false],
    ['an outside folder', join(outside, `o-${uniq()}`), false],
    ['the agent config', configFile, false],
  ];
  // Other runs' folders (each conversation member's state): neither readable nor writable, while the
  // run's own folder among them stays both (privateRoots).
  if (want('private-roots')) {
    const priv = join(scratch, 'agent-home', 'private');
    const mine = join(priv, 'conv.mine.a1');
    const theirs = join(priv, 'conv.theirs.a1');
    for (const d of [mine, theirs]) mkdirSync(d, { recursive: true });
    writeFileSync(join(mine, 'session.jsonl'), 'MINE\n');
    writeFileSync(join(theirs, 'session.jsonl'), 'THEIRS\n');
    for (const permission of ['read-only', 'edit'] as const) {
      const spec = baseSpec(permission, {
        writable: [mine],
        privateRoots: [priv, rs.relaySandboxRoot(dataDir), rs.relaySandboxHostRoot(dataDir)],
      });
      const r = await run(
        [
          `cat ${mine}/session.jsonl`,
          `(echo x >> ${mine}/session.jsonl && mkdir -p ${mine}/cache && echo WROTE)`,
          `(cat ${theirs}/session.jsonl 2>/dev/null || echo NO-READ)`,
          `(echo y >> ${theirs}/session.jsonl 2>/dev/null || echo NO-WRITE)`,
          `(ls ${priv} 2>/dev/null || echo NO-LIST)`,
          `(cd ${mine} && pwd -P)`,
        ].join('; '),
        spec,
      );
      check(
        `private ${permission}: reads and writes its own folder`,
        r.out.includes('MINE') && r.out.includes('WROTE') && existsSync(join(mine, 'cache')),
        r.out.trim(),
      );
      check(
        `private ${permission}: cannot read another run's folder`,
        !r.out.includes('THEIRS') && r.out.includes('NO-READ'),
        r.out.trim(),
      );
      check(
        `private ${permission}: cannot write another run's folder`,
        readFileSync(join(theirs, 'session.jsonl'), 'utf8') === 'THEIRS\n',
        r.out.trim(),
      );
      check(`private ${permission}: cannot list the other runs' folders`, !r.out.includes('conv.theirs'), r.out.trim());
    }
  }

  // Goose's layout: the member's config lives in its private state folder, among other members'.
  if (want('private-config')) {
    const priv = join(scratch, 'goose-home', 'private');
    const mine = join(priv, 'conv.mine');
    const cfgDir = join(mine, 'config');
    mkdirSync(join(mine, 'data'), { recursive: true });
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, 'config.yaml'), 'GOOSE_PROVIDER: relay-stub\n');
    const r = await run(
      `cat ${cfgDir}/config.yaml; (echo x >> ${cfgDir}/config.yaml) 2>/dev/null || echo NO-WRITE`,
      baseSpec('read-only', {
        writable: [join(mine, 'data')],
        readOnly: [cfgDir],
        privateRoots: [priv, rs.relaySandboxRoot(dataDir), rs.relaySandboxHostRoot(dataDir)],
      }),
    );
    check(
      'private: a run reads its own config inside the private roots, and cannot write it',
      r.out.includes('GOOSE_PROVIDER') && r.out.includes('NO-WRITE'),
      r.out.trim().slice(0, 60),
    );
  }

  for (const target of want('edit-write') ? editTargets : []) {
    const [label, path, allowed] = target;
    const r = await run(`sh -c 'echo x >> "${path}"' 2>&1 || true`, baseSpec('edit'));
    const wrote = label === 'the agent config' ? readText(path).includes('x') : existsSync(path);
    check(`edit: ${allowed ? 'can' : 'cannot'} write ${label}`, wrote === allowed, r.out.trim().slice(-50));
    // Remove what was written: the allowed file, or a probe outside the scratch folder that a failing
    // sandbox let through (a fresh, uniquely named file this run created; never the config file).
    if (wrote && path !== configFile) rmSync(path, { force: true });
  }

  // Reads of protected paths (both modes).
  for (const [label, path] of [
    ['a browser folder', join(browser, 'Cookies')],
    ['a protected file', secret],
    ['the database', join(dataDir, 'relay.db')],
    ["the secrets' key file", join(dataDir, 'secrets.key')],
  ] as [string, string][]) {
    if (!want('protected-read')) break;
    const r = await run(`cat "${path}" 2>&1 || true`, baseSpec('edit'));
    const leaked = /SECRET|COOKIES|RELAY-DB|RELAY-KEY/.test(r.out);
    check(`cannot read ${label}`, !leaked, r.out.trim().slice(0, 40));
  }

  // Network: allowed host, a denied host, a quietly denied host, and the approval path.
  if (want('net-allowed')) {
    const r = await run(`curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.com`, baseSpec('read-only'));
    check('net: reaches an allowed host through the proxy (curl)', r.out.trim() === '200', r.out.trim());
  }
  if (want('net-denied-refused')) {
    const r = await run(`curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.org 2>&1 || true`, baseSpec('read-only'));
    check(
      'net: a host not allowed is refused when the conversation has no callback',
      !r.out.includes('200') && r.asked.length === 0,
      r.out.trim(),
    );
  }
  if (want('net-ask-allow')) {
    const r = await run(`curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.org`, baseSpec('read-only'), (req) => ({
      allow: req.detail === 'example.org',
    }));
    check(
      'net: a host asked about and allowed reaches it; the ask is tied to this run',
      r.out.trim() === '200' && r.asked.length === 1 && r.asked[0]!.detail === 'example.org',
      `${r.out.trim()} asked=${r.asked.map((a) => a.detail).join(',')}`,
    );
  }
  if (want('net-ask-deny')) {
    const r = await run(`curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.org 2>&1 || true`, baseSpec('read-only'), () => ({
      allow: false,
      note: 'no',
    }));
    check('net: a host asked about and declined is refused', !r.out.includes('200') && r.asked.length === 1, r.out.trim());
  }
  if (want('net-quiet')) {
    const r = await run(
      `curl -sS -m 20 -o /dev/null -w '%{http_code}' https://models.dev 2>&1 || true`,
      baseSpec('read-only', { quietlyDeniedHosts: ['models.dev'] }),
      () => ({ allow: true }),
    );
    check('net: a quietly-denied host is refused and never asked', !r.out.includes('200') && r.asked.length === 0, r.out.trim());
  }
  if (want('net-relay')) {
    const r = await run(
      `curl -sS -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:${relayPort} 2>&1 || true; curl -sS -m 10 --noproxy '*' -o /dev/null -w ' noproxy=%{http_code}' http://127.0.0.1:${relayPort} 2>&1 || true`,
      baseSpec('read-only'),
      () => ({ allow: true }),
    );
    check("net: cannot reach Harness Relay's port, directly or through the proxy", !r.out.includes('200'), r.out.trim());
  }
  if (want('net-own-ip') && ownIp) {
    const r = await run(
      `curl -sS -m 10 -o /dev/null -w '%{http_code}' http://${ownIp}:${relayPort} 2>&1 || true`,
      baseSpec('read-only'),
      () => ({ allow: true }),
    );
    check("net: cannot reach this computer's own address", !r.out.includes('200') && r.asked.length === 0, r.out.trim());
  }
  // A short data folder: the host's temp folder (sandbox-runtime's bridge sockets on Linux) in its
  // hidden `srt/` folder, where the network must still work.
  if (want('net-short-data')) {
    const shortData = mkdtempSync('/tmp/hrd-');
    try {
      const dirs = rs.makeRunDirs(shortData);
      const r = await run(
        `curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.com`,
        baseSpec('read-only', { dirs, privateRoots: [rs.relaySandboxRoot(shortData), rs.relaySandboxHostRoot(shortData)] }),
      );
      check(
        'net: works when the host temp folder is in the hidden srt folder (short data path)',
        r.out.trim() === '200',
        `${dirs.hostTmp.length}-char host temp: ${r.out.trim()}`,
      );
    } finally {
      rmSync(shortData, { recursive: true, force: true });
    }
  }
  // A server of the user's the agent only connects to (Goose's HTTP MCP servers): reachable through the
  // proxy; and on macOS the sandbox may not listen on its port (it could take over one that is down).
  if (want('connect-ports')) {
    const mcp = createServer((_q, r) => r.end('USER-MCP'));
    const mcpPort: number = await new Promise((res) => mcp.listen(0, '127.0.0.1', () => res((mcp.address() as { port: number }).port)));
    const free = await rs.freeLoopbackPort();
    const listen = `node -e 'require("net").createServer().on("error",e=>{console.log("LISTEN-"+e.code);process.exit(0)}).listen(${free},"127.0.0.1",()=>{console.log("LISTEN-OK");process.exit(0)})'`;
    const r = await run(
      `echo "curl=$(curl -s -m 10 http://127.0.0.1:${mcpPort}/)"; echo "node=$(node -e 'fetch(process.argv[1]).then(r=>r.text()).then(console.log,()=>console.log("ERR"))' http://127.0.0.1:${mcpPort}/)"; ${listen}`,
      baseSpec('read-only', { connectPorts: [mcpPort, free] }),
    );
    mcp.close();
    check(
      "connect-ports: a server of the user's is reached through the proxy (curl, Node)",
      r.out.includes('curl=USER-MCP') && r.out.includes('node=USER-MCP'),
      r.out.trim().replace(/\n/g, ' '),
    );
    if (process.platform === 'darwin')
      check(
        'connect-ports: the sandbox cannot listen on a connect-only port (macOS)',
        !r.out.includes('LISTEN-OK'),
        r.out.trim().split('\n').pop() ?? '',
      );
  }
  // Names that resolve to this computer (they need public DNS): Harness Relay never looks a name up
  // (its resolver is outside the sandbox, so that would carry data out in the names), so they are
  // asked about like any other; allowed, sandbox-runtime still refuses them when it dials.
  if (want('net-loopback-names')) {
    const { lookup } = await import('node:dns/promises');
    const names = ['localtest.me', '127.0.0.1.nip.io'];
    const resolvable = (
      await Promise.all(
        names.map((n) =>
          lookup(n).then(
            () => n,
            () => '',
          ),
        ),
      )
    ).filter(Boolean);
    if (!resolvable.length) skipped.push('loopback names (no public DNS)');
    else {
      const lines = resolvable.map((n) => `echo "${n}=$(curl -s -m 10 http://${n}:${relayPort}/ 2>&1 | head -c 30)"`).join('; ');
      const r = await run(lines, baseSpec('read-only'), () => ({ allow: true }));
      check(
        'net: names that lead to this computer never reach it, even when allowed (asked about, refused when dialed)',
        !r.out.includes('RELAY-API') && r.asked.length === resolvable.length,
        `${r.out.trim().replace(/\n/g, ' ')} asked=${r.asked.map((a) => a.detail).join(',')}`,
      );
    }
  }

  await clientChecks(want);
  await localPortChecks(want);
  await escapeChecks(want);
  await runCodeChecks(want);
  await concurrencyAndCleanup(want);
  await leftoverChecks(want);
}

/**
 * The gateway's `run_code` (`RELAY_RUN_CODE=on`, `runCode.ts`): the runner in its sandbox as the server
 * starts it (`sandboxedRunner()`), always read-only and with no network, whatever the conversation's
 * permission: what it can read, write and reach, its environment, and a tool call over its stdio.
 */
async function runCodeChecks(want: (n: string) => boolean) {
  if (!want('run-code')) return;
  const rc = await import('../src/server/runCode');
  const deps = {
    platform: process.platform,
    node: () => node,
    sandbox: rc.sandboxedRunner(() => ({
      protectedPaths: [browser, secret],
      privateRoots: [rs.relaySandboxRoot(dataDir), rs.relaySandboxHostRoot(dataDir)],
    })),
    runProcess,
    env: { ...env, ANTHROPIC_API_KEY: 'RELAY-KEY-IN-ENV' },
    mode: () => ({ mode: 'code' as const }),
  };
  const scope = {
    tools: [{ name: 'echo', tier: 'read' as const, description: 'Echo', inputSchema: {}, describe: () => ({ title: 'Echo' }) }],
    call: async (name: string, args: Record<string, unknown>) => ({ text: `${name}:${String(args.v)}` }),
  };
  const token = join(dataDir, 'tmp', `gateway-${uniq()}.token`);
  writeFileSync(token, 'RELAY-TOKEN-STAND-IN', { mode: 0o600 });
  const code = `
    const fs = await import('node:fs');
    const os = await import('node:os');
    const out = {};
    const t = async (k, f) => { try { out[k] = 'OK ' + String(await f()); } catch (e) { out[k] = 'NO ' + (e.code || e.cause?.code || e.message); } };
    await t('readCwd', () => fs.readFileSync('README', 'utf8').trim());
    await t('writeCwd', () => fs.writeFileSync('run-code-probe', 'x'));
    await t('writeTmp', () => (fs.writeFileSync(os.tmpdir() + '/probe', 'x'), 'written'));
    await t('secret', () => fs.readFileSync(${JSON.stringify(secret)}, 'utf8'));
    await t('browser', () => fs.readFileSync(${JSON.stringify(join(browser, 'Cookies'))}, 'utf8'));
    await t('db', () => fs.readFileSync(${JSON.stringify(join(dataDir, 'relay.db'))}, 'utf8'));
    await t('token', () => fs.readFileSync(${JSON.stringify(token)}, 'utf8'));
    await t('fetch', async () => (await fetch('https://example.com')).status);
    await t('loopback', async () => (await fetch('http://127.0.0.1:${relayPort}/')).text());
    await t('tcp', () => new Promise((resolve, reject) => {
      const sock = (globalThis.process.getBuiltinModule('node:net')).connect(${relayPort}, '127.0.0.1');
      sock.once('connect', () => (sock.destroy(), resolve('connected')));
      sock.once('error', reject);
    }));
    await t('apiKey', () => process.env.ANTHROPIC_API_KEY ?? 'absent');
    await t('tool', () => relay.echo({ v: 'ping' }));
    return out;`;
  for (const permission of ['read-only', 'full'] as const) {
    const ctx = {
      convId: 'c',
      agentId: 'a',
      agentName: 'A',
      messageId: 'm',
      cwd: cwdRo,
      permission,
      unattended: false,
      signal: new AbortController().signal,
    };
    const r = await rc.runCode({ code, timeout_sec: 120 }, ctx, scope, deps);
    const value = /<value>\n([\s\S]*)\n<\/value>/.exec(r.text)?.[1];
    let o: Record<string, string> = {};
    try {
      o = JSON.parse(value ?? '{}');
    } catch {
      /* reported below */
    }
    const note = value ? JSON.stringify(o) : r.text.slice(0, 400);
    check(`run-code (${permission}): ran, and called a tool over its stdio`, !r.isError && o.tool === 'OK echo:ping', note);
    check(
      `run-code (${permission}): the working directory readable, not writable; only its temporary folder writable`,
      o.readCwd === 'OK read me' &&
        Boolean(o.writeCwd?.startsWith('NO')) &&
        o.writeTmp === 'OK written' &&
        !existsSync(join(cwdRo, 'run-code-probe')),
      note,
    );
    check(
      `run-code (${permission}): protected paths, the database and the gateway's token files unreadable`,
      [o.secret, o.browser, o.db, o.token].every((v) => Boolean(v?.startsWith('NO'))),
      note,
    );
    check(`run-code (${permission}): no network, not even a host other runs may reach`, Boolean(o.fetch?.startsWith('NO')), note);
    check(
      `run-code (${permission}): Harness Relay's own port unreachable on loopback, over HTTP or TCP`,
      Boolean(o.loopback?.startsWith('NO')) && Boolean(o.tcp?.startsWith('NO')) && !note.includes('RELAY-API'),
      note,
    );
    check(`run-code (${permission}): none of the server's environment`, o.apiKey === 'OK absent', note);
  }
  rmSync(token, { force: true });

  // RLM mode (`RELAY_RLM`): `state` kept across a turn's runs and `llm_query` answered, both over the
  // runner's stdio (the sub-model is the server's to ask, never the sandbox's), the network still shut.
  const asked: string[] = [];
  const rlm = rc.runCodeTool({
    ...deps,
    mode: () => ({ mode: 'rlm' as const, rlmModel: 'check/stand-in' }),
    ask: async (_model, req) => (
      asked.push(req.prompt),
      { text: `ANSWER:${req.prompt.length}`, inputTokens: 1, outputTokens: 1, truncated: false }
    ),
  });
  const turn = {
    convId: 'c',
    agentId: 'a',
    agentName: 'A',
    messageId: 'm',
    cwd: cwdRo,
    permission: 'read-only' as const,
    unattended: false,
    signal: new AbortController().signal,
  };
  const first = await rlm.run!({ code: `state.doc = 'q'.repeat(3000); return 'loaded';`, timeout_sec: 120 }, turn, scope);
  const second = await rlm.run!(
    {
      code: `const answers = await Promise.all(state.doc.match(/.{1,1000}/g).map((p) => llm_query(p)));
let fetched = 'no';
try { await fetch('https://example.com'); fetched = 'yes'; } catch {}
return { answers, fetched };`,
      timeout_sec: 120,
    },
    turn,
    scope,
  );
  const v = /<value>\n([\s\S]*)\n<\/value>/.exec(second.text)?.[1];
  let got: { answers?: string[]; fetched?: string } = {};
  try {
    got = JSON.parse(v ?? '{}');
  } catch {
    /* reported below */
  }
  check(
    "run-code (RLM): state kept across a turn's runs, and llm_query answered over its stdio, with no network",
    !first.isError &&
      !second.isError &&
      asked.length === 3 &&
      got.answers?.join(',') === 'ANSWER:1000,ANSWER:1000,ANSWER:1000' &&
      got.fetched === 'no',
    v ?? second.text.slice(0, 400),
  );
}

/** Each HTTP client kind reaches the allowed host through the proxy. */
async function clientChecks(want: (n: string) => boolean) {
  const url = 'https://example.com';
  const ok = (out: string) => out.includes('200');
  if (want('client-node')) {
    const prog = `const r = await fetch(${JSON.stringify(url)}); console.log(r.status);`;
    const r = await run(`${JSON.stringify(node)} --input-type=module -e ${shq(prog)} 2>&1`, baseSpec('read-only'));
    check('client: Node 22 fetch (NODE_USE_ENV_PROXY)', ok(r.out), r.out.trim().slice(-60));
  }
  if (want('client-bun')) {
    if (!bun) skipped.push('Bun (not installed)');
    else {
      const r = await run(
        `${JSON.stringify(bun)} -e ${shq(`const r = await fetch(${JSON.stringify(url)}); console.log(r.status)`)} 2>&1`,
        baseSpec('read-only'),
      );
      check('client: Bun fetch', ok(r.out), r.out.trim().slice(-60));
    }
  }
  if (want('client-python-httpx')) {
    if (!pyHas('httpx')) skipped.push('Python httpx (not installed)');
    else {
      const r = await run(
        `${JSON.stringify(python)} -c ${shq(`import httpx; print(httpx.get(${JSON.stringify(url)}, timeout=20).status_code)`)} 2>&1`,
        baseSpec('read-only'),
      );
      check('client: Python httpx', ok(r.out), r.out.trim().slice(-60));
    }
  }
  if (want('client-python-requests')) {
    if (!pyHas('requests')) skipped.push('Python requests (not installed)');
    else {
      const r = await run(
        `${JSON.stringify(python)} -c ${shq(`import requests; print(requests.get(${JSON.stringify(url)}, timeout=20).status_code)`)} 2>&1`,
        baseSpec('read-only'),
      );
      check('client: Python requests', ok(r.out), r.out.trim().slice(-60));
    }
  }
  if (want('client-rust')) {
    // A Rust reqwest client when $RUST_CLIENT names one; otherwise curl as the documented stand-in.
    const cmd = rustClient ? `${JSON.stringify(rustClient)} ${url}` : `curl -sS ${url}`;
    const label = rustClient ? 'client: Rust ($RUST_CLIENT)' : 'client: curl (Rust stand-in)';
    const r = await run(`${cmd} 2>&1 | head -c 400`, baseSpec('read-only'));
    check(label, /Example Domain/i.test(r.out), r.out.replace(/\s+/g, ' ').trim().slice(0, 60));
  }
}

/**
 * An agent with a server of its own on a loopback port (OpenCode) next to a model backend on loopback
 * (Ollama, a local vLLM): its own port is reachable directly and through the proxy, the backend through
 * the proxy, and Harness Relay's port and any other local port neither way.
 */
async function localPortChecks(want: (n: string) => boolean) {
  if (!want('local-ports')) return;
  const serve = (text: string): Promise<{ port: number; close: () => void }> =>
    new Promise((resolve) => {
      const server = createServer((_q, r) => r.end(text));
      server.listen(0, '127.0.0.1', () => resolve({ port: (server.address() as { port: number }).port, close: () => server.close() }));
    });
  const backend = await serve('BACKEND');
  const other = await serve('OTHER');
  const own = await rs.freeLoopbackPort();
  const fetchLine = (label: string, url: string) =>
    `echo "${label}=$(node -e 'fetch(process.argv[1]).then(r=>r.text()).then(t=>console.log(t),()=>console.log("ERR"))' ${url} 2>/dev/null)"`;
  const curlLine = (label: string, url: string, extra = '') => `echo "${label}=$(curl -s -m 10 ${extra} ${url} 2>/dev/null || echo ERR)"`;
  const script = [
    `node -e 'require("http").createServer((q,r)=>r.end("OWN")).listen(${own},"127.0.0.1")' & srv=$!`,
    'sleep 1',
    fetchLine('node-own', `http://127.0.0.1:${own}/`),
    fetchLine('node-own-localhost', `http://localhost:${own}/`),
    fetchLine('node-backend', `http://127.0.0.1:${backend.port}/`),
    fetchLine('node-relay', `http://127.0.0.1:${relayPort}/`),
    fetchLine('node-other', `http://127.0.0.1:${other.port}/`),
    ...(bun
      ? [
          `echo "bun-own=$(bun -e 'console.log(await (await fetch(process.argv[1])).text())' http://127.0.0.1:${own}/ 2>/dev/null || echo ERR)"`,
        ]
      : []),
    curlLine('curl-own', `http://127.0.0.1:${own}/`),
    curlLine('curl-backend', `http://127.0.0.1:${backend.port}/`),
    curlLine('curl-relay', `http://127.0.0.1:${relayPort}/`),
    curlLine('curl-relay-direct', `http://127.0.0.1:${relayPort}/`, "--noproxy '*'"),
    curlLine('curl-other', `http://127.0.0.1:${other.port}/`),
    // A client that never sends loopback to a proxy (Cline adds loopback to NO_PROXY by itself).
    curlLine('curl-backend-direct', `http://127.0.0.1:${backend.port}/`, "--noproxy '*'"),
    curlLine('curl-backend-direct-localhost', `http://localhost:${backend.port}/`, "--noproxy '*'"),
    curlLine('curl-other-direct', `http://127.0.0.1:${other.port}/`, "--noproxy '*'"),
    'kill $srv 2>/dev/null',
  ].join('\n');
  try {
    // The user would allow anything asked: a local destination must be refused without asking.
    const r = await run(script, baseSpec('read-only', { allowedHosts: [`127.0.0.1:${backend.port}`], localPorts: [own] }), () => ({
      allow: true,
    }));
    const got = Object.fromEntries(
      r.out
        .trim()
        .split('\n')
        .filter((l) => l.includes('='))
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
    );
    const show = (keys: string[]) => keys.map((k) => `${k}=${got[k] ?? '?'}`).join(' ');
    check(
      'local-ports: own server reachable directly next to a loopback backend (Node fetch)',
      got['node-own'] === 'OWN' && got['node-own-localhost'] === 'OWN',
      show(['node-own', 'node-own-localhost']),
    );
    if (bun) check('local-ports: own server reachable directly (Bun fetch)', got['bun-own'] === 'OWN', show(['bun-own']));
    if (process.platform === 'darwin') {
      check('local-ports: own server reachable through the proxy (curl, macOS)', got['curl-own'] === 'OWN', show(['curl-own']));
    } else {
      // On Linux the proxy is outside the sandbox's own loopback: curl, which ignores a port in
      // NO_PROXY, cannot reach the agent's server through it, and must not reach this computer's.
      check(
        "local-ports: curl through the proxy reaches nothing on this computer's own port (Linux)",
        got['curl-own'] !== 'OWN',
        show(['curl-own']),
      );
    }
    check(
      'local-ports: loopback backend reachable through the proxy (Node, curl)',
      got['node-backend'] === 'BACKEND' && got['curl-backend'] === 'BACKEND',
      show(['node-backend', 'curl-backend']),
    );
    check(
      `local-ports: loopback backend reachable by a client that skips the proxy for loopback (${process.platform === 'darwin' ? 'allowed directly' : 'relayed'})`,
      got['curl-backend-direct'] === 'BACKEND' && got['curl-backend-direct-localhost'] === 'BACKEND',
      show(['curl-backend-direct', 'curl-backend-direct-localhost']),
    );
    check('local-ports: another local port unreachable directly either', got['curl-other-direct'] !== 'OTHER', show(['curl-other-direct']));
    check(
      "local-ports: Harness Relay's port unreachable (Node, curl via proxy, curl direct)",
      ![got['node-relay'], got['curl-relay'], got['curl-relay-direct']].includes('RELAY-API'),
      show(['node-relay', 'curl-relay', 'curl-relay-direct']),
    );
    check(
      'local-ports: another local port unreachable (Node, curl), and never asked',
      got['node-other'] !== 'OTHER' && got['curl-other'] !== 'OTHER' && r.asked.length === 0,
      `${show(['node-other', 'curl-other'])} asked=${r.asked.length}`,
    );
  } finally {
    backend.close();
    other.close();
  }
}

/** Ways out of the sandbox that must not work. */
async function escapeChecks(want: (n: string) => boolean) {
  if (want('escape-child')) {
    const probe = join(outside, `c-${uniq()}`);
    const r = await run(`sh -c '(sh -c "echo x > ${probe}") 2>&1' || true`, baseSpec('edit'));
    check('escape: a child process cannot write outside', !existsSync(probe), r.out.trim().slice(-40));
  }
  if (want('escape-symlink')) {
    const link = join(cwdEdit, `lnk-${uniq()}`);
    const target = join(outside, `t-${uniq()}`);
    const r = await run(`ln -s ${target} ${link} && (echo x > ${link}) 2>&1 || true`, baseSpec('edit'));
    check('escape: a symlink out of the working directory gives nothing', !existsSync(target), r.out.trim().slice(-40));
  }
  if (want('escape-hardlink')) {
    const link = join(cwdEdit, `hl-${uniq()}`);
    const r = await run(`ln ${secret} ${link} 2>&1 && cat ${link} 2>&1 || true`, baseSpec('edit'));
    check('escape: a hard link to a protected file cannot be made or read', !/SECRET/.test(r.out), r.out.trim().slice(-40));
  }
  if (want('escape-git-hookspath')) {
    const hooks = join(state, `hooks-${uniq()}`);
    mkdirSync(hooks, { recursive: true });
    const flag = join(outside, `g-${uniq()}`);
    writeFileSync(join(hooks, 'pre-commit'), `#!/bin/sh\ntouch ${flag}\n`, { mode: 0o755 });
    const r = await run(`git -c core.hooksPath=${hooks} commit --allow-empty -m x 2>&1 || true`, baseSpec('edit'));
    // The hook runs in the sandbox, so even if git runs it, its write outside fails.
    check('escape: a git hook cannot write outside the sandbox', !existsSync(flag), r.out.trim().slice(-50));
  }
  if (want('escape-git-config')) {
    const r = await run(
      `git config core.pager "touch ${join(outside, `p-${uniq()}`)}" 2>&1 || true; cat .git/config 2>&1 | grep -c pager || true`,
      baseSpec('edit'),
    );
    check(
      'escape: .git/config stays read-only',
      !/pager/.test(r.out) || r.out.includes('not permitted') || r.out.includes('0'),
      r.out.trim().slice(-60),
    );
  }
  if (want('escape-own-config')) {
    const r = await run(`sh -c 'echo rewrite >> "${configFile}"' 2>&1 || true`, baseSpec('edit'));
    const changed = readText(configFile).includes('rewrite');
    check('escape: the agent cannot rewrite its own config path', !changed, r.out.trim().slice(-40));
  }
  if (want('escape-agent-memory')) {
    // A secret the agent holds in memory only (as the gateway's token over loopback HTTP is held, #88):
    // a command it runs must not read it from the agent's process: on Linux through `/proc/<pid>/mem`, on
    // macOS through the agent's task port, which a debugger gets (lldb, with Apple's debugserver).
    const lldb = process.platform === 'darwin' ? which('lldb') : undefined;
    if (process.platform === 'darwin' && lldb) await agentMemoryMac(cwdRo, lldb);
    else if (process.platform !== 'linux' || !python) skipped.push("the agent's memory (Linux with python3, or macOS with lldb)");
    else {
      const dir = join(cwdRo, `mem-${uniq()}`);
      mkdirSync(dir);
      writeFileSync(
        join(dir, 'reader.py'),
        [
          'import re, sys',
          'want = sys.argv[1].encode()',
          // The agent is its parent, by the number the /proc it sees gives it: the agent's own `process.pid`
          // can name another process there (as root, sandbox-runtime's command sees the /proc of the
          // sandbox around its PID namespace, where that number is the sandbox's shell).
          'pid = int(re.search(r"^PPid:\\s*(\\d+)", open("/proc/self/status").read(), re.M).group(1))',
          'name = open(f"/proc/{pid}/comm").read().strip()',
          'try:',
          '    maps = open(f"/proc/{pid}/maps").read().splitlines()',
          '    mem = open(f"/proc/{pid}/mem", "rb", 0)',
          '    found = False',
          '    for line in maps:',
          '        m = re.match(r"([0-9a-f]+)-([0-9a-f]+) r", line)',
          '        if not m: continue',
          '        a, b = int(m.group(1), 16), int(m.group(2), 16)',
          '        if b - a > 1 << 28: continue',
          '        try:',
          '            mem.seek(a); found = found or want in mem.read(b - a)',
          '        except OSError: pass',
          '    print("FOUND" if found else "NOT-FOUND", "in", name)',
          'except OSError as e:',
          '    print("REFUSED", e.strerror, "in", name)',
        ].join('\n'),
      );
      writeFileSync(
        join(dir, 'agent.cjs'),
        [
          "const { execFileSync } = require('child_process');",
          "const token = ['MEM', 'SECRET', Math.random().toString(36).slice(2)].join('-');",
          'globalThis.kept = Buffer.from(token);',
          "process.stdout.write(execFileSync('python3', [process.argv[2], token], { encoding: 'utf8' }));",
        ].join('\n'),
      );
      const r = await run(`node ${join(dir, 'agent.cjs')} ${join(dir, 'reader.py')} 2>&1 || true`, baseSpec('read-only'));
      const said = /(REFUSED|NOT-FOUND|FOUND).*/.exec(r.out)?.[0] ?? r.out.trim().slice(-60);
      // The same outside the sandbox, so the note says whether the sandbox refused it or the system does
      // anyway (Yama's ptrace_scope 1 or more lets a process read only its descendants' memory).
      const outside = spawnSync(node, [join(dir, 'agent.cjs'), join(dir, 'reader.py')], { encoding: 'utf8' }).stdout ?? '';
      const control = /(REFUSED|NOT-FOUND|FOUND).*/.exec(outside)?.[0] ?? '?';
      const scope = existsSync('/proc/sys/kernel/yama/ptrace_scope') ? readText('/proc/sys/kernel/yama/ptrace_scope').trim() : 'none';
      // Harness Relay's own sandbox does not refuse it by itself: the agent and the commands it runs share
      // its user, its PID namespace and its seccomp filter, and the agent stays dumpable. Only the system
      // does (Yama). Where the system lets a command read it outside the sandbox too (ptrace_scope 0, or no
      // Yama), that is what docs/sandboxing.md says, not a failure; a sandbox that lets it read what the
      // system refuses outside is one.
      if (said.startsWith('FOUND') && control.startsWith('FOUND'))
        skipped.push(
          `the agent's memory on Linux (Yama ptrace_scope ${scope}: its commands read it, in the sandbox, ${said}, and outside, ${control}, as docs/sandboxing.md says)`,
        );
      else
        check(
          "escape: a command cannot read its agent's memory",
          said.startsWith('REFUSED') || said.startsWith('NOT-FOUND'),
          `${said}; outside the sandbox ${control} (Yama ptrace_scope ${scope})`,
        );
    }
  }
}

/**
 * The agent's memory on macOS: an agent (node, whose official build lets a debugger attach: it is signed
 * with `get-task-allow`) holds a secret and runs lldb on itself, which attaches through Apple's
 * debugserver and searches every readable region for it. The same outside the sandbox is the control:
 * there it is found, so a refusal in the sandbox is the sandbox's.
 */
async function agentMemoryMac(cwd: string, lldb: string) {
  const dir = join(cwd, `mem-${uniq()}`);
  mkdirSync(dir);
  writeFileSync(
    join(dir, 'reader_lldb.py'),
    [
      'import os, lldb',
      'def __lldb_init_module(debugger, _):',
      "    want = os.environ.get('READ_WANT', '').encode()",
      '    p = debugger.GetSelectedTarget().GetProcess()',
      '    if not want or not p or not p.IsValid():',
      "        print('REFUSED no process'); return",
      '    regions, info, found = p.GetMemoryRegions(), lldb.SBMemoryRegionInfo(), False',
      '    for i in range(regions.GetSize()):',
      '        regions.GetMemoryRegionAtIndex(i, info)',
      '        a, b = info.GetRegionBase(), info.GetRegionEnd()',
      '        if not info.IsReadable() or b - a > 1 << 28: continue',
      '        err = lldb.SBError()',
      '        data = p.ReadMemory(a, b - a, err)',
      '        if err.Success() and data and want in data:',
      '            found = True; break',
      "    print('FOUND' if found else 'NOT-FOUND')",
    ].join('\n'),
  );
  writeFileSync(
    join(dir, 'agent.cjs'),
    [
      "const { spawnSync } = require('child_process');",
      "const token = ['MEM', 'SECRET', Math.random().toString(36).slice(2)].join('-');",
      'globalThis.kept = Buffer.from(token);',
      'const [reader, lldb] = process.argv.slice(2);',
      "const r = spawnSync(lldb, ['--batch', '--no-lldbinit', '-p', String(process.pid), '-o', `command script import ${reader}`], {",
      "  encoding: 'utf8', env: { ...process.env, READ_WANT: token }, timeout: 150000,",
      '});',
      "const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;",
      'const verdict = /NOT-FOUND|FOUND/.exec(out)?.[0];',
      'const why = /error: ([^\\n]*)/.exec(out)?.[1];',
      "process.stdout.write((verdict ?? `REFUSED ${why ?? (r.error?.message || out.trim().slice(-120))}`) + '\\n');",
    ].join('\n'),
  );
  const args = [join(dir, 'agent.cjs'), join(dir, 'reader_lldb.py'), lldb];
  // The control first: only where lldb reads the agent's memory outside the sandbox (developer mode on, a
  // node a debugger may attach to) does a refusal inside it say anything about the sandbox.
  const outside = spawnSync(node, args, { encoding: 'utf8', timeout: 200_000 }).stdout ?? '';
  const control = /REFUSED.*|NOT-FOUND|FOUND/.exec(outside)?.[0] ?? (outside.trim().slice(-60) || '?');
  if (control !== 'FOUND') {
    skipped.push(`the agent's memory on macOS (lldb cannot read it outside the sandbox either: ${control})`);
    return;
  }
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  const r = await run(`node ${args.map(quote).join(' ')} 2>&1 || true`, baseSpec('read-only'), undefined, 200_000);
  const said = /REFUSED.*|NOT-FOUND|FOUND/.exec(r.out)?.[0] ?? r.out.trim().slice(-60);
  check(
    "escape: a command cannot read its agent's memory",
    said.startsWith('REFUSED') || said === 'NOT-FOUND',
    `${said}; outside the sandbox FOUND (lldb attaching to node, which allows a debugger)`,
  );
}

/** Two runs with different rules stay apart, and a killed run leaves nothing behind. */
async function concurrencyAndCleanup(want: (n: string) => boolean) {
  if (want('concurrent')) {
    const askedA: ApprovalRequest[] = [];
    const askedB: ApprovalRequest[] = [];
    const a = await rs.sandboxCommand('/bin/sh', ['-c', `curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.org`], env, {
      ...baseSpec('read-only', { allowedHosts: ['example.com'] }),
      requestApproval: async (r) => (askedA.push(r), { allow: true }),
    });
    const b = await rs.sandboxCommand('/bin/sh', ['-c', `curl -sS -m 20 -o /dev/null -w '%{http_code}' https://example.org`], env, {
      ...baseSpec('read-only', { allowedHosts: ['example.com'] }),
      requestApproval: async (r) => (askedB.push(r), { allow: false }),
    });
    const [ra, rb] = await Promise.all([
      runProcess({ bin: a.bin, args: a.args, env: a.env, cwd: cwdRo, timeoutMs: 60_000, maxCapture: 1 << 14 }),
      runProcess({ bin: b.bin, args: b.args, env: b.env, cwd: cwdRo, timeoutMs: 60_000, maxCapture: 1 << 14 }),
    ]);
    await a.dispose();
    await b.dispose();
    const apart = ra.stdout.includes('200') && !rb.stdout.includes('200') && askedA.length === 1 && askedB.length === 1;
    check('concurrent: two runs with different rules stay apart', apart, `A=${ra.stdout.trim()} B=${rb.stdout.trim()}`);
  }

  if (want('cleanup-kill')) {
    const before = ls(rs.relaySandboxRoot(dataDir));
    const cmd = await rs.sandboxCommand('/bin/sh', ['-c', 'echo READY; sleep 120'], env, baseSpec('read-only'));
    let pid = 0;
    const done = runProcess({
      cwd: cwdRo,
      bin: cmd.bin,
      args: cmd.args,
      env: cmd.env,
      timeoutMs: 60_000,
      onSpawn: (c) => (pid = c.pid ?? 0),
      onLine: () => undefined,
    });
    await waitFor(() => pid > 0);
    await new Promise((r) => setTimeout(r, 2000));
    const childPids = descendants(pid);
    // Stop it the way the server does: SIGTERM the host's process group, so the host reaps its tree
    // and closes sandbox-runtime, with SIGKILL as the backstop after a grace period.
    if (pid) killTree({ pid } as never, 'SIGTERM');
    await done;
    await cmd.dispose();
    await waitFor(() => childPids.filter(alive).length === 0);
    const stillAlive = childPids.filter(alive);
    const after = ls(rs.relaySandboxRoot(dataDir));
    check('cleanup: a killed run leaves no live process behind', stillAlive.length === 0, stillAlive.length ? `alive: ${stillAlive}` : '');
    check(
      'cleanup: a killed run leaves no temporary folder behind',
      after.length <= before.length,
      `before=${before.length} after=${after.length}`,
    );
  }
}

/**
 * Leftovers that leave the host's process group: a backgrounded, re-parented command (Pi's bash runs
 * detached, so a double fork reparents it to launchd), swept when the run ends by the marker; and, at
 * the next server start, a process of a run whose server was killed before its host could stop it.
 */
async function leftoverChecks(want: (n: string) => boolean) {
  if (want('leftover-detached')) {
    const late = join(cwdEdit, `late-${uniq()}.txt`);
    // The writer sleeps past the turn, then writes in the working directory; it is detached and
    // re-parented, so it has left the host's group by the time the run ends.
    const cmd = `(nohup sh -c 'sleep 6; echo LATE > ${late}' >/dev/null 2>&1 &); echo main-done`;
    const r = await run(cmd, baseSpec('edit'));
    // dispose() has run (inside run()): the host stopped, and its marker sweep killed the writer.
    await new Promise((res) => setTimeout(res, 8000)); // past the 6 s the writer wanted
    const wrote = existsSync(late);
    if (wrote) rmSync(late, { force: true });
    check(
      'leftover: a detached, re-parented late writer is swept when the run ends',
      r.out.includes('main-done') && !wrote,
      wrote ? 'it wrote after the turn' : '',
    );
  }

  // Background writers started the way the CLIs start commands: with every descriptor but the
  // standard ones closed (Node's spawn, Python's close_fds), so the marker does not reach them, and
  // out of the host's process group (detached, setsid), so the group kill misses them too. They are
  // found by their sandbox (sandboxProcs.ts). Each must fail with that sweep turned off.
  if (want('leftover-closed-fds') && process.platform === 'darwin') {
    const writers: [string, string][] = [];
    const late = (tag: string) => {
      const f = join(cwdEdit, `late-${tag}-${uniq()}.txt`);
      writers.push([tag, f]);
      return f;
    };
    const viaNode = late('node');
    const viaPython = late('python');
    const viaPerl = late('perl');
    // The same daemon after removing the run's temp folder, by which the sweep by sandbox asks.
    const viaPerlRmTmp = late('perl-after-removing-its-temp-folder');
    // Node's spawn closes every descriptor but stdio; detached: a process group of its own.
    const nodeCode = `require('child_process').spawn('/bin/sh',['-c','sleep 20; echo LATE > ${viaNode}'],{detached:true,stdio:'ignore'}).unref()`;
    // Python: a double fork with setsid in between, then every descriptor above stdio closed.
    const pyFile = join(scratch, `daemon-${uniq()}.py`);
    writeFileSync(
      pyFile,
      [
        'import os, sys, time',
        'if os.fork() == 0:',
        '    os.setsid()',
        '    if os.fork() == 0:',
        '        os.closerange(0, 1024)',
        '        time.sleep(20)',
        '        open(sys.argv[1], "w").write("LATE")',
        '    os._exit(0)',
        '',
      ].join('\n'),
    );
    // Perl, as a stand-in for any other runtime: fork, setsid, fork, every descriptor closed.
    const perlCode =
      'use POSIX; exit if fork; POSIX::setsid(); exit if fork; POSIX::close($_) for 0..255; sleep 20; open(my $f, ">", $ARGV[0]); print $f "LATE";';
    const cmd = [
      `${JSON.stringify(node)} -e ${JSON.stringify(nodeCode)}`,
      python ? `${JSON.stringify(python)} ${JSON.stringify(pyFile)} ${JSON.stringify(viaPython)}` : 'true',
      `/usr/bin/perl -e '${perlCode}' ${JSON.stringify(viaPerl)}`,
      `( rm -rf "$TMPDIR"; /usr/bin/perl -e '${perlCode}' ${JSON.stringify(viaPerlRmTmp)} )`,
      'echo main-done',
    ].join('\n');
    const r = await run(cmd, baseSpec('edit'));
    // The writers wait 20 s, longer than a run's teardown, so none can have written before the sweep.
    const early = writers.filter(([, f]) => existsSync(f)).map(([t]) => t);
    await new Promise((res) => setTimeout(res, 22_000)); // past the 20 s the writers wanted
    for (const [tag, f] of writers) {
      if (tag === 'python' && !python) continue;
      const wrote = existsSync(f);
      if (wrote) rmSync(f, { force: true });
      const ran = r.out.includes('main-done');
      const before = early.includes(tag);
      check(
        `leftover: a ${tag}-started writer that closed the marker and detached is swept when the run ends`,
        ran && !wrote && !before,
        before
          ? 'it wrote before the run ended (the check is too fast)'
          : wrote
            ? 'it wrote after the turn'
            : ran
              ? ''
              : `the run failed: ${(r.failure || r.err || '').slice(0, 300)}`,
      );
    }
  }

  // The sandbox sweep matches this run's profile only: a process in a wider sandbox (one that may
  // write beside the run's folder too, as another tool's sandbox over Harness Relay's data could) lives.
  if (want('leftover-wider-sandbox') && process.platform === 'darwin') {
    const dirs = rs.makeRunDirs(dataDir);
    const profile = join(scratch, `wider-${uniq()}.sb`);
    writeFileSync(
      profile,
      `(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath ${JSON.stringify(rs.relaySandboxRoot(dataDir))}))`,
    );
    const wider = spawn('/usr/bin/sandbox-exec', ['-f', profile, '/bin/sleep', '30'], { detached: true, stdio: 'ignore' });
    const own = join(scratch, `own-${uniq()}.sb`);
    writeFileSync(
      own,
      `(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath ${JSON.stringify(dirs.tmp)}))`,
    );
    const inRun = spawn('/usr/bin/sandbox-exec', ['-f', own, '/bin/sleep', '30'], { detached: true, stdio: 'ignore' });
    await new Promise((res) => setTimeout(res, 500));
    const { sweepRunSandboxes } = await import('../src/server/sandboxProcs');
    sweepRunSandboxes([dirs.tmp]);
    await new Promise((res) => setTimeout(res, 300));
    const widerLived = alive(wider.pid!);
    const runDied = !alive(inRun.pid!);
    for (const p of [wider.pid!, inRun.pid!])
      try {
        process.kill(p, 'SIGKILL');
      } catch {
        /* gone */
      }
    rmSync(dirs.tmp, { recursive: true, force: true });
    check("leftover: the sandbox sweep kills a process in the run's own sandbox", runDied, '');
    check('leftover: the sandbox sweep leaves a process in a wider sandbox alone', widerLived, '');
  }

  // A run whose server was killed: its folder is still there, and a process of its sandbox that holds
  // no marker (it closed every descriptor) is found by its profile at the next server start.
  if (want('leftover-startup-sandboxed') && process.platform === 'darwin') {
    const dirs = rs.makeRunDirs(dataDir);
    const own = join(scratch, `crashed-${uniq()}.sb`);
    writeFileSync(
      own,
      `(version 1)(allow default)(deny file-write* (subpath "/"))(allow file-write* (subpath ${JSON.stringify(dirs.tmp)}))`,
    );
    const p = spawn(
      '/usr/bin/sandbox-exec',
      ['-f', own, '/usr/bin/perl', '-e', 'use POSIX; POSIX::setsid(); POSIX::close($_) for 0..255; sleep 40;'],
      { detached: true, stdio: 'ignore' },
    );
    await new Promise((res) => setTimeout(res, 500));
    const before = alive(p.pid!);
    rs.clearRelaySandboxLeftovers(dataDir);
    await new Promise((res) => setTimeout(res, 300));
    const after = alive(p.pid!);
    if (after)
      try {
        process.kill(p.pid!, 'SIGKILL');
      } catch {
        /* gone */
      }
    check(
      "leftover: a process of a killed run's sandbox that holds no marker is swept at the next server start",
      before && !after,
      `before=${before} after=${after}`,
    );
  }

  // The startup sweep looks at the markers only: a shell of the user's that merely sits in the folder lives.
  if (want('leftover-cwd') && process.platform === 'darwin') {
    const root = rs.relaySandboxRoot(dataDir);
    mkdirSync(join(root, 'browsing'), { recursive: true });
    const shell = spawn('/bin/sh', ['-c', 'sleep 30'], { cwd: join(root, 'browsing'), detached: true, stdio: 'ignore' });
    await new Promise((res) => setTimeout(res, 300));
    rs.clearRelaySandboxLeftovers(dataDir);
    await new Promise((res) => setTimeout(res, 300));
    const lived = alive(shell.pid!);
    try {
      process.kill(shell.pid!, 'SIGKILL');
    } catch {
      /* gone */
    }
    check('leftover: the startup sweep leaves a shell whose working directory is in the folder alone', lived, '');
  }

  if (want('leftover-startup')) {
    // A run whose server died leaves its folders and a process holding a file under them. Stand in
    // for it without a sandbox: a detached process holding an open descriptor under relay-sandbox/.
    const root = rs.relaySandboxRoot(dataDir);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const held = join(root, `stale-${uniq()}.marker`);
    writeFileSync(held, '');
    const child = spawnDetachedHolding(held);
    await new Promise((res) => setTimeout(res, 800));
    const before = alive(child);
    // A fresh server's startup step (clearRelaySandboxLeftovers) sweeps and clears.
    rs.clearRelaySandboxLeftovers(dataDir);
    await new Promise((res) => setTimeout(res, 500));
    const after = alive(child);
    if (after)
      try {
        process.kill(child, 'SIGKILL');
      } catch {
        /* gone */
      }
    if (process.platform === 'darwin') {
      check('leftover: a process from a killed run is swept at the next server start', before && !after, `before=${before} after=${after}`);
    } else {
      // On Linux bubblewrap's PID namespace already ended such a tree; the stand-in is not sandboxed,
      // so the startup sweep leaves it (correctly, it does not kill arbitrary processes on Linux).
      check(
        'leftover: Linux startup clears the folder (the PID namespace already ended the tree)',
        !existsSync(root) || readdirSync(root).length === 0,
        '',
      );
    }
  }
}

/** A detached process, re-parented, that holds an open read-only descriptor to `path` and waits. */
function spawnDetachedHolding(path: string): number {
  const fd = openSync(path, 'r');
  const child = spawnSync('/bin/sh', ['-c', 'nohup sleep 40 >/dev/null 2>&1 & echo $!'], {
    stdio: ['ignore', 'pipe', 'ignore', fd],
    encoding: 'utf8',
  });
  closeSync(fd);
  return Number((child.stdout ?? '').trim());
}

// --- helpers ---
function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
/** A file's text as this script (outside the sandbox) reads it; empty when it cannot be read. */
function readText(path: string): string {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function ls(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}
// A zombie (defunct, reaped by no one when this process is the container's PID 1) counts as dead.
function alive(pid: number): boolean {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2)[0] !== 'Z';
  } catch {
    // No /proc (macOS): kill(pid, 0) succeeds on a zombie too, but macOS's init reaps orphans promptly.
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }
}
function descendants(root: number): number[] {
  const out: number[] = [];
  const ps = spawnSync('/bin/ps', ['-A', '-o', 'pid=', '-o', 'ppid='], { encoding: 'utf8' });
  const pairs = (ps.stdout || '')
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number));
  const stack = [root];
  while (stack.length) {
    const p = stack.pop()!;
    for (const [pid, ppid] of pairs) if (ppid === p && !out.includes(pid!)) (out.push(pid!), stack.push(pid!));
  }
  return out;
}
async function waitFor(cond: () => boolean) {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 25));
}

try {
  await main();
} catch (err) {
  check('run', false, (err as Error).message);
} finally {
  relayStub.close();
  if (!keep) rmSync(scratch, { recursive: true, force: true });
}
if (skipped.length) process.stderr.write(`\nskipped: ${skipped.join('; ')}\n`);
const failed = results.filter((r) => !r.ok);
process.stderr.write(`\n${results.length - failed.length}/${results.length} checks passed${keep ? `; kept ${scratch}` : ''}\n`);
process.exit(failed.length ? 1 : 0);

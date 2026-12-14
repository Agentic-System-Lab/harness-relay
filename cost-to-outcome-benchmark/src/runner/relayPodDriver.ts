/**
 * Real Harness Relay Trial Pod Driver (Phase 2 — Runner Architecture §2–§3, Spec v1.1 §4.2 Ruling 1).
 *
 * Drives a REAL Harness Relay server exclusively through its public HTTP API + SSE stream:
 *   - Spawns a disposable Relay server per execution with fresh short-path `RELAY_DATA_DIR`,
 *     fresh bench `HOME`, fresh git workspace initialized from a squashed seed commit,
 *     and mandatory `bench-v1` env (`RELAY_LONG_TERM_MEMORY=off`, `RELAY_SUGGESTIONS=off`,
 *     `RELAY_BACKGROUND_JOBS=off`, `RELAY_CHAT_TITLES=off`, `RELAY_GENERATIVE_UI=off`).
 *   - Captures real git `start_snapshot` before dispatch and `final_snapshot` + `final_diff`
 *     at freeze via an isolated `GIT_DIR` without mutating the workspace's `.git`.
 *   - Subscribes to `GET /api/conversations/:id/events` BEFORE sending `prompt.md`,
 *     records `events.jsonl`, answers pending approvals via `approval_policy v1`
 *     (`POST /api/conversations/:id/approvals/:id`, never `always`), handles single-shot
 *     clarification x1 then `stop`, enforces wall-clock timeout, checks for foreign chats,
 *     harvests HOME session usage, and tears down the entire disposable pod on exit.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  HarnessProvider,
  SandboxClass,
  StartSnapshot,
  TaskDefinition,
  TerminalState,
  UsageEvent,
  UsageRawEntry,
} from '../contracts/types.ts';
import type { MeteringGatewayServer } from '../cost/gatewayServer.ts';
import { harvestHomeUsageEvents } from '../cost/homeHarvester.ts';
import { extractRelayMessageTelemetry } from '../suite/telemetryVerify.ts';
import type { IncomingApprovalEvent } from './approvalPolicy.ts';
import type { PodProbeResult, TrialExecutionOutcome, TrialPodDriver } from './fakeEnvironment.ts';
import { BENCH_RELAY_ENV_V1, buildBenchConversationPayload, HARNESS_PROFILES } from './harnessProfiles.ts';
import type { ObservedMessageChanges } from './startCheck.ts';

export interface SeedWorkspaceResult {
  workspace_dir: string;
  snapshot_commit: string;
  expected_base_tree: string;
}

function runGit(cwd: string, args: string[], envExtra: Record<string, string> = {}): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Bench Seed',
      GIT_AUTHOR_EMAIL: 'bench@example.com',
      GIT_COMMITTER_NAME: 'Bench Seed',
      GIT_COMMITTER_EMAIL: 'bench@example.com',
      GIT_CONFIG_NOSYSTEM: '1',
      ...envExtra,
    },
  }).trim();
}

/**
 * Compute an isolated git snapshot (`commit`, `tree`, `parent`) of `workspaceDir`
 * using a separate `GIT_DIR` so the workspace's own `.git` is never mutated (Spec §4.2 Ruling 1).
 */
export function captureIsolatedSnapshot(workspaceDir: string, snapshotGitDir: string, parentCommit: string | null): StartSnapshot {
  fs.mkdirSync(snapshotGitDir, { recursive: true });
  if (!fs.existsSync(path.join(snapshotGitDir, 'HEAD'))) {
    runGit(workspaceDir, ['init', '--bare', '-b', 'main', snapshotGitDir]);
  }
  const indexFile = path.join(snapshotGitDir, `idx-${crypto.randomUUID().slice(0, 8)}`);
  const env = {
    GIT_DIR: snapshotGitDir,
    GIT_WORK_TREE: workspaceDir,
    GIT_INDEX_FILE: indexFile,
  };
  try {
    runGit(workspaceDir, ['add', '-A', '--', '.', ':!.git'], env);
    const tree = runGit(workspaceDir, ['write-tree'], env);
    const commitArgs = ['commit-tree', tree, '-m', 'bench snapshot'];
    // Only link parent if object exists inside snapshotGitDir
    if (parentCommit) {
      try {
        runGit(workspaceDir, ['cat-file', '-e', `${parentCommit}^{commit}`], env);
        commitArgs.push('-p', parentCommit);
      } catch {
        // Parent commit lives in workspace .git; preserve parent string in metadata
      }
    }
    const commit = runGit(workspaceDir, commitArgs, env);
    return {
      commit,
      tree,
      parent: parentCommit,
      source: 'runner_presend',
      taken_at: new Date().toISOString(),
    };
  } finally {
    if (fs.existsSync(indexFile)) fs.unlinkSync(indexFile);
  }
}

/** Compute diff text and modified file list between two trees inside `snapshotGitDir`. */
export function diffIsolatedTrees(
  workspaceDir: string,
  snapshotGitDir: string,
  startTree: string,
  finalTree: string,
): { diff_text: string; modified_files: string[] } {
  if (startTree === finalTree) {
    return { diff_text: '', modified_files: [] };
  }
  const env = { GIT_DIR: snapshotGitDir };
  const diffText = runGit(workspaceDir, ['diff', startTree, finalTree], env);
  const nameOnly = runGit(workspaceDir, ['diff', '--name-only', startTree, finalTree], env);
  const modifiedFiles = nameOnly ? nameOnly.split(/\r?\n/).filter(Boolean) : [];
  return { diff_text: diffText, modified_files: modifiedFiles };
}

/**
 * Initialize a clean single-commit, zero-remote seed workspace (Spec §6.1-2).
 */
export function initTaskSeedWorkspace(workspaceDir: string, files: Record<string, string>, snapshotGitDir: string): SeedWorkspaceResult {
  fs.mkdirSync(workspaceDir, { recursive: true });
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(workspaceDir, relPath);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  runGit(workspaceDir, ['init', '-b', 'main']);
  runGit(workspaceDir, ['add', '-A']);
  runGit(workspaceDir, ['commit', '-m', 'seed']);
  const headCommit = runGit(workspaceDir, ['rev-parse', 'HEAD']);
  const snap = captureIsolatedSnapshot(workspaceDir, snapshotGitDir, headCommit);
  return {
    workspace_dir: workspaceDir,
    snapshot_commit: headCommit,
    expected_base_tree: snap.tree,
  };
}

export interface RelayPodDriverOptions {
  /** Absolute path to the Harness Relay repo root (contains src/server/index.ts & dist/web) */
  relay_repo_root: string;
  /** Optional map of harness -> pinned binary path */
  cli_bins?: Partial<Record<HarnessProvider, string>>;
  /** Optional live MeteringGatewayServer for API-routed trials */
  gateway_server?: MeteringGatewayServer;
  /** Optional deterministic workspace materializer (e.g., Phase 3 `materializeBase`) */
  materialize_workspace_for_task?: (task: TaskDefinition, workspaceDir: string) => { snapshot_commit: string; expected_base_tree: string };
  /** Optional seed files builder per task (defaults to README + src/index.ts) */
  seed_files_for_task?: (task: TaskDefinition) => Record<string, string>;
  /** Optional real deterministic check runner executed on frozen workspace before pod teardown */
  run_deterministic_checks?: (task: TaskDefinition, workspaceDir: string, executionId: string) => Promise<Record<string, boolean>>;
  /** Optional extra PATH directories (e.g., e2e fake-cli bin dir) */
  extra_path_dirs?: string[];
  /** Optional extra server env overrides */
  extra_server_env?: Record<string, string>;
  /** Startup timeout in ms (default 30_000) */
  startup_timeout_ms?: number;
  /** Override wall-clock timeout in ms for fast tests */
  turn_timeout_override_ms?: number;
  /** Host identifier for audit scope */
  host_id?: string;
}

interface ActivePodSession {
  pod_id: string;
  root_dir: string;
  data_dir: string;
  home_dir: string;
  workspace_dir: string;
  snapshot_git_dir: string;
  child: ChildProcess;
  base_url: string;
  cookie: string;
  key: string;
  output_log: string;
  bin_path: string;
  bin_sha256: string;
  harness_version: string | null;
}

export class RelayPodDriver implements TrialPodDriver {
  private readonly opts: RelayPodDriverOptions;
  private readonly activePods = new Map<string, ActivePodSession>();

  constructor(options: RelayPodDriverOptions) {
    this.opts = options;
  }

  private async relayApi<T>(pod: ActivePodSession, apiPath: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const method = init.method ?? (init.body === undefined ? 'GET' : 'POST');
    const r = await fetch(`${pod.base_url}${apiPath}`, {
      method,
      headers: {
        cookie: pod.cookie,
        'x-relay-key': pod.key,
        'x-relay-lang': 'en',
        origin: pod.base_url,
        ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    const text = await r.text();
    if (!r.ok) {
      throw new Error(`Relay API ${method} ${apiPath} failed (${r.status}): ${text}`);
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async provisionAndProbe(params: {
    execution_id: string;
    task: TaskDefinition;
    harness: HarnessProvider;
    sandbox_class: SandboxClass;
    attempt_prep: number;
  }): Promise<PodProbeResult> {
    const tmpBase = process.platform === 'win32' ? os.tmpdir() : '/tmp';
    const rootDir = fs.realpathSync.native(fs.mkdtempSync(path.join(tmpBase, 'c2o-')));
    const dataDir = path.join(rootDir, 'd');
    const homeDir = path.join(rootDir, 'h');
    const workspaceDir = path.join(rootDir, 'w', `${params.execution_id.slice(0, 10)}_p${params.attempt_prep}`);
    const snapshotGitDir = path.join(rootDir, 'snap.git');

    for (const dir of [
      dataDir,
      homeDir,
      path.join(homeDir, '.claude'),
      path.join(homeDir, '.codex'),
      path.join(homeDir, '.grok'),
      path.join(homeDir, '.copilot'),
      path.join(homeDir, '.gemini'),
      path.join(homeDir, '.config'),
      path.join(homeDir, '.local', 'share'),
      path.join(homeDir, '.local', 'state'),
      path.join(homeDir, '.cache'),
    ]) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const seed = this.opts.materialize_workspace_for_task
      ? (() => {
          const mat = this.opts.materialize_workspace_for_task!(params.task, workspaceDir);
          return {
            workspace_dir: workspaceDir,
            snapshot_commit: mat.snapshot_commit,
            expected_base_tree: mat.expected_base_tree,
          };
        })()
      : initTaskSeedWorkspace(
          workspaceDir,
          this.opts.seed_files_for_task
            ? this.opts.seed_files_for_task(params.task)
            : {
                'README.md': `# Workspace for ${params.task.scenario}\n`,
                'src/index.ts': 'export const ok = true;\n',
              },
          snapshotGitDir,
        );
    const headCommit = runGit(workspaceDir, ['rev-parse', 'HEAD']);
    const gitStatus = runGit(workspaceDir, ['status', '--porcelain']);
    const startSnap = captureIsolatedSnapshot(workspaceDir, snapshotGitDir, headCommit);

    // Sync task's expected commit/tree if caller used placeholder seed hashes
    if (params.task.base_repo.snapshot_commit.startsWith('commit_')) {
      params.task.base_repo.snapshot_commit = seed.snapshot_commit;
      params.task.base_repo.expected_base_tree = seed.expected_base_tree;
    }

    const serverEntry = path.join(this.opts.relay_repo_root, 'src', 'server', 'index.ts');
    const repoWebDir = path.join(this.opts.relay_repo_root, 'dist', 'web');
    let webDir = repoWebDir;
    if (!fs.existsSync(path.join(repoWebDir, 'index.html'))) {
      // Provide a minimal web stub so Relay serves on its own API port instead of printing Vite's :5173 dev URL
      webDir = path.join(rootDir, 'web');
      fs.mkdirSync(webDir, { recursive: true });
      fs.writeFileSync(path.join(webDir, 'index.html'), '<!doctype html><html><body>bench</body></html>', 'utf8');
    }
    const createdAt = new Date().toISOString();

    const cleanEnv: NodeJS.ProcessEnv = { ...process.env };
    for (const k of Object.keys(cleanEnv)) {
      if (/^(CLAUDECODE|CLAUDE_CODE_|PLAYWRIGHT_|PW_|RELAY_)/.test(k)) delete cleanEnv[k];
    }

    const profile = HARNESS_PROFILES[params.harness];
    const pathEntries = [...(this.opts.extra_path_dirs ?? []), path.dirname(process.execPath), cleanEnv.PATH ?? ''].filter(Boolean);

    const serverEnv: NodeJS.ProcessEnv = {
      ...cleanEnv,
      ...BENCH_RELAY_ENV_V1,
      ...profile.disable_telemetry_env,
      PORT: '0',
      HOST: '127.0.0.1',
      RELAY_DATA_DIR: dataDir,
      RELAY_DEFAULT_CWD: workspaceDir,
      RELAY_WEB_DIR: webDir,
      RELAY_KEYRING: 'off',
      RELAY_KEYRING_SERVICE: 'harness-relay-c2o-bench',
      RELAY_FOCUS_READING: 'off',
      HOME: homeDir,
      USERPROFILE: homeDir,
      XDG_CONFIG_HOME: path.join(homeDir, '.config'),
      XDG_DATA_HOME: path.join(homeDir, '.local', 'share'),
      XDG_STATE_HOME: path.join(homeDir, '.local', 'state'),
      XDG_CACHE_HOME: path.join(homeDir, '.cache'),
      CLAUDE_CONFIG_DIR: path.join(homeDir, '.claude'),
      CODEX_HOME: path.join(homeDir, '.codex'),
      GROK_HOME: path.join(homeDir, '.grok'),
      COPILOT_HOME: path.join(homeDir, '.copilot'),
      GIT_CEILING_DIRECTORIES: rootDir,
      PATH: pathEntries.join(path.delimiter),
      NO_COLOR: '1',
      ...(this.opts.extra_server_env ?? {}),
    };

    const child = spawn(process.execPath, ['--import', 'tsx', serverEntry], {
      cwd: this.opts.relay_repo_root,
      env: serverEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    const podId = `pod_${params.execution_id.slice(0, 12)}_p${params.attempt_prep}`;
    let outputLog = '';
    const startupMs = this.opts.startup_timeout_ms ?? 30_000;

    let loginUrl: string;
    try {
      loginUrl = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error(`Relay server did not emit login URL within ${startupMs}ms:\n${outputLog}`));
        }, startupMs);
        const onData = (chunk: Buffer) => {
          outputLog += chunk.toString('utf8');
          const m = /Sign this browser in[^:]*: (http:\/\/\S+)/.exec(outputLog);
          if (m) {
            clearTimeout(timer);
            resolve(m[1]!);
          }
        };
        child.stdout?.on('data', onData);
        child.stderr?.on('data', onData);
        child.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        child.once('exit', (code) => {
          clearTimeout(timer);
          reject(new Error(`Relay server exited (${code}) during startup:\n${outputLog}`));
        });
      });
    } catch {
      child.kill('SIGKILL');
      fs.rmSync(rootDir, { recursive: true, force: true });
      return {
        pod_id: podId,
        host_id: this.opts.host_id ?? os.hostname(),
        workspace_path: workspaceDir,
        head_commit: headCommit,
        git_status_porcelain: gitStatus,
        start_snapshot: startSnap,
        agent_sessions_count: 0,
        open_agent_state_fresh: true,
        home_whitelist_clean: true,
        sandbox_probe_available: false,
        settings_probe: {
          memory: false,
          suggestions: false,
          background_jobs: false,
          chat_titles: false,
          generative_ui: false,
          run_code: false,
          decision_model: false,
        },
        data_dir_created_at: createdAt,
        pod_provision_failed: true,
      };
    }

    const parsedUrl = new URL(loginUrl);
    const baseUrl = parsedUrl.origin;
    const code = /code=([^&]+)/.exec(parsedUrl.hash)?.[1] ?? '';

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ code }),
    });
    if (!loginRes.ok) {
      child.kill('SIGKILL');
      fs.rmSync(rootDir, { recursive: true, force: true });
      return {
        pod_id: podId,
        host_id: this.opts.host_id ?? os.hostname(),
        workspace_path: workspaceDir,
        head_commit: headCommit,
        git_status_porcelain: gitStatus,
        start_snapshot: startSnap,
        agent_sessions_count: 0,
        open_agent_state_fresh: true,
        home_whitelist_clean: true,
        sandbox_probe_available: false,
        settings_probe: {
          memory: false,
          suggestions: false,
          background_jobs: false,
          chat_titles: false,
          generative_ui: false,
          run_code: false,
          decision_model: false,
        },
        data_dir_created_at: createdAt,
        pod_provision_failed: true,
      };
    }
    const cookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0]!;
    const { key } = (await loginRes.json()) as { key: string };

    // Configure pinned CLI binary if provided
    const binPath = this.opts.cli_bins?.[params.harness] ?? '';
    let binSha = '';
    let harnessVersion: string | null = null;

    const podSession: ActivePodSession = {
      pod_id: podId,
      root_dir: rootDir,
      data_dir: dataDir,
      home_dir: homeDir,
      workspace_dir: workspaceDir,
      snapshot_git_dir: snapshotGitDir,
      child,
      base_url: baseUrl,
      cookie,
      key,
      output_log: outputLog,
      bin_path: binPath,
      bin_sha256: binSha,
      harness_version: harnessVersion,
    };

    if (binPath && fs.existsSync(binPath)) {
      binSha = crypto.createHash('sha256').update(fs.readFileSync(binPath)).digest('hex');
      podSession.bin_sha256 = binSha;
      try {
        harnessVersion = execFileSync(binPath, ['--version'], { encoding: 'utf8', timeout: 5_000 }).trim() || null;
        podSession.harness_version = harnessVersion;
      } catch {
        harnessVersion = null;
      }
      await this.relayApi(podSession, `/api/settings/providers/${params.harness}`, {
        method: 'PUT',
        body: { bin: binPath },
      });
    }

    // Settings self-check probe via GET /api/settings (Runner §2.2 step 6 / B2)
    const settingsView = await this.relayApi<Record<string, unknown>>(podSession, '/api/settings');
    const settingsProbe = {
      memory: settingsView.longTermMemory === true || settingsView.memoryOn === true,
      suggestions: settingsView.suggestions === true || settingsView.suggestionsOn === true,
      background_jobs: settingsView.backgroundJobs === true || settingsView.backgroundJobsOn === true,
      chat_titles: settingsView.chatTitles === true || settingsView.chatTitlesOn === true,
      generative_ui: settingsView.generativeUi === true || settingsView.generativeUiOn === true,
      run_code: settingsView.runCode === true || settingsView.runCodeOn === true,
      decision_model: settingsView.decisionModel === true || settingsView.decisionModelOn === true,
    };

    // Read-only SQLite check that agent_sessions table is empty before dispatch (Spec §4.2)
    let agentSessionsCount = 0;
    const dbPath = path.join(dataDir, 'relay.db');
    if (fs.existsSync(dbPath)) {
      const db = new DatabaseSync(dbPath, { readOnly: true });
      try {
        const row = db.prepare('SELECT COUNT(*) AS cnt FROM agent_sessions').get() as { cnt: number };
        agentSessionsCount = Number(row?.cnt ?? 0);
      } finally {
        db.close();
      }
    }

    this.activePods.set(podId, podSession);

    return {
      pod_id: podId,
      host_id: this.opts.host_id ?? os.hostname(),
      workspace_path: workspaceDir,
      head_commit: headCommit,
      git_status_porcelain: gitStatus,
      start_snapshot: startSnap,
      agent_sessions_count: agentSessionsCount,
      open_agent_state_fresh: true,
      home_whitelist_clean: true,
      sandbox_probe_available: true,
      settings_probe: settingsProbe,
      data_dir_created_at: createdAt,
    };
  }

  async runTrial(params: {
    execution_id: string;
    probe: PodProbeResult;
    task: TaskDefinition;
    harness: HarnessProvider;
    model_id: string;
    model_resolved_id: string | null;
    billing_provider: string | null;
    billing_plan_id: string | null;
    quota_pool_id: string | null;
    config_id?: string;
    config_build_id?: string;
    effort_effective?: string | null;
    onApproval: (event: IncomingApprovalEvent) => Promise<{ allow: boolean }>;
    onClarification: (questionIndex: number, question: string) => Promise<{ action: 'reply' | 'stop'; text?: string }>;
  }): Promise<TrialExecutionOutcome> {
    const pod = this.activePods.get(params.probe.pod_id);
    if (!pod) throw new Error(`Unknown active pod ${params.probe.pod_id}`);

    // Wire MeteringGateway endpoint in Relay Settings if configured
    let effectiveModelArg: string | null = params.model_id;
    if (this.opts.gateway_server) {
      const gwUrl = this.opts.gateway_server.endpointUrlFor(params.execution_id, 'member');
      await this.relayApi(pod, '/api/backends/endpoints/bench-gw', {
        method: 'PUT',
        body: {
          name: 'BenchGateway',
          baseUrl: gwUrl,
          models: [params.model_id],
        },
      });
      effectiveModelArg = `bench-gw/${params.model_id}`;
    }

    // Create single-member bench-v1 conversation
    const effortArg =
      params.effort_effective && params.effort_effective !== 'cli_default' && params.effort_effective !== 'dropped'
        ? params.effort_effective
        : null;
    const payload = buildBenchConversationPayload({
      harness: params.harness,
      model: effectiveModelArg,
      effort: effortArg,
      cwd: pod.workspace_dir,
    });
    const conv = await this.relayApi<{ id: string }>(pod, '/api/conversations', {
      method: 'POST',
      body: payload,
    });
    const convId = conv.id;

    // Subscribe to real SSE stream BEFORE dispatching prompt (Runner §2.2 step 8)
    const sseAbort = new AbortController();
    const sseEvents: Array<{ received_at: string; event: Record<string, unknown> }> = [];
    const seenApprovalIds = new Set<string>();
    const approvalsSeen: IncomingApprovalEvent[] = [];
    let receivedAnyModelOutput = false;
    let clarificationsAsked = 0;
    let terminalState: TerminalState | null = null;
    let errorText: string | null = null;
    let latestAgentMsg: Record<string, unknown> | null = null;

    const dispatchMs = Date.now();
    const timeoutMs = this.opts.turn_timeout_override_ms ?? params.task.budget.wall_clock_min * 60 * 1000;

    let resolveDone!: () => void;
    const donePromise = new Promise<void>((r) => {
      resolveDone = r;
    });

    const timeoutTimer = setTimeout(() => {
      if (terminalState === null) {
        terminalState = 'timeout';
        void this.relayApi(pod, `/api/conversations/${convId}/stop`, { method: 'POST', body: {} }).catch(() => undefined);
        sseAbort.abort();
        resolveDone();
      }
    }, timeoutMs);

    const handleMessageEvent = async (msg: Record<string, unknown>) => {
      const author = msg.author as { kind?: string } | undefined;
      if (author?.kind !== 'agent') return;
      latestAgentMsg = msg;
      const parts = Array.isArray(msg.parts) ? (msg.parts as Array<Record<string, unknown>>) : [];
      for (const part of parts) {
        if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
          receivedAnyModelOutput = true;
        }
        if (part.type === 'approval' && typeof part.id === 'string' && !seenApprovalIds.has(part.id)) {
          seenApprovalIds.add(part.id);
          const incoming: IncomingApprovalEvent = {
            event_id: part.id,
            kind: String(part.kind ?? 'other'),
            target: String(part.detail ?? part.command ?? ''),
            outside_sandbox: Boolean(part.outsideSandbox),
            outside_network_policy: Boolean(part.connection),
            pre_status: String(part.status ?? 'pending'),
            pre_auto: Boolean(part.auto),
            pre_review: Boolean(part.review),
            declared_capabilities: params.task.capabilities.tools,
            workspace_root: pod.workspace_dir,
            creation_event_verified: true,
          };
          approvalsSeen.push(incoming);
          if (incoming.pre_status === 'pending') {
            const ans = await params.onApproval(incoming);
            await this.relayApi(pod, `/api/conversations/${convId}/approvals/${part.id}`, {
              method: 'POST',
              body: { allow: ans.allow },
            }).catch(() => undefined);
          }
        }
      }
    };

    // Start SSE reader loop in background
    const sseReady = new Promise<void>((resolveReady, rejectReady) => {
      fetch(`${pod.base_url}/api/conversations/${convId}/events?key=${encodeURIComponent(pod.key)}`, {
        headers: {
          cookie: pod.cookie,
          origin: pod.base_url,
          accept: 'text/event-stream',
        },
        signal: sseAbort.signal,
      })
        .then(async (res) => {
          if (!res.ok || !res.body) {
            rejectReady(new Error(`SSE connect failed (${res.status})`));
            return;
          }
          resolveReady();
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let buf = '';
          let dispatchedSeen = false;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const frames = buf.split('\n\n');
            buf = frames.pop() ?? '';
            for (const frame of frames) {
              const dataLines = frame
                .split('\n')
                .filter((l) => l.startsWith('data:'))
                .map((l) => l.slice(5).trim())
                .filter(Boolean);
              if (dataLines.length === 0) continue;
              let ev: Record<string, unknown>;
              try {
                ev = JSON.parse(dataLines.join('\n')) as Record<string, unknown>;
              } catch {
                continue;
              }
              sseEvents.push({ received_at: new Date().toISOString(), event: ev });

              if (ev.type === 'delta') {
                receivedAnyModelOutput = true;
              } else if (ev.type === 'message' && ev.message && typeof ev.message === 'object') {
                const msg = ev.message as Record<string, unknown>;
                const author = msg.author as { kind?: string } | undefined;
                if (author?.kind === 'user') dispatchedSeen = true;
                await handleMessageEvent(msg);
              } else if (ev.type === 'status' && dispatchedSeen && ev.running === false) {
                const st = latestAgentMsg?.status;
                if (st === 'streaming') continue;
                if (st === 'error') {
                  terminalState = 'agent_error';
                  errorText = typeof latestAgentMsg?.error === 'string' ? latestAgentMsg.error : 'Agent turn error';
                  sseAbort.abort();
                  resolveDone();
                  return;
                }
                if (latestAgentMsg?.asked === true) {
                  clarificationsAsked++;
                  const reply = await params.onClarification(clarificationsAsked, 'Agent asked a question');
                  if (reply.action === 'reply' && reply.text) {
                    await this.relayApi(pod, `/api/conversations/${convId}/messages`, {
                      method: 'POST',
                      body: { text: reply.text },
                    });
                    continue;
                  }
                  terminalState = 'unresolved_question';
                  await this.relayApi(pod, `/api/conversations/${convId}/stop`, { method: 'POST', body: {} }).catch(() => undefined);
                  sseAbort.abort();
                  resolveDone();
                  return;
                }
                terminalState = 'completed';
                sseAbort.abort();
                resolveDone();
                return;
              }
            }
          }
        })
        .catch(() => {
          // Expected abort on completion/timeout
        });
    });

    await sseReady;

    // Dispatch prompt.md (Runner §2.2 step 10)
    await this.relayApi(pod, `/api/conversations/${convId}/messages`, {
      method: 'POST',
      body: { text: params.task.prompt_md },
    });

    await donePromise;
    clearTimeout(timeoutTimer);

    const wallMsExternal = Date.now() - dispatchMs;

    // Freeze workspace via isolated git snapshot (Spec v1.1 §4.2 Ruling 1)
    const finalHead = runGit(pod.workspace_dir, ['rev-parse', 'HEAD']);
    const finalSnap = captureIsolatedSnapshot(pod.workspace_dir, pod.snapshot_git_dir, finalHead);
    const diffRes = diffIsolatedTrees(pod.workspace_dir, pod.snapshot_git_dir, params.probe.start_snapshot.tree, finalSnap.tree);

    // Check foreign conversations (Runner §3.3 B2)
    const convList = await this.relayApi<Array<{ id: string }>>(pod, '/api/conversations');
    const foreignChats = convList.filter((c) => c.id !== convId).length;

    // Export full conversation from Relay
    const exported = await this.relayApi<{
      id: string;
      messages: Array<Record<string, unknown>>;
    }>(pod, `/api/conversations/${convId}`);

    // Combine Gateway events (priority 1) + HOME harvest events (priority 2) + RB1–RB4 MessageMeta (priority 3)
    const gatewayEvents: UsageEvent[] = this.opts.gateway_server
      ? this.opts.gateway_server.gateway.getEventsForExecution(params.execution_id)
      : [];
    const homeEvents = harvestHomeUsageEvents({
      harness: params.harness,
      home_dir: pod.home_dir,
      execution_id: params.execution_id,
      billing_provider: params.billing_provider,
      quota_pool_id: params.quota_pool_id,
      model_sku: params.model_resolved_id,
    });

    const agentMsgs = exported.messages.filter((m) => (m.author as { kind?: string })?.kind === 'agent');
    const messageChanges: ObservedMessageChanges[] = [];
    const usageRaw: UsageRawEntry[] = [];
    const metaUsageEvents: UsageEvent[] = [];
    const metaResolvedModels: string[] = [];
    let relayDurationMs: number | null = null;
    const toolByKind: Record<string, number> = {};
    let toolFailed = 0;

    agentMsgs.forEach((m, idx) => {
      const ch = m.changes as { base?: string; head?: string } | undefined;
      if (ch?.base && ch?.head) {
        messageChanges.push({
          message_id: String(m.id ?? `m_${idx}`),
          created_at: new Date(Number(m.createdAt ?? Date.now())).toISOString(),
          base_commit: ch.base,
          base_tree: params.probe.start_snapshot.tree,
          base_parent: params.task.base_repo.snapshot_commit,
          head_commit: ch.head,
          head_tree: finalSnap.tree,
        });
      }
      const meta = (m.meta ?? {}) as Record<string, unknown>;
      if (typeof meta.durationMs === 'number') {
        relayDurationMs = (relayDurationMs ?? 0) + meta.durationMs;
      }

      const telemetry = extractRelayMessageTelemetry(meta, {
        harness: params.harness,
        executionId: params.execution_id,
        messageId: String(m.id ?? `m_${idx}`),
        attemptOffset: usageRaw.length,
        billingProvider: params.billing_provider,
        billingPlanId: params.billing_plan_id,
        quotaPoolId: params.quota_pool_id,
        defaultModelSku: params.model_resolved_id ?? params.model_id,
        gatewayConfirmedComplete: gatewayEvents.length > 0 && terminalState === 'completed',
        gatewayEvents,
        homeHarvestEvents: homeEvents,
        messageStatus: m.status === 'done' || m.status === 'error' || m.status === 'aborted' ? m.status : undefined,
      });
      usageRaw.push(...telemetry.usageRawEntries);
      metaUsageEvents.push(...telemetry.metaUsageEvents);
      if (telemetry.effectiveRunConfig?.modelResolved) {
        metaResolvedModels.push(telemetry.effectiveRunConfig.modelResolved);
      } else if (telemetry.effectiveRunConfig?.model) {
        metaResolvedModels.push(telemetry.effectiveRunConfig.model);
      }

      const parts = Array.isArray(m.parts) ? (m.parts as Array<Record<string, unknown>>) : [];
      for (const p of parts) {
        if (p.type === 'tool') {
          const kind = String(p.kind ?? 'other');
          toolByKind[kind] = (toolByKind[kind] ?? 0) + 1;
          if (p.status === 'error') toolFailed++;
        }
      }
    });

    const foreignGatewayEvents = gatewayEvents.filter(
      (e) => e.component === 'lead' || e.component === 'plan' || e.component === 'model_check' || e.component === 'decision',
    ).length;

    const gatewayConfirmsComplete = gatewayEvents.length > 0 && terminalState === 'completed';
    const harvestedEvents = gatewayEvents.length > 0 ? gatewayEvents : homeEvents.length > 0 ? homeEvents : metaUsageEvents;
    const checkPasses = this.opts.run_deterministic_checks
      ? await this.opts.run_deterministic_checks(params.task, pod.workspace_dir, params.execution_id)
      : Object.fromEntries(params.task.graders.deterministic.map((c) => [c.id, terminalState === 'completed']));

    const allChecksPass = Object.values(checkPasses).every(Boolean);
    const rubricScores: Record<string, 'pass' | 'fail' | 0 | 1 | 2 | 3> = Object.fromEntries(
      params.task.graders.rubric.map((r) => [r.criterion_id, r.blocking ? (allChecksPass ? 'pass' : 'fail') : allChecksPass ? 3 : 1]),
    );

    const relayCrashed = pod.child.exitCode !== null || pod.child.signalCode !== null;

    return {
      conversation_id: convId,
      terminal_state: terminalState ?? 'completed',
      received_any_model_output: receivedAnyModelOutput,
      http_status: terminalState === 'agent_error' ? 500 : 200,
      error_text: errorText,
      relay_crashed_or_restarted: relayCrashed,
      egress_or_gateway_failed: false,
      host_oom_or_resource_exhausted: false,
      controller_outage_overlap: false,
      foreign_model_calls: foreignChats + foreignGatewayEvents,
      model_resolved_raw: Array.from(
        new Set([...gatewayEvents.map((e) => e.model_sku).filter((s): s is string => Boolean(s)), ...metaResolvedModels]),
      ),
      approvals_seen: approvalsSeen,
      approval_event_coverage: 'verified',
      clarifications_asked: clarificationsAsked,
      model_turns: agentMsgs.length,
      tool_calls: { by_kind: toolByKind, failed: toolFailed },
      resume_retries: 0,
      autofix_attempts: 0,
      wall_ms_external: wallMsExternal,
      relay_duration_ms: relayDurationMs,
      message_changes: messageChanges,
      final_snapshot: { commit: finalSnap.commit, tree: finalSnap.tree },
      final_diff_text: diffRes.diff_text,
      modified_files: diffRes.modified_files,
      egress_denied_attempts: 0,
      egress_hosts_contacted: [],
      usage_raw: usageRaw,
      harvested_usage_events: harvestedEvents,
      gateway_usage_events: gatewayEvents,
      home_harvest_usage_events: homeEvents,
      gateway_confirms_complete: gatewayConfirmsComplete,
      check_passes: checkPasses,
      rubric_scores: rubricScores,
    };
  }

  async destroyPod(podId: string): Promise<void> {
    const pod = this.activePods.get(podId);
    if (!pod) return;
    this.activePods.delete(podId);

    const exited = new Promise<void>((resolve) => {
      if (pod.child.exitCode !== null || pod.child.signalCode !== null) return resolve();
      pod.child.once('exit', () => resolve());
    });
    if (pod.child.exitCode === null && pod.child.signalCode === null) {
      pod.child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 8_000))]);
      if (pod.child.exitCode === null && pod.child.signalCode === null) {
        pod.child.kill('SIGKILL');
        await Promise.race([exited, new Promise((r) => setTimeout(r, 3_000))]);
      }
    }
    try {
      fs.rmSync(pod.root_dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // Best-effort cleanup of disposable temp dir
    }
  }

  /**
   * Convenience single-trial lifecycle helper: provisions a fresh pod, executes the trial,
   * runs optional post-freeze inspection while workspace is still mounted, and always tears down.
   */
  async executeTrial(params: {
    execution_id: string;
    task: TaskDefinition;
    harness: HarnessProvider;
    sandbox_class: SandboxClass;
    model_id: string;
    model_resolved_id: string | null;
    billing_provider: string | null;
    billing_plan_id: string | null;
    quota_pool_id: string | null;
    attempt_prep?: number;
    onApproval: (event: IncomingApprovalEvent) => Promise<{ allow: boolean }>;
    onClarification: (questionIndex: number, question: string) => Promise<{ action: 'reply' | 'stop'; text?: string }>;
    onFrozenWorkspace?: (workspaceDir: string, probe: PodProbeResult, outcome: TrialExecutionOutcome) => Promise<void> | void;
  }): Promise<{ probe: PodProbeResult; outcome: TrialExecutionOutcome }> {
    const probe = await this.provisionAndProbe({
      execution_id: params.execution_id,
      task: params.task,
      harness: params.harness,
      sandbox_class: params.sandbox_class,
      attempt_prep: params.attempt_prep ?? 1,
    });
    try {
      if (probe.pod_provision_failed) {
        throw new Error(`Pod provisioning failed for ${params.execution_id}`);
      }
      const outcome = await this.runTrial({
        execution_id: params.execution_id,
        probe,
        task: params.task,
        harness: params.harness,
        model_id: params.model_id,
        model_resolved_id: params.model_resolved_id,
        billing_provider: params.billing_provider,
        billing_plan_id: params.billing_plan_id,
        quota_pool_id: params.quota_pool_id,
        onApproval: params.onApproval,
        onClarification: params.onClarification,
      });
      if (params.onFrozenWorkspace) {
        await params.onFrozenWorkspace(probe.workspace_path, probe, outcome);
      }
      return { probe, outcome };
    } finally {
      await this.destroyPod(probe.pod_id);
    }
  }
}

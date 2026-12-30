import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/server/app';
import * as apps from '../src/server/connectors/apps';
import { TeamsGraph } from '../src/server/connectors/teams';
import {
  answerCustomAcpPermission,
  customAcpRunner,
  pickCustomAcpMode,
  pickCustomAcpPermissionConfig,
  prepareCustomAcpOwnHome,
  resolveCustomAcpModelId,
} from '../src/server/agents/customAcp';
import { privateRoots } from '../src/server/agents/open';
import { planSchema, revisionSchema } from '../src/server/planner';
import { OPEN_AGENT_HOME_ENV } from '../src/server/settings';
import { OPEN_PROVIDERS } from '../src/shared/types';
import { probeCustomAcpHarness } from '../src/server/customAcpProbe';
import { CustomAcpStore } from '../src/server/customAcpStore';
import { openDatabase } from '../src/server/db';
import { Hub } from '../src/server/hub';
import { Orchestrator } from '../src/server/orchestrator';
import { ProviderService } from '../src/server/providers';
import type { RelaySandboxCommand, sandboxCommand } from '../src/server/relaySandbox';
import { SettingsStore } from '../src/server/settings';
import { skillUsesOf, Store } from '../src/server/store';
import { evaluateCustomAcpVerdict } from '../src/shared/customAcp';
import type { AgentEvent } from '../src/server/agents/types';
import type { CustomAcpHarnessView, CustomAcpProbeReport } from '../src/shared/types';

/** Writes a cross-platform offline fake ACP CLI script run via `process.execPath` (no shell, no network). */
function writeFakeAcpScript(dir: string, name: string, source: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(file, source, 'utf8');
  return file;
}

const FULL_PASS_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let modeId = 'edit';
let modelId = 'acme-pro';
let effort = 'medium';
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'AcmeACP', version: '2.1.0' },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
          mcpCapabilities: { http: true },
          promptCapabilities: { image: true },
        },
      },
    });
  } else if (req.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        sessionId: 'sess-full-1',
        modes: {
          currentModeId: modeId,
          availableModes: [
            { id: 'read-only', name: 'Read-only' },
            { id: 'edit', name: 'Edit' },
            { id: 'full', name: 'Full access' },
          ],
        },
        models: {
          currentModelId: modelId,
          availableModels: [
            { modelId: 'acme-pro', name: 'Acme Pro' },
            { modelId: 'acme-fast', name: 'Acme Fast' },
          ],
        },
        configOptions: [
          {
            id: 'thought_level',
            category: 'thought_level',
            currentValue: effort,
            options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
          },
        ],
      },
    });
  } else if (req.method === 'session/resume') {
    send({ jsonrpc: '2.0', id: req.id, result: { sessionId: req.params.sessionId } });
  } else if (req.method === 'session/set_mode') {
    modeId = req.params.modeId;
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/set_model') {
    modelId = req.params.modelId;
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/set_config_option') {
    effort = req.params.value;
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/prompt') {
    // Also test that host fs/read_text_file callback is refused cleanly with -32601 during a turn
    send({ jsonrpc: '2.0', id: 9001, method: 'fs/read_text_file', params: { path: '/etc/passwd' } });
    // Wait briefly for the refusal, then emit updates and answer
    setTimeout(() => {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: req.params.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking carefully.' } },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: req.params.sessionId,
          update: { sessionUpdate: 'plan', entries: [{ content: 'Step 1', status: 'in_progress' }] },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: req.params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: 'tc-1', title: 'grep foo', kind: 'search' },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: req.params.sessionId,
          update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-1', status: 'completed', content: [] },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: req.params.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'Hello from ' + modelId + ' (' + modeId + ', ' + effort + ')' },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        id: req.id,
        result: { stopReason: 'end_turn', usage: { inputTokens: 42, outputTokens: 17 } },
      });
    }, 30);
  } else if (req.id === 9001) {
    // Expect -32601 refusal from Harness Relay; store nothing
  }
});
rl.on('close', () => process.exit(0));
`;

const WARNINGS_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: { protocolVersion: 1, agentInfo: { name: 'MinimalACP', version: '0.1.0' }, agentCapabilities: {} },
    });
  } else if (req.method === 'session/new') {
    // Attempt a host fs callback but survive the -32601 refusal
    send({ jsonrpc: '2.0', id: 77, method: 'fs/read_text_file', params: { path: 'README.md' } });
    setTimeout(() => {
      send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-min-1' } });
    }, 25);
  }
});
// Deliberately stay alive briefly past stdin close to test unclean-exit warning when exitGraceMs is tiny
const timer = setInterval(() => {}, 10_000);
rl.on('close', () => { /* ignore EOF */ });
process.on('SIGTERM', () => { clearInterval(timer); process.exit(143); });
`;

const POLLUTED_STDOUT_SCRIPT = `
console.log('Welcome to NoisyCLI v1.0!');
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } }) + '\\n');
  } else if (req.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { sessionId: 's1' } }) + '\\n');
  }
});
rl.on('close', () => process.exit(0));
`;

const BAD_INIT_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 99 } }) + '\\n');
  }
});
rl.on('close', () => process.exit(0));
`;

const BAD_SESSION_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } }) + '\\n');
  } else if (req.method === 'session/new') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'session broken' } }) + '\\n');
  }
});
rl.on('close', () => process.exit(0));
`;

const CRASH_ON_HOST_REFUSAL_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1 } });
  } else if (req.method === 'session/new') {
    send({ jsonrpc: '2.0', id: 500, method: 'terminal/create', params: { command: 'sh' } });
  } else if (req.id === 500 && req.error) {
    process.stderr.write('Fatal: host terminal/create required\\n');
    process.exit(1);
  }
});
`;

const PERMISSION_TEST_SCRIPT = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let pendingPromptId = null;
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (req.method === 'session/new') {
    send({ jsonrpc: '2.0', id: req.id, result: { sessionId: 'sess-perm-1' } });
  } else if (req.method === 'session/prompt') {
    pendingPromptId = req.id;
    send({
      jsonrpc: '2.0',
      id: 42,
      method: 'session/request_permission',
      params: {
        sessionId: req.params.sessionId,
        toolCall: { toolCallId: 'tc-perm', title: 'Run npm publish', kind: 'execute', rawInput: { command: 'npm publish' } },
        options: [
          { optionId: 'always-ok', kind: 'allow_always', name: 'Always allow' },
          { optionId: 'once-ok', kind: 'allow_once', name: 'Allow once' },
          { optionId: 'once-no', kind: 'reject_once', name: 'Reject once' },
        ],
      },
    });
  } else if (req.id === 42) {
    const chosen = req.result?.outcome?.optionId ?? req.result?.outcome?.outcome ?? 'none';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-perm-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'perm:' + chosen } },
      },
    });
    send({ jsonrpc: '2.0', id: pendingPromptId, result: { stopReason: 'end_turn' } });
  }
});
rl.on('close', () => process.exit(0));
`;

describe('Custom ACP harness automated probe, store, HTTP API, and runtime runner', () => {
  let root: string;
  let fullPassScript: string;
  let warningsScript: string;
  let pollutedScript: string;
  let badInitScript: string;
  let badSessionScript: string;
  let crashHostScript: string;
  let permScript: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'relay-custom-acp-'));
    fullPassScript = writeFakeAcpScript(root, 'full-pass', FULL_PASS_SCRIPT);
    warningsScript = writeFakeAcpScript(root, 'warnings', WARNINGS_SCRIPT);
    pollutedScript = writeFakeAcpScript(root, 'polluted', POLLUTED_STDOUT_SCRIPT);
    badInitScript = writeFakeAcpScript(root, 'bad-init', BAD_INIT_SCRIPT);
    badSessionScript = writeFakeAcpScript(root, 'bad-session', BAD_SESSION_SCRIPT);
    crashHostScript = writeFakeAcpScript(root, 'crash-host', CRASH_ON_HOST_REFUSAL_SCRIPT);
    permScript = writeFakeAcpScript(root, 'perm', PERMISSION_TEST_SCRIPT);
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  let mockDirSeq = 0;
  function makeMockRunDirs() {
    const base = join(root, `sb-${++mockDirSeq}`);
    const tmp = join(base, 'tmp');
    const hostTmp = join(base, 'host');
    mkdirSync(tmp, { recursive: true });
    mkdirSync(hostTmp, { recursive: true });
    return { tmp, hostTmp };
  }

  const mockSandboxCommand: typeof sandboxCommand = async (bin, args) =>
    ({
      bin,
      args,
      env: {},
      failure: () => undefined,
      dispose: async () => undefined,
    }) as unknown as RelaySandboxCommand;

  function mockSandboxPassDeps() {
    return {
      platform: 'darwin' as NodeJS.Platform,
      runTmpDir: join(root, 'probe-tmp'),
      handshakeTimeoutMs: 6_000,
      exitGraceMs: 1_500,
      sandboxAvailable: async () => ({ ok: true as const }),
      makeRunDirs: makeMockRunDirs,
      sandboxCommand: mockSandboxCommand,
    };
  }

  describe('automated ACP probe (probeCustomAcpHarness)', () => {
    it('passes all blockers and design/safety checks for a fully aligned ACP harness', async () => {
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [fullPassScript], authMode: 'backend' },
        mockSandboxPassDeps(),
      );
      expect(report.verdict).toBe('pass');
      expect(report.checks.filter((c) => c.status === 'fail')).toHaveLength(0);
      expect(report.checks.filter((c) => c.status === 'warn')).toHaveLength(0);
      expect(report.capabilities.agentName).toBe('AcmeACP');
      expect(report.capabilities.agentVersion).toBe('2.1.0');
      expect(report.capabilities.modes.map((m) => m.id)).toEqual(['read-only', 'edit', 'full']);
      expect(report.capabilities.models.map((m) => m.id)).toEqual(['acme-pro', 'acme-fast']);
      expect(report.capabilities.efforts).toEqual(['low', 'medium', 'high']);
      expect(report.capabilities.sessionResume).toBe(true);
      expect(report.capabilities.mcpHttp).toBe(true);
      expect(report.capabilities.imagePrompt).toBe(true);
      expect(report.capabilities.sandboxOk).toBe(true);
    });

    it('returns verdict "warnings" with detailed explanations when ACP-compatible but deviating from Harness Relay design & safety', async () => {
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [warningsScript], authMode: 'own' },
        {
          ...mockSandboxPassDeps(),
          exitGraceMs: 250,
          sandboxAvailable: async () => ({ ok: false, reason: 'bwrap missing' }),
        },
      );
      expect(report.verdict).toBe('warnings');
      expect(report.checks.filter((c) => c.severity === 'blocker' && c.status === 'fail')).toHaveLength(0);
      const warnIds = report.checks.filter((c) => c.status === 'warn').map((c) => c.id);
      expect(warnIds).toContain('safety-sandbox');
      expect(warnIds).toContain('safety-permission-modes');
      expect(warnIds).toContain('safety-own-credentials');
      expect(warnIds).toContain('safety-host-callback-attempted');
      expect(warnIds).toContain('design-no-session-resume');
      expect(warnIds).toContain('design-no-model-selection');
      expect(warnIds).toContain('design-no-mcp-http');
      expect(warnIds).toContain('design-no-image-input');
      expect(warnIds).toContain('design-unclean-exit');
      for (const w of report.checks.filter((c) => c.status === 'warn')) {
        expect(w.reason).toBeTruthy();
        expect(w.suggestion).toBeTruthy();
      }
    });

    it('blocks when the executable cannot be found (binary-found)', async () => {
      const report = await probeCustomAcpHarness(
        { bin: 'definitely-nonexistent-acp-binary-xyz', args: ['acp'], authMode: 'own' },
        mockSandboxPassDeps(),
      );
      expect(report.verdict).toBe('blocked');
      const failed = report.checks.filter((c) => c.status === 'fail');
      expect(failed.map((c) => c.id)).toContain('binary-found');
      expect(failed[0]!.reason).toBeTruthy();
      expect(failed[0]!.suggestion).toBeTruthy();
    });

    it('blocks when stdout has non-JSON pollution (jsonrpc-stdio)', async () => {
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [pollutedScript], authMode: 'backend' },
        mockSandboxPassDeps(),
      );
      expect(report.verdict).toBe('blocked');
      const fail = report.checks.find((c) => c.id === 'jsonrpc-stdio');
      expect(fail?.status).toBe('fail');
      expect(fail?.detail).toContain('Welcome to NoisyCLI');
      expect(fail?.suggestion).toBeTruthy();
    });

    it('blocks when initialize returns an unsupported protocolVersion (acp-initialize)', async () => {
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [badInitScript], authMode: 'backend' },
        mockSandboxPassDeps(),
      );
      expect(report.verdict).toBe('blocked');
      expect(report.checks.find((c) => c.id === 'acp-initialize')?.status).toBe('fail');
    });

    it('blocks when session/new fails (acp-session-new)', async () => {
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [badSessionScript], authMode: 'backend' },
        mockSandboxPassDeps(),
      );
      expect(report.verdict).toBe('blocked');
      const fail = report.checks.find((c) => c.id === 'acp-session-new');
      expect(fail?.status).toBe('fail');
      expect(fail?.detail).toContain('session broken');
    });

    it('blocks when the harness crashes after host fs/* or terminal/* is refused (acp-no-host-fs-terminal)', async () => {
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [crashHostScript], authMode: 'backend' },
        mockSandboxPassDeps(),
      );
      expect(report.verdict).toBe('blocked');
      const fail = report.checks.find((c) => c.id === 'acp-no-host-fs-terminal');
      expect(fail?.status).toBe('fail');
      expect(fail?.detail).toContain('terminal/create');
    });
  });

  describe('CustomAcpStore persistence and probe token binding', () => {
    it('persists harnesses in SQLite, allocates unique slugs, and binds verified probes by fingerprint', () => {
      const dbPath = join(root, 'store.db');
      const db = openDatabase(dbPath);
      const acpStore = new CustomAcpStore(db);

      const id1 = acpStore.allocateId(undefined, 'My Agent');
      expect(id1).toBe('my-agent');

      const dummyReport: CustomAcpProbeReport = {
        checkedAt: Date.now(),
        verdict: 'pass',
        checks: [],
        capabilities: {
          modes: [],
          models: [],
          efforts: [],
          sessionResume: false,
          loadSession: false,
          mcpHttp: false,
          imagePrompt: false,
          sandboxOk: true,
          modelVia: 'none',
        },
      };

      const now = Date.now();
      const saved = acpStore.save({
        id: id1!,
        name: 'My Agent',
        bin: process.execPath,
        args: [fullPassScript],
        authMode: 'backend',
        defaultModel: 'acme-pro',
        defaultEffort: 'medium',
        probe: dummyReport,
        warningsAcknowledged: false,
        createdAt: now,
        updatedAt: now,
      });
      expect(saved.provider).toBe('acp:my-agent');
      expect(acpStore.allocateId(undefined, 'My Agent')).toBe('my-agent-2');
      expect(acpStore.list()).toHaveLength(1);
      expect(acpStore.get('my-agent')?.name).toBe('My Agent');

      const probeId = acpStore.recordProbe(process.execPath, [fullPassScript], 'backend', dummyReport);
      // Wrong fingerprint is rejected
      expect(acpStore.takeVerifiedProbe(probeId, process.execPath, ['other'], 'backend')).toBeUndefined();
      // Matching fingerprint succeeds
      expect(acpStore.takeVerifiedProbe(probeId, process.execPath, [fullPassScript], 'backend')).toEqual(dummyReport);

      expect(acpStore.remove('my-agent')).toBe(true);
      expect(acpStore.list()).toHaveLength(0);
      db.close();
    });
  });

  describe('HTTP API admission gates (/api/custom-acp)', () => {
    beforeEach(() => {
      // Recommendation endpoints probe GitHub and Teams status; keep tests independent of the runner's gh and PowerShell.
      const github = vi.spyOn(apps, 'githubStatus').mockResolvedValue({ status: 'missing' });
      const teams = vi.spyOn(TeamsGraph.prototype, 'status').mockResolvedValue({ status: 'signed-out' });
      return () => {
        github.mockRestore();
        teams.mockRestore();
      };
    });

    async function setupApi(
      probeImpl?: (input: { bin: string; args: readonly string[]; authMode: 'own' | 'backend' }) => Promise<CustomAcpProbeReport>,
    ) {
      const dir = mkdtempSync(join(root, 'api-'));
      const db = openDatabase(join(dir, 'relay.db'));
      const store = new Store(db);
      const settings = new SettingsStore(db);
      const hub = new Hub();
      const providers = new ProviderService(settings);
      const orchestrator = new Orchestrator(store, hub, settings);
      const app = createApp({
        auth: null,
        store,
        settings,
        orchestrator,
        hub,
        providers,
        probeCustomAcp: probeImpl ?? ((input) => probeCustomAcpHarness(input, { ...mockSandboxPassDeps(), exitGraceMs: 200 })),
      });
      const json = (path: string, method: string, body?: unknown) =>
        app.request(path, {
          method,
          headers: method !== 'GET' ? { host: '127.0.0.1:8787', 'content-type': 'application/json' } : { host: '127.0.0.1:8787' },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
      return { dir, db, app, json, store, settings };
    }

    it('blocks incompatible harnesses with HTTP 422 even when acknowledgeWarnings is true or probeId is forged', async () => {
      const { dir, db, json } = await setupApi();
      try {
        const probeRes = await json('/api/custom-acp/probe', 'POST', {
          bin: process.execPath,
          args: [pollutedScript],
          authMode: 'backend',
        });
        expect(probeRes.status).toBe(200);
        const probed = (await probeRes.json()) as { probeId: string; report: CustomAcpProbeReport };
        expect(probed.report.verdict).toBe('blocked');

        // Attempt to force creation anyway -> MUST fail with 422 and save nothing
        const createRes = await json('/api/custom-acp', 'POST', {
          name: 'Noisy Agent',
          bin: process.execPath,
          args: [pollutedScript],
          authMode: 'backend',
          probeId: probed.probeId,
          acknowledgeWarnings: true,
        });
        expect(createRes.status).toBe(422);
        const body = (await createRes.json()) as { error: string; report: CustomAcpProbeReport };
        expect(body.error).toBeTruthy();
        expect(body.report.verdict).toBe('blocked');

        const listRes = (await (await json('/api/custom-acp', 'GET')).json()) as { harnesses: CustomAcpHarnessView[] };
        expect(listRes.harnesses).toHaveLength(0);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('requires warning acknowledgement (409) then admits warnings harness (201) and surfaces it in providers, models, settings, and conversations', async () => {
      const { dir, db, json } = await setupApi((input) =>
        probeCustomAcpHarness(input, {
          ...mockSandboxPassDeps(),
          exitGraceMs: 200,
          sandboxAvailable: async () => ({ ok: false, reason: 'no bwrap' }),
        }),
      );
      try {
        // Without acknowledgeWarnings -> 409
        const unackRes = await json('/api/custom-acp', 'POST', {
          name: 'Minimal ACP',
          bin: process.execPath,
          args: [warningsScript],
          authMode: 'own',
          acknowledgeWarnings: false,
        });
        expect(unackRes.status).toBe(409);
        const unack = (await unackRes.json()) as { error: string; report: CustomAcpProbeReport };
        expect(unack.error).toBeTruthy();
        expect(unack.report.verdict).toBe('warnings');

        // With acknowledgeWarnings -> 201
        const okRes = await json('/api/custom-acp', 'POST', {
          name: 'Minimal ACP',
          bin: process.execPath,
          args: [warningsScript],
          authMode: 'own',
          acknowledgeWarnings: true,
        });
        expect(okRes.status).toBe(201);
        const created = ((await okRes.json()) as { harness: CustomAcpHarnessView }).harness;
        expect(created.id).toBe('minimal-acp');
        expect(created.provider).toBe('acp:minimal-acp');
        expect(created.warningsAcknowledged).toBe(true);

        // Appears in /api/providers, /api/models, and /api/settings
        const providersList = (await (await json('/api/providers', 'GET')).json()) as Array<{
          provider: string;
          customAcp?: { id: string };
        }>;
        expect(providersList.find((p) => p.provider === 'acp:minimal-acp')?.customAcp?.id).toBe('minimal-acp');

        const settingsView = (await (await json('/api/settings', 'GET')).json()) as { customAcp?: CustomAcpHarnessView[] };
        expect(settingsView.customAcp?.map((h) => h.id)).toEqual(['minimal-acp']);

        // Conversation creation rejects unknown custom ACP provider, accepts saved one
        const badConv = await json('/api/conversations', 'POST', {
          title: 'Bad',
          cwd: dir,
          mode: 'roundtable',
          permission: 'read-only',
          agents: [{ name: 'Ghost', provider: 'acp:missing', role: '' }],
        });
        expect(badConv.status).toBe(400);

        const goodConv = await json('/api/conversations', 'POST', {
          title: 'Good',
          cwd: dir,
          mode: 'roundtable',
          permission: 'read-only',
          agents: [{ name: 'Min', provider: 'acp:minimal-acp', role: 'Helper' }],
        });
        expect(goodConv.status).toBe(200);

        // Editing name without changing command succeeds without re-blocking
        const editRes = await json('/api/custom-acp/minimal-acp', 'PUT', { name: 'Minimal Renamed' });
        expect(editRes.status).toBe(200);
        expect(((await editRes.json()) as { harness: CustomAcpHarnessView }).harness.name).toBe('Minimal Renamed');

        // Editing command to an incompatible CLI is rejected with 422
        const badEdit = await json('/api/custom-acp/minimal-acp', 'PUT', { args: [badInitScript] });
        expect(badEdit.status).toBe(422);

        // Deleting removes it cleanly
        const delRes = await json('/api/custom-acp/minimal-acp', 'DELETE');
        expect(delRes.status).toBe(200);
        expect(((await (await json('/api/custom-acp', 'GET')).json()) as { harnesses: unknown[] }).harnesses).toHaveLength(0);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('persists custom ACP Lead across SettingsStore reload, resets Lead on delete, rejects reserved/duplicate IDs, and checks path-like binaries', async () => {
      const { dir, db, json, settings } = await setupApi();
      try {
        // Reserved slug IDs rejected with 400
        for (const badId of ['claude', 'acp', 'default', 'probe']) {
          const bad = await json('/api/custom-acp', 'POST', {
            id: badId,
            name: 'Reserved',
            bin: process.execPath,
            args: [fullPassScript],
            authMode: 'backend',
          });
          expect(bad.status, `reserved id ${badId}`).toBe(400);
        }

        // Create harness with explicit id
        const createdRes = await json('/api/custom-acp', 'POST', {
          id: 'my-lead-acp',
          name: 'My Lead ACP',
          bin: process.execPath,
          args: [fullPassScript],
          authMode: 'backend',
        });
        expect(createdRes.status).toBe(201);

        // Duplicate explicit id -> 409
        const dupRes = await json('/api/custom-acp', 'POST', {
          id: 'my-lead-acp',
          name: 'Duplicate',
          bin: process.execPath,
          args: [fullPassScript],
          authMode: 'backend',
        });
        expect(dupRes.status).toBe(409);

        // Configure Lead to the custom ACP harness and verify it survives a SettingsStore restart
        const leadRes = await json('/api/settings', 'PUT', { lead: { provider: 'acp:my-lead-acp' } });
        expect(leadRes.status).toBe(200);
        expect(settings.lead.provider).toBe('acp:my-lead-acp');

        const reloaded = new SettingsStore(db);
        expect(reloaded.lead.provider).toBe('acp:my-lead-acp');

        // Auto Team structured schemas include custom ACP providers when provided
        const pSchema = planSchema(['claude', 'acp:my-lead-acp']) as {
          properties: { agents: { anyOf: Array<{ items?: { properties: { provider: { enum: string[] } } } }> } };
        };
        expect(pSchema.properties.agents.anyOf[0]?.items?.properties.provider.enum).toContain('acp:my-lead-acp');
        const rSchema = revisionSchema(['claude', 'acp:my-lead-acp']) as {
          properties: { agents: { items: { properties: { provider: { enum: string[] } } } } };
        };
        expect(rSchema.properties.agents.items.properties.provider.enum).toContain('acp:my-lead-acp');

        // Delete harness -> Lead resets safely off the removed custom ACP provider
        const del = await json('/api/custom-acp/my-lead-acp', 'DELETE');
        expect(del.status).toBe(200);
        expect(settings.lead.provider).toBe('claude');

        // Path-like binary that no longer exists reports installed: false
        const ghostBin = join(dir, 'deleted-acp-bin');
        writeFileSync(ghostBin, '#!/bin/sh\n', { mode: 0o755 });
        const now = Date.now();
        settings.customAcp.save({
          id: 'ghost-bin',
          name: 'Ghost',
          bin: ghostBin,
          args: [],
          authMode: 'own',
          probe: {
            checkedAt: now,
            verdict: 'pass',
            checks: [],
            capabilities: {
              modes: [],
              models: [],
              efforts: [],
              sessionResume: false,
              loadSession: false,
              mcpHttp: false,
              imagePrompt: false,
              sandboxOk: true,
              modelVia: 'none',
            },
          },
          warningsAcknowledged: false,
          createdAt: now,
          updatedAt: now,
        });
        const provSvc = new ProviderService(settings);
        const beforeDel = (await provSvc.statusAll(true)).find((p) => p.provider === 'acp:ghost-bin');
        expect(beforeDel?.installed).toBe(true);
        rmSync(ghostBin);
        const afterDel = (await provSvc.statusAll(true)).find((p) => p.provider === 'acp:ghost-bin');
        expect(afterDel?.installed).toBe(false);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('accepts configured custom ACP CLIs across all tool library endpoints, refuses unknown ones, and prunes grants on deletion', async () => {
      const { dir, db, json, settings } = await setupApi();
      try {
        const skillDir = join(dir, 'my-skill');
        mkdirSync(skillDir, { recursive: true });
        writeFileSync(join(skillDir, 'SKILL.md'), '---\nname: my-skill\ndescription: Custom ACP skill\n---\nUse it.');
        settings.tools.browserStatus = () => ({ using: '/usr/bin/chromium' });

        // 1. Table-driven check: BEFORE creating the custom ACP harness, EVERY tool endpoint MUST reject `acp:missing-cli` (HTTP 400) and save nothing.
        const rejectedCases: Array<{ label: string; path: string; method: string; body: unknown }> = [
          {
            label: 'PUT /api/tools (relayTools)',
            path: '/api/tools',
            method: 'PUT',
            body: { relayTools: { browser: ['acp:missing-cli'] } },
          },
          {
            label: 'PUT /api/tools (skills)',
            path: '/api/tools',
            method: 'PUT',
            body: { skills: [{ path: skillDir, providers: ['acp:missing-cli'] }] },
          },
          {
            label: 'PUT /api/tools (memory)',
            path: '/api/tools',
            method: 'PUT',
            body: { memory: { 'acp:missing-cli': 'Should fail' } },
          },
          {
            label: 'PUT /api/tools/mcp/:name',
            path: '/api/tools/mcp/demo',
            method: 'PUT',
            body: { transport: 'http', url: 'https://demo.example.test/mcp', providers: ['acp:missing-cli'] },
          },
          {
            label: 'POST /api/tools/recommendations/apply',
            path: '/api/tools/recommendations/apply',
            method: 'POST',
            body: { itemIds: ['skill:code-review'], mode: 'always', providers: ['acp:missing-cli'] },
          },
        ];
        for (const tc of rejectedCases) {
          const res = await json(tc.path, tc.method, tc.body);
          expect(res.status, tc.label).toBe(400);
        }
        const emptyTools = (await (await json('/api/tools', 'GET')).json()) as import('../src/shared/types').ToolLibraryView;
        expect(emptyTools.mcpServers).toEqual([]);
        expect(emptyTools.skills).toEqual([]);
        expect(emptyTools.relayTools.find((g) => g.group === 'browser')!.providers).not.toContain('acp:missing-cli');
        expect(emptyTools.relayTools.find((g) => g.group === 'mail')!.providers).toEqual([]);

        // 2. Admit a real custom ACP harness (`acp:good-cli`).
        const probeRes = await json('/api/custom-acp/probe', 'POST', {
          bin: process.execPath,
          args: [fullPassScript],
          authMode: 'backend',
        });
        expect(probeRes.status).toBe(200);
        const { probeId } = (await probeRes.json()) as { probeId: string };
        const createRes = await json('/api/custom-acp', 'POST', {
          id: 'good-cli',
          name: 'Good CLI',
          bin: process.execPath,
          args: [fullPassScript],
          authMode: 'backend',
          probeId,
          acknowledgeWarnings: true,
        });
        expect(createRes.status).toBe(201);

        // 3. Grant MCP server, skill, relay tool, per-CLI memory, and recommended kit item to `acp:good-cli`.
        const mcpRes = await json('/api/tools/mcp/demo', 'PUT', {
          transport: 'http',
          url: 'https://demo.example.test/mcp',
          providers: ['claude', 'acp:good-cli'],
        });
        expect(mcpRes.status).toBe(200);
        const toolsRes = await json('/api/tools', 'PUT', {
          skills: [{ path: skillDir, providers: ['acp:good-cli'] }],
          relayTools: { browser: ['acp:good-cli'] },
          memory: { 'acp:good-cli': 'Always be concise.' },
        });
        expect(toolsRes.status).toBe(200);
        const recRes = await json('/api/tools/recommendations/apply', 'POST', {
          itemIds: ['skill:code-review'],
          mode: 'always',
        });
        expect(recRes.status).toBe(200);

        const view = (await (await json('/api/tools', 'GET')).json()) as import('../src/shared/types').ToolLibraryView;
        expect(view.mcpServers.find((s) => s.name === 'demo')!.providers).toEqual(['claude', 'acp:good-cli']);
        expect(view.skills.find((s) => s.name === 'my-skill')!.providers).toEqual(['acp:good-cli']);
        expect(view.skills.find((s) => s.name === 'code-review')!.providers).toContain('acp:good-cli');
        expect(view.relayTools.find((g) => g.group === 'browser')!.providers).toEqual(['acp:good-cli']);
        expect(view.memory['acp:good-cli']).toBe('Always be concise.');

        // 4. Deleting the custom ACP harness prunes it from every tool grant and deletes its per-CLI memory.
        const delRes = await json('/api/custom-acp/good-cli', 'DELETE');
        expect(delRes.status).toBe(200);
        const afterDel = (await (await json('/api/tools', 'GET')).json()) as import('../src/shared/types').ToolLibraryView;
        expect(afterDel.mcpServers.find((s) => s.name === 'demo')!.providers).toEqual(['claude']);
        expect(afterDel.skills.find((s) => s.name === 'my-skill')!.providers).toEqual([]);
        expect(afterDel.skills.find((s) => s.name === 'code-review')!.providers).not.toContain('acp:good-cli');
        expect(afterDel.relayTools.find((g) => g.group === 'browser')!.providers).toEqual([]);
        expect('acp:good-cli' in afterDel.memory).toBe(false);
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('preserves custom ACP providers in skillUsesOf and SQLite message/memory persistence', () => {
      const parsed = skillUsesOf([
        { name: 'code-review', source: 'library', provider: 'acp:good-cli', agentId: 'a1', agentName: 'Good' },
        { name: 'bad-skill', source: 'library', provider: 'acp:INVALID!' },
        { name: 'unknown-skill', source: 'library', provider: 'not-a-provider' },
      ]);
      expect(parsed).toEqual([{ name: 'code-review', source: 'library', provider: 'acp:good-cli', agentId: 'a1', agentName: 'Good' }]);

      const dir = mkdtempSync(join(tmpdir(), 'relay-custom-acp-store-'));
      const db = openDatabase(join(dir, 'relay.db'));
      try {
        const store = new Store(db);
        const now = Date.now();
        store.create({
          id: 'conv-acp-skill',
          title: 'ACP skills',
          createdAt: now,
          updatedAt: now,
          settings: { cwd: dir, mode: 'roundtable', permission: 'full', rounds: 2, maxHops: 6 },
          agents: [{ id: 'a1', name: 'Good', provider: 'acp:good-cli', role: 'reviewer' }],
          messages: [
            {
              id: 'm1',
              author: { kind: 'user' },
              createdAt: now,
              status: 'done',
              parts: [
                {
                  type: 'text',
                  text: '/code-review check this',
                  skills: [{ name: 'code-review', source: 'library', provider: 'acp:good-cli', agentId: 'a1', agentName: 'Good' }],
                },
              ],
            },
          ],
          agentState: {},
          worktrees: {},
        });
        const reloaded = new Store(db).get('conv-acp-skill')!;
        const firstPart = reloaded.messages[0]!.parts[0]!;
        expect(firstPart.type).toBe('text');
        if (firstPart.type === 'text') {
          expect(firstPart.skills).toEqual([
            { name: 'code-review', source: 'library', provider: 'acp:good-cli', agentId: 'a1', agentName: 'Good' },
          ]);
        }

        store.saveMemoryNote({
          id: 'note-acp-1',
          text: 'Custom ACP remembers repo conventions.',
          cwd: dir,
          kind: 'fact',
          basis: 'inferred',
          state: 'active',
          author: { kind: 'agent', name: 'Good', provider: 'acp:good-cli' },
          createdAt: now,
          updatedAt: now,
        });
        const loadedNote = new Store(db).memoryNote('note-acp-1');
        expect(loadedNote?.author).toEqual({ kind: 'agent', name: 'Good', provider: 'acp:good-cli' });
      } finally {
        db.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe('runtime runner (customAcpRunner)', () => {
    function makeHarness(scriptPath: string, overrides: Partial<CustomAcpHarnessView> = {}): CustomAcpHarnessView {
      return {
        id: 'acme',
        provider: 'acp:acme',
        name: 'AcmeACP',
        bin: process.execPath,
        args: [scriptPath],
        authMode: 'own',
        defaultModel: 'acme-pro',
        defaultEffort: 'medium',
        warningsAcknowledged: false,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        probe: {
          checkedAt: Date.now(),
          verdict: 'pass',
          checks: [],
          capabilities: {
            modes: [
              { id: 'read-only', name: 'Read-only' },
              { id: 'edit', name: 'Edit' },
              { id: 'full', name: 'Full access' },
            ],
            models: [{ id: 'acme-pro' }, { id: 'acme-fast' }],
            efforts: ['low', 'medium', 'high'],
            sessionResume: true,
            loadSession: true,
            mcpHttp: true,
            imagePrompt: true,
            sandboxOk: true,
            modelVia: 'set_model',
          },
        },
        ...overrides,
      };
    }

    it('streams thinking, plan, tool calls, text, session id, and usage while refusing host fs/* callbacks', async () => {
      const harness = makeHarness(fullPassScript);
      const runner = customAcpRunner(harness, {
        platform: 'darwin',
        runTmpDir: join(root, 'run-tmp'),
        sandboxAvailable: async () => ({ ok: true }),
        makeRunDirs: makeMockRunDirs,
        sandboxCommand: mockSandboxCommand,
      });
      const events: AgentEvent[] = [];
      const res = await runner.run({
        bin: harness.bin,
        prompt: 'Say hello',
        systemPrompt: 'Be concise.',
        cwd: root,
        permission: 'edit',
        model: 'acme-fast',
        effort: 'high',
        env: { ...process.env },
        signal: new AbortController().signal,
        onEvent: (e) => events.push(e),
        requestApproval: async () => ({ allow: true }),
      });
      expect(res.sessionId).toBe('sess-full-1');
      expect(res.inputTokens).toBe(42);
      expect(res.outputTokens).toBe(17);
      expect(events.some((e) => e.type === 'thinking' && e.text.includes('Thinking carefully'))).toBe(true);
      expect(events.some((e) => e.type === 'plan')).toBe(true);
      expect(events.some((e) => e.type === 'tool_start' && e.name === 'grep foo')).toBe(true);
      expect(events.some((e) => e.type === 'tool_end')).toBe(true);
      expect(events.some((e) => e.type === 'text' && e.text.includes('Hello from acme-fast (edit, high)'))).toBe(true);
    });

    it('fails closed below full access when OS sandbox is unavailable or on win32', async () => {
      const harness = makeHarness(fullPassScript);
      const noSandboxRunner = customAcpRunner(harness, {
        platform: 'linux',
        runTmpDir: join(root, 'run-tmp'),
        sandboxAvailable: async () => ({ ok: false, reason: 'bubblewrap missing' }),
      });
      await expect(
        noSandboxRunner.run({
          bin: harness.bin,
          prompt: 'Hi',
          systemPrompt: '',
          cwd: root,
          permission: 'read-only',
          env: {},
          signal: new AbortController().signal,
          onEvent: () => undefined,
          requestApproval: async () => ({ allow: true }),
        }),
      ).rejects.toThrow(/sandbox|沙箱/i);

      const winRunner = customAcpRunner(harness, { platform: 'win32', runTmpDir: join(root, 'run-tmp') });
      await expect(
        winRunner.run({
          bin: harness.bin,
          prompt: 'Hi',
          systemPrompt: '',
          cwd: root,
          permission: 'edit',
          env: {},
          signal: new AbortController().signal,
          onEvent: () => undefined,
          requestApproval: async () => ({ allow: true }),
        }),
      ).rejects.toThrow(/Windows/i);
    });

    it('only ever selects allow_once / reject_once (never allow_always / reject_always)', async () => {
      // Unit check on answerCustomAcpPermission
      expect(
        answerCustomAcpPermission(true, [
          { optionId: 'a1', kind: 'allow_always' },
          { optionId: 'a2', kind: 'allow_once' },
        ]),
      ).toEqual({ outcome: { outcome: 'selected', optionId: 'a2' } });
      expect(answerCustomAcpPermission(true, [{ optionId: 'a1', kind: 'allow_always' }])).toEqual({
        outcome: { outcome: 'cancelled' },
      });
      expect(answerCustomAcpPermission(false, [{ optionId: 'r1', kind: 'reject_always' }])).toEqual({
        outcome: { outcome: 'cancelled' },
      });

      // Mode matching helper
      expect(pickCustomAcpMode('read-only', [{ id: 'plan' }, { id: 'code' }])).toBe('plan');
      expect(pickCustomAcpMode('edit', [{ id: 'plan' }, { id: 'code' }])).toBe('code');
      expect(pickCustomAcpMode('full', [{ id: 'plan' }, { id: 'bypass' }])).toBe('bypass');

      // End-to-end turn with permission request: allow_always appears first, runner MUST choose once-ok
      const harness = makeHarness(permScript);
      const runner = customAcpRunner(harness, { platform: 'darwin', runTmpDir: join(root, 'run-tmp') });
      const events: AgentEvent[] = [];
      let asked = 0;
      await runner.run({
        bin: harness.bin,
        prompt: 'Publish',
        systemPrompt: '',
        cwd: root,
        permission: 'full',
        env: {},
        signal: new AbortController().signal,
        onEvent: (e) => events.push(e),
        requestApproval: async () => {
          asked++;
          return { allow: true };
        },
      });
      expect(asked).toBe(0); // full access auto-allows with allow_once
      expect(events.some((e) => e.type === 'text' && e.text === 'perm:once-ok')).toBe(true);

      // Below full access (mocked sandbox): asks user and sends once-no when declined
      const sandboxedRunner = customAcpRunner(harness, {
        platform: 'darwin',
        runTmpDir: join(root, 'run-tmp'),
        sandboxAvailable: async () => ({ ok: true }),
        makeRunDirs: makeMockRunDirs,
        sandboxCommand: mockSandboxCommand,
      });
      const deniedEvents: AgentEvent[] = [];
      let askedBelowFull = 0;
      await sandboxedRunner.run({
        bin: harness.bin,
        prompt: 'Publish',
        systemPrompt: '',
        cwd: root,
        permission: 'read-only',
        env: {},
        signal: new AbortController().signal,
        onEvent: (e) => deniedEvents.push(e),
        requestApproval: async () => {
          askedBelowFull++;
          return { allow: false };
        },
      });
      expect(askedBelowFull).toBe(1);
      expect(deniedEvents.some((e) => e.type === 'text' && e.text === 'perm:once-no')).toBe(true);
    });

    it('matches evaluateCustomAcpVerdict pure truth table', () => {
      const base = {
        binaryFound: true,
        jsonrpcStdioOk: true,
        initializeOk: true,
        sessionNewOk: true,
        noHostFsTerminalCrash: true,
        sandboxOk: true,
        hasPermissionModes: true,
        usesIsolatedBackends: true,
        noHostCallbackAttempted: true,
        supportsSessionResume: true,
        supportsModelSelection: true,
        supportsMcpHttp: true,
        supportsImageInput: true,
        cleanExitOnEof: true,
      };
      expect(evaluateCustomAcpVerdict(base)).toBe('pass');
      expect(evaluateCustomAcpVerdict({ ...base, sandboxOk: false })).toBe('warnings');
      expect(evaluateCustomAcpVerdict({ ...base, initializeOk: false })).toBe('blocked');
    });

    it('isolates privateRoots across built-in open agents and custom ACP harnesses without creating bogus nested dirs', async () => {
      const homesRoot = mkdtempSync(join(root, 'homes-'));
      const customRoot = join(homesRoot, 'acp', 'acme');
      mkdirSync(customRoot, { recursive: true });
      let capturedPrivateRoots: string[] = [];

      const harness = makeHarness(fullPassScript);
      const runner = customAcpRunner(harness, {
        platform: 'darwin',
        runTmpDir: join(root, 'run-tmp'),
        sandboxAvailable: async () => ({ ok: true }),
        makeRunDirs: makeMockRunDirs,
        sandboxCommand: async (bin, args, _env, spec) => {
          capturedPrivateRoots = [...(spec.privateRoots ?? [])];
          return {
            bin,
            args,
            env: {},
            failure: () => undefined,
            dispose: async () => undefined,
          } as unknown as RelaySandboxCommand;
        },
      });
      await runner.run({
        bin: harness.bin,
        prompt: 'Check isolation',
        systemPrompt: '',
        cwd: root,
        permission: 'read-only',
        env: { ...process.env, [OPEN_AGENT_HOME_ENV]: customRoot },
        signal: new AbortController().signal,
        onEvent: () => undefined,
        requestApproval: async () => ({ allow: true }),
      });

      // Custom ACP run denies reading both all built-in OPEN_PROVIDERS/*/private AND <homesRoot>/acp
      for (const p of OPEN_PROVIDERS) {
        expect(capturedPrivateRoots).toContain(join(homesRoot, p, 'private'));
        // Never creates bogus `<homesRoot>/acp/<p>/private`
        expect(existsSync(join(homesRoot, 'acp', p))).toBe(false);
      }
      expect(capturedPrivateRoots).toContain(join(homesRoot, 'acp'));

      // Built-in open agent's privateRoots ALSO denies reading `<homesRoot>/acp`
      const builtinPrivate = privateRoots(join(homesRoot, 'opencode'), []);
      expect(builtinPrivate).toContain(join(homesRoot, 'acp'));
    });

    it('isolates env and injects API keys or custom endpoint OPENAI_BASE_URL in backend authMode, and suppresses session/load replay', async () => {
      const envEchoScript = writeFakeAcpScript(
        root,
        'env-echo-load',
        `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  } else if (req.method === 'session/load') {
    // Replayed update during session/load MUST be suppressed
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: req.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'STALE_REPLAY' } } },
    });
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        sessionId: req.params.sessionId,
        configOptions: [{ id: 'model', category: 'model', currentValue: 'old', options: [{ value: 'local/llama3' }] }],
      },
    });
  } else if (req.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/prompt') {
    const summary = JSON.stringify({
      base: process.env.OPENAI_BASE_URL ?? null,
      key: process.env.OPENAI_API_KEY ?? null,
      leakedAnthropic: process.env.ANTHROPIC_API_KEY ?? null,
      xdgSet: Boolean(process.env.XDG_CONFIG_HOME && process.env.HOME),
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: req.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: summary } } },
    });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
  }
});
rl.on('close', () => process.exit(0));
`,
      );
      const harness = makeHarness(envEchoScript, { authMode: 'backend', defaultModel: 'local/llama3' });
      const runner = customAcpRunner(harness, { platform: 'darwin', runTmpDir: join(root, 'run-tmp') });
      const events: AgentEvent[] = [];
      await runner.run({
        bin: harness.bin,
        prompt: 'Check env',
        systemPrompt: '',
        cwd: root,
        permission: 'full',
        sessionId: 'prior-sess-1',
        model: 'local/llama3',
        stateKey: 'conv-1.agent-1',
        backends: {
          apis: {},
          endpoints: [
            {
              id: 'local',
              name: 'Local',
              baseUrl: 'http://127.0.0.1:11434/v1',
              apiKey: 'ep-secret-123',
              models: ['llama3'],
            },
          ],
        },
        env: { ...process.env, ANTHROPIC_API_KEY: 'ambient-must-not-leak' },
        signal: new AbortController().signal,
        onEvent: (e) => events.push(e),
      });

      const texts = events.filter((e) => e.type === 'text').map((e) => e.text);
      expect(texts.join('')).not.toContain('STALE_REPLAY');
      const parsed = JSON.parse(texts[0]!) as {
        base: string | null;
        key: string | null;
        leakedAnthropic: string | null;
        xdgSet: boolean;
      };
      expect(parsed.base).toBe('http://127.0.0.1:11434/v1');
      expect(parsed.key).toBe('ep-secret-123');
      expect(parsed.leakedAnthropic).toBeNull();
      expect(parsed.xdgSet).toBe(true);
    });

    it('supports Qwen-style runtime env/model IDs, _meta.usage fallback, and strips synthetic probe models in backend mode', async () => {
      const qwenLikeScript = writeFakeAcpScript(
        root,
        'qwen-like',
        `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'qwen-code', version: '0.31.1' },
        agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, mcpCapabilities: { http: true }, promptCapabilities: { image: true } },
      },
    });
  } else if (req.method === 'session/new') {
    if (!process.env.OPENAI_API_KEY || !process.env.OPENAI_MODEL) {
      send({ jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'Authentication required' } });
      return;
    }
    const m = process.env.OPENAI_MODEL;
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        sessionId: 'qwen-sess-1',
        modes: {
          currentModeId: 'auto',
          availableModes: [
            { id: 'plan', name: 'Plan' },
            { id: 'auto-edit', name: 'Auto Edit' },
            { id: 'default', name: 'Default' },
            { id: 'yolo', name: 'YOLO' },
          ],
        },
        models: {
          currentModelId: '$runtime|openai|' + m + '(openai)',
          availableModels: [{ modelId: '$runtime|openai|' + m + '(openai)', name: m, _meta: { baseModelId: m } }],
        },
      },
    });
  } else if (req.method === 'session/set_mode') {
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/set_model') {
    // Would fail if Harness Relay tried to pass raw 'llama3' instead of recognizing the active runtime model id!
    send({ jsonrpc: '2.0', id: req.id, error: { code: -32602, message: 'Model not found: ' + req.params.modelId } });
  } else if (req.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: req.params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Qwen reply for ' + process.env.OPENAI_MODEL } },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: req.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: '' },
          _meta: { usage: { inputTokens: 21, outputTokens: 9, totalTokens: 30 } },
        },
      },
    });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
  }
});
rl.on('close', () => process.exit(0));
`,
      );

      // 1. Automated backend-mode probe passes without real API keys and strips the synthetic placeholder model.
      const report = await probeCustomAcpHarness(
        { bin: process.execPath, args: [qwenLikeScript], authMode: 'backend' },
        {
          ...mockSandboxPassDeps(),
          sandboxCommand: async (bin, args, env) =>
            ({
              bin,
              args,
              env,
              failure: () => undefined,
              dispose: async () => undefined,
            }) as unknown as RelaySandboxCommand,
        },
      );
      expect(report.verdict).toBe('pass');
      expect(report.capabilities.sandboxOk).toBe(true);
      expect(report.capabilities.models).toEqual([]);
      expect(report.capabilities.defaultModel).toBeUndefined();

      // 2. pickCustomAcpMode prefers 'default' over 'auto-edit'/'acceptEdits'/'dontAsk' below full.
      expect(
        pickCustomAcpMode('edit', [
          { id: 'plan', name: 'Plan' },
          { id: 'auto-edit', name: 'Auto Edit' },
          { id: 'acceptEdits', name: 'Accept edits' },
          { id: 'dontAsk', name: "Don't ask" },
          { id: 'default', name: 'Default' },
          { id: 'yolo', name: 'YOLO' },
        ]),
      ).toBe('default');
      expect(
        pickCustomAcpMode('read-only', [
          { id: 'dontAsk', name: "Don't ask" },
          { id: 'never-ask', name: 'Never ask' },
          { id: 'plan', name: 'Plan' },
        ]),
      ).toBe('plan');
      expect(
        pickCustomAcpMode('edit', [
          { id: 'acceptEdits', name: 'Accept edits' },
          { id: 'auto-edit', name: 'Auto edit' },
        ]),
      ).toBeUndefined();

      // 3. resolveCustomAcpModelId matches preferred exact id first (disambiguating multi-provider models),
      //    Qwen runtime IDs via _meta.baseModelId, and MiniMax IDs via suffix.
      expect(
        resolveCustomAcpModelId(
          'gpt-5',
          {
            models: {
              currentModelId: 'openrouter/gpt-5',
              availableModels: [
                { modelId: 'openai/gpt-5', name: 'gpt-5' },
                { modelId: 'openrouter/gpt-5', name: 'gpt-5' },
              ],
            },
          },
          'openai/gpt-5',
        ),
      ).toEqual({ target: 'set_model', modelId: 'openai/gpt-5' });
      expect(
        resolveCustomAcpModelId('llama3', {
          models: {
            currentModelId: '$runtime|openai|llama3(openai)',
            availableModels: [{ modelId: '$runtime|openai|llama3(openai)', name: 'llama3', _meta: { baseModelId: 'llama3' } } as any],
          },
        }),
      ).toEqual({ target: 'set_model', modelId: '$runtime|openai|llama3(openai)' });
      expect(
        resolveCustomAcpModelId('test-model', {
          models: {
            currentModelId: 'minimax/MiniMax-M4',
            availableModels: [{ modelId: 'custom_provider:mock/test-model', name: 'test-model' }],
          },
        }),
      ).toEqual({ target: 'set_model', modelId: 'custom_provider:mock/test-model' });

      // 4. Runtime turn injects OPENAI_MODEL, skips redundant set_model, and reads _meta.usage fallback.
      const harness = makeHarness(qwenLikeScript, { authMode: 'backend', defaultModel: 'local/llama3' });
      const runner = customAcpRunner(harness, { platform: 'darwin', runTmpDir: join(root, 'run-tmp') });
      const events: AgentEvent[] = [];
      const res = await runner.run({
        bin: harness.bin,
        prompt: 'Hi Qwen',
        systemPrompt: '',
        cwd: root,
        permission: 'full',
        model: 'local/llama3',
        backends: {
          apis: {},
          endpoints: [{ id: 'local', name: 'Local', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: 'k', models: ['llama3'] }],
        },
        env: { ...process.env },
        signal: new AbortController().signal,
        onEvent: (e) => events.push(e),
      });
      expect(
        events
          .filter((e) => e.type === 'text')
          .map((e) => e.text)
          .join(''),
      ).toBe('Qwen reply for llama3');
      expect(res.inputTokens).toBe(21);
      expect(res.outputTokens).toBe(9);
    });

    it('applies MiniMax-style permissionMode configOption safely and seeds own-mode sandbox homes without following symlinks', async () => {
      const mcodeLikeScript = writeFakeAcpScript(
        root,
        'mcode-like',
        `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let permMode = 'auto';
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.method === 'initialize') {
    send({ jsonrpc: '2.0', id: req.id, result: { protocolVersion: 1, agentInfo: { name: 'minimax-code', version: '0.9.2' }, agentCapabilities: {} } });
  } else if (req.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: req.id,
      result: {
        sessionId: 'mvs-1',
        modes: { currentModeId: 'default', availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }] },
        configOptions: [
          {
            id: 'permissionMode',
            category: '_permission',
            currentValue: permMode,
            options: [
              { value: 'default', name: 'Ask' },
              { value: 'auto', name: 'Auto' },
              { value: 'bypassPermissions', name: 'Full access' },
            ],
          },
        ],
      },
    });
  } else if (req.method === 'session/set_mode') {
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/set_config_option') {
    if (req.params.configId === 'permissionMode') permMode = req.params.value;
    send({ jsonrpc: '2.0', id: req.id, result: {} });
  } else if (req.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: req.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'permMode:' + permMode } } },
    });
    send({ jsonrpc: '2.0', id: req.id, result: { stopReason: 'end_turn' } });
  }
});
rl.on('close', () => process.exit(0));
`,
      );

      // 1. In read-only/edit, permissionMode is forced from 'auto' to 'default' (Ask) and never picks
      //    bypass/negated-ask/auto options (including 'Auto (default)' or 'dontAsk'); in full, picks bypassPermissions.
      expect(
        pickCustomAcpPermissionConfig('edit', [
          {
            id: 'permissionMode',
            category: '_permission',
            currentValue: 'auto',
            options: [
              { value: 'auto', name: 'Auto (default)' },
              { value: 'dontAsk', name: "Don't ask" },
              { value: 'never-ask', name: 'Never ask' },
              { value: 'acceptEdits', name: 'Accept edits' },
              { value: 'default', name: 'Ask' },
            ],
          },
        ])?.value,
      ).toBe('default');
      expect(
        pickCustomAcpPermissionConfig('read-only', [
          {
            id: 'permissionMode',
            category: '_permission',
            currentValue: 'auto',
            options: [
              { value: 'auto', name: 'Auto (default)' },
              { value: 'dontAsk', name: "Don't ask" },
              { value: 'acceptEdits', name: 'Accept edits' },
            ],
          },
        ]),
      ).toBeUndefined();

      const harness = makeHarness(mcodeLikeScript, { authMode: 'own' });
      const runner = customAcpRunner(harness, {
        platform: 'darwin',
        runTmpDir: join(root, 'run-tmp'),
        sandboxAvailable: async () => ({ ok: true }),
        makeRunDirs: makeMockRunDirs,
        sandboxCommand: mockSandboxCommand,
      });

      const roEvents: AgentEvent[] = [];
      await runner.run({
        bin: harness.bin,
        prompt: 'Check perm',
        systemPrompt: '',
        cwd: root,
        permission: 'read-only',
        env: { ...process.env },
        signal: new AbortController().signal,
        onEvent: (e) => roEvents.push(e),
      });
      expect(
        roEvents
          .filter((e) => e.type === 'text')
          .map((e) => e.text)
          .join(''),
      ).toBe('permMode:default');

      const fullEvents: AgentEvent[] = [];
      await runner.run({
        bin: harness.bin,
        prompt: 'Check perm full',
        systemPrompt: '',
        cwd: root,
        permission: 'full',
        env: { ...process.env },
        signal: new AbortController().signal,
        onEvent: (e) => fullEvents.push(e),
      });
      expect(
        fullEvents
          .filter((e) => e.type === 'text')
          .map((e) => e.text)
          .join(''),
      ).toBe('permMode:bypassPermissions');

      // 2. prepareCustomAcpOwnHome seeds .minimax (respecting --profile) and .qwen (marking settings.json read-only) while skipping symlinks.
      const fakeHome = mkdtempSync(join(root, 'own-home-'));
      const stateDir = mkdtempSync(join(root, 'own-state-'));
      const tmpDir = mkdtempSync(join(root, 'own-tmp-'));
      const secretOutside = join(root, 'outside-secret.txt');
      writeFileSync(secretOutside, 'TOP_SECRET');
      mkdirSync(join(fakeHome, '.minimax-work', 'auth'), { recursive: true });
      writeFileSync(join(fakeHome, '.minimax-work', 'config.yaml'), 'defaultModel: minimax/MiniMax-M4\n');
      writeFileSync(join(fakeHome, '.minimax-work', 'auth', 'token.json'), '{"ok":true}');
      if (process.platform !== 'win32') {
        symlinkSync(secretOutside, join(fakeHome, '.minimax-work', 'auth', 'evil-link.json'));
      }
      const seededMini = prepareCustomAcpOwnHome(fakeHome, stateDir, tmpDir, 'mcode', ['acp', '--profile', 'work'], 'minimax-code');
      expect(seededMini?.envPatch.HOME).toBe(stateDir);
      expect(seededMini?.envPatch.MINIMAX_DATA_DIR).toBe(join(stateDir, '.minimax-work'));
      expect(seededMini?.readOnly).toEqual([join(stateDir, '.minimax-work', 'config.yaml')]);
      expect(readFileSync(join(stateDir, '.minimax-work', 'config.yaml'), 'utf8')).toContain('MiniMax-M4');
      expect(readFileSync(join(stateDir, '.minimax-work', 'auth', 'token.json'), 'utf8')).toBe('{"ok":true}');
      expect(existsSync(join(stateDir, '.minimax-work', 'auth', 'evil-link.json'))).toBe(false);

      // 3. Even when $HOME/.qwen/settings.json is absent, settings.json is created empty and pinned read-only.
      const emptyQwenHome = mkdtempSync(join(root, 'empty-qwen-home-'));
      const emptyQwenState = mkdtempSync(join(root, 'empty-qwen-state-'));
      const seededEmptyQwen = prepareCustomAcpOwnHome(emptyQwenHome, emptyQwenState, tmpDir, 'qwen', ['--acp'], 'qwen-code');
      expect(seededEmptyQwen?.readOnly).toEqual([join(emptyQwenState, '.qwen', 'settings.json')]);
      expect(readFileSync(join(emptyQwenState, '.qwen', 'settings.json'), 'utf8')).toBe('{}\n');

      // 4. Destination symlink resistance: symlinks planted in a reused stateDir (dirs & files) are
      //    replaced safely and NEVER write into outside canary targets.
      mkdirSync(join(fakeHome, '.qwen'), { recursive: true });
      writeFileSync(join(fakeHome, '.qwen', 'settings.json'), '{"model":{"name":"qwen"}}');
      writeFileSync(join(fakeHome, '.qwen', 'oauth_creds.json'), '{"token":"seeded"}');
      if (process.platform !== 'win32') {
        const victimDir = mkdtempSync(join(root, 'victim-dir-'));
        const victimFile = join(victimDir, 'canary.txt');
        writeFileSync(victimFile, 'UNTOUCHED');
        const poisonedState = mkdtempSync(join(root, 'poisoned-state-'));

        // Plant directory symlinks at .qwen, .minimax-work, and config
        symlinkSync(victimDir, join(poisonedState, '.qwen'));
        symlinkSync(victimDir, join(poisonedState, '.minimax-work'));
        symlinkSync(victimDir, join(poisonedState, 'config'));

        const resQwen = prepareCustomAcpOwnHome(fakeHome, poisonedState, tmpDir, 'qwen', ['--acp'], 'qwen-code');
        expect(resQwen?.readOnly).toEqual([join(poisonedState, '.qwen', 'settings.json')]);
        expect(lstatSync(join(poisonedState, '.qwen')).isDirectory()).toBe(true);
        expect(lstatSync(join(poisonedState, '.qwen')).isSymbolicLink()).toBe(false);
        expect(lstatSync(join(poisonedState, 'config')).isSymbolicLink()).toBe(false);
        expect(existsSync(join(victimDir, 'settings.json'))).toBe(false);
        expect(existsSync(join(victimDir, 'oauth_creds.json'))).toBe(false);

        const resMini = prepareCustomAcpOwnHome(fakeHome, poisonedState, tmpDir, 'mcode', ['acp', '--profile', 'work'], 'minimax-code');
        expect(resMini?.envPatch.MINIMAX_DATA_DIR).toBe(join(poisonedState, '.minimax-work'));
        expect(lstatSync(join(poisonedState, '.minimax-work')).isSymbolicLink()).toBe(false);
        expect(existsSync(join(victimDir, 'config.yaml'))).toBe(false);
        expect(existsSync(join(victimDir, 'auth'))).toBe(false);

        // Now plant file symlinks + nested auth dir symlink inside real directories for a second turn
        rmSync(join(poisonedState, '.qwen', 'oauth_creds.json'));
        symlinkSync(victimFile, join(poisonedState, '.qwen', 'oauth_creds.json'));
        rmSync(join(poisonedState, '.minimax-work', 'config.yaml'));
        symlinkSync(victimFile, join(poisonedState, '.minimax-work', 'config.yaml'));
        rmSync(join(poisonedState, '.minimax-work', 'auth'), { recursive: true, force: true });
        symlinkSync(victimDir, join(poisonedState, '.minimax-work', 'auth'));

        prepareCustomAcpOwnHome(fakeHome, poisonedState, tmpDir, 'qwen', ['--acp'], 'qwen-code');
        prepareCustomAcpOwnHome(fakeHome, poisonedState, tmpDir, 'mcode', ['acp', '--profile', 'work'], 'minimax-code');

        expect(readFileSync(victimFile, 'utf8')).toBe('UNTOUCHED');
        expect(existsSync(join(victimDir, 'token.json'))).toBe(false);
        expect(lstatSync(join(poisonedState, '.qwen', 'oauth_creds.json')).isSymbolicLink()).toBe(false);
        expect(lstatSync(join(poisonedState, '.minimax-work', 'config.yaml')).isSymbolicLink()).toBe(false);
        expect(lstatSync(join(poisonedState, '.minimax-work', 'auth')).isSymbolicLink()).toBe(false);
      }

      const seededQwen = prepareCustomAcpOwnHome(fakeHome, stateDir, tmpDir, 'qwen', ['--acp'], 'qwen-code');
      expect(seededQwen?.readOnly).toEqual([join(stateDir, '.qwen', 'settings.json')]);
      expect(lstatSync(join(stateDir, '.qwen', 'settings.json')).isFile()).toBe(true);
    });
  });
});

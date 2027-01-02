import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG, CONFIG_PROBLEMS, ENV_LIMITS, limitsOf, readConfig, readEnvLimits } from '../src/server/config';
import { DEFAULT_LIMITS } from '../src/shared/types';

describe('server configuration from the environment', () => {
  it('keeps the defaults when nothing is set (or only blanks)', () => {
    const { config, problems } = readConfig({});
    expect(problems).toEqual([]);
    expect(config).toEqual({
      maxAccounts: 10,
      maxTeamAgents: 8,
      maxAutoTeamAgents: 5,
      turnTimeoutMinutes: 24 * 60,
      turnTimeoutMs: 24 * 60 * 60_000,
      checkAutoFixes: 3,
      jobsPerChat: 2,
      jobsRunning: 4,
      jobMaxHours: 24,
      jobWakesInARow: 10,
      turnRetries: 2,
      modelSwitches: 2,
      restartResumes: 10,
      turnHeartbeatMinutes: 15,
      freshHistoryMaxChars: 200_000,
      eventRetries: 2,
      eventRetryMinutes: 2,
      pauseReminderHours: 4,
      autonomousBudgetUsd: 20,
      autonomousBudgetTokens: 20_000_000,
      projectPlanMaxThreads: 6,
      projectAdjustmentLimit: 8,
      projectTaskWakes: 3,
      projectMaxDependsOn: 10,
      projectMaxCards: 200,
      expectReplyReminderHours: 4,
      expectReplyTimeoutHours: 24,
      taskWakeBatchSeconds: 3,
      taskWakeWindowMinutes: 10,
      taskWakesPerWindow: 3,
      globalMaxConcurrentRuns: 0,
      voiceModelBaseUrl: undefined,
      voiceEngineBaseUrl: undefined,
      voiceDir: undefined,
      voiceProvided: false,
      runCode: false,
      chatTitles: true,
      focusReading: true,
      techDepth: 'plain',
      coachingMode: true,
      quietRuns: true,
      longTermMemory: true,
      memoryArchiveRetentionDays: 30,
      memoryLegacyRanking: false,
      memoryEmbedding: {
        enabled: false,
        provider: 'ollama',
        baseUrl: 'http://127.0.0.1:11434',
        model: 'nomic-embed-text',
      },
      suggestions: true,
      experienceDistillation: true,
      backgroundJobs: true,
      generativeUi: true,
      memberAvatars: true,
      headlessWindows: false,
      telemetry: false,
      workspaceIndex: true,
      workspaceIndexMinFiles: 10,
      workspaceIndexMaxFileKb: 2048,
      workspaceIndexMaxFiles: 10_000,
      workspaceIndexMaxRows: 100,
      workspaceIndexMaxChars: 16_000,
      costProxy: 'medium',
      costProxyMaxBodyMb: 32,
    });
    expect(limitsOf(config)).toEqual(DEFAULT_LIMITS);
    const blank = readConfig({
      RELAY_MAX_ACCOUNTS: ' ',
      RELAY_MAX_TEAM_AGENTS: '',
      RELAY_MAX_AUTO_TEAM_AGENTS: ' ',
      RELAY_TURN_TIMEOUT_MIN: '',
      RELAY_CHECK_AUTO_FIXES: ' ',
      RELAY_JOBS_PER_CHAT: ' ',
      RELAY_JOBS_RUNNING: '',
      RELAY_JOB_MAX_HOURS: ' ',
      RELAY_JOB_WAKES_IN_A_ROW: '',
      RELAY_TURN_RETRIES: ' ',
      RELAY_MODEL_SWITCHES: '',
      RELAY_RESTART_RESUMES: ' ',
      RELAY_PROJECT_PLAN_MAX_THREADS: ' ',
      RELAY_PROJECT_ADJUSTMENT_LIMIT: '',
      RELAY_PROJECT_TASK_WAKES: ' ',
      RELAY_PROJECT_MAX_DEPENDS_ON: '',
      RELAY_PROJECT_MAX_CARDS: ' ',
      RELAY_VOICE_DIR: '  ',
      RELAY_VOICE_PROVIDED: ' ',
      RELAY_VOICE_MODEL_BASE_URL: '',
      RELAY_RUN_CODE: ' ',
      RELAY_CHAT_TITLES: ' ',
      RELAY_FOCUS_READING: '',
      RELAY_LONG_TERM_MEMORY: '',
      RELAY_SUGGESTIONS: ' ',
      RELAY_EXPERIENCE_DISTILLATION: ' ',
      RELAY_BACKGROUND_JOBS: ' ',
      RELAY_GENERATIVE_UI: ' ',
      RELAY_MEMBER_AVATARS: ' ',
    });
    expect(blank).toEqual({ config, problems: [] });
  });

  it('shows member character avatars unless RELAY_MEMBER_AVATARS is off, and refuses a value that is neither', () => {
    expect(readConfig({}).config.memberAvatars).toBe(true);
    expect(readConfig({ RELAY_MEMBER_AVATARS: 'on' }).config.memberAvatars).toBe(true);
    expect(readConfig({ RELAY_MEMBER_AVATARS: ' Off ' })).toMatchObject({ config: { memberAvatars: false }, problems: [] });
    expect(readConfig({ RELAY_MEMBER_AVATARS: 'maybe' }).problems).toEqual(['RELAY_MEMBER_AVATARS=maybe is neither on nor off.']);
  });

  it('names new conversations unless RELAY_CHAT_TITLES is off, and refuses a value that is neither', () => {
    expect(readConfig({}).config.chatTitles).toBe(true);
    expect(readConfig({ RELAY_CHAT_TITLES: 'on' }).config.chatTitles).toBe(true);
    expect(readConfig({ RELAY_CHAT_TITLES: ' OFF ' })).toMatchObject({ config: { chatTitles: false }, problems: [] });
    expect(readConfig({ RELAY_CHAT_TITLES: 'sometimes' }).problems).toEqual(['RELAY_CHAT_TITLES=sometimes is neither on nor off.']);
  });

  it('opens chats in focus reading unless RELAY_FOCUS_READING is off, and refuses a value that is neither', () => {
    expect(readConfig({}).config.focusReading).toBe(true);
    expect(readConfig({ RELAY_FOCUS_READING: 'on' }).config.focusReading).toBe(true);
    expect(readConfig({ RELAY_FOCUS_READING: ' Off ' })).toMatchObject({ config: { focusReading: false }, problems: [] });
    expect(readConfig({ RELAY_FOCUS_READING: 'maybe' }).problems).toEqual(['RELAY_FOCUS_READING=maybe is neither on nor off.']);
  });

  it('keeps long-term memory, suggestions to explore, and experience distillation on unless each is set to off, and refuses a value that is neither', () => {
    expect(readConfig({})).toMatchObject({
      config: { longTermMemory: true, suggestions: true, experienceDistillation: true },
      problems: [],
    });
    expect(readConfig({ RELAY_LONG_TERM_MEMORY: 'On', RELAY_SUGGESTIONS: 'on', RELAY_EXPERIENCE_DISTILLATION: 'ON' }).config).toMatchObject(
      {
        longTermMemory: true,
        suggestions: true,
        experienceDistillation: true,
      },
    );
    expect(readConfig({ RELAY_LONG_TERM_MEMORY: ' off ' })).toMatchObject({
      config: { longTermMemory: false, suggestions: true, experienceDistillation: true },
      problems: [],
    });
    expect(readConfig({ RELAY_SUGGESTIONS: 'OFF', RELAY_EXPERIENCE_DISTILLATION: ' off ' })).toMatchObject({
      config: { longTermMemory: true, suggestions: false, experienceDistillation: false },
      problems: [],
    });
    expect(readConfig({ RELAY_LONG_TERM_MEMORY: 'yes', RELAY_SUGGESTIONS: '0', RELAY_EXPERIENCE_DISTILLATION: 'nope' }).problems).toEqual([
      'RELAY_LONG_TERM_MEMORY=yes is neither on nor off.',
      'RELAY_SUGGESTIONS=0 is neither on nor off.',
      'RELAY_EXPERIENCE_DISTILLATION=nope is neither on nor off.',
    ]);
  });

  it('lets members start background jobs unless RELAY_BACKGROUND_JOBS is off, and refuses a value that is neither', () => {
    expect(readConfig({}).config.backgroundJobs).toBe(true);
    expect(readConfig({ RELAY_BACKGROUND_JOBS: 'On' }).config.backgroundJobs).toBe(true);
    expect(readConfig({ RELAY_BACKGROUND_JOBS: ' off ' })).toMatchObject({ config: { backgroundJobs: false }, problems: [] });
    expect(readConfig({ RELAY_BACKGROUND_JOBS: 'later' }).problems).toEqual(['RELAY_BACKGROUND_JOBS=later is neither on nor off.']);
  });

  it('turns on interactive replies unless RELAY_GENERATIVE_UI is off, and refuses a value that is neither', () => {
    expect(readConfig({}).config.generativeUi).toBe(true);
    expect(readConfig({ RELAY_GENERATIVE_UI: 'On' }).config.generativeUi).toBe(true);
    expect(readConfig({ RELAY_GENERATIVE_UI: ' off ' })).toMatchObject({ config: { generativeUi: false }, problems: [] });
    expect(readConfig({ RELAY_GENERATIVE_UI: 'maybe' }).problems).toEqual(['RELAY_GENERATIVE_UI=maybe is neither on nor off.']);
  });

  it('turns on RLM mode with its sub-model as <backend>/<model>, which turns run_code on too', () => {
    expect(readConfig({ RELAY_RLM: ' anthropic/claude-haiku-5-5 ' })).toMatchObject({
      config: { runCode: true, rlmModel: 'anthropic/claude-haiku-5-5' },
      problems: [],
    });
    // One of the user's own endpoints, whose model name may hold a `/` itself.
    expect(readConfig({ RELAY_RLM: 'homelab/Qwen/Qwen3-30B-A3B', RELAY_RUN_CODE: 'on' }).config).toMatchObject({
      runCode: true,
      rlmModel: 'homelab/Qwen/Qwen3-30B-A3B',
    });
    for (const off of ['', 'off', 'OFF']) {
      const read = readConfig({ RELAY_RLM: off });
      expect(read.problems).toEqual([]);
      expect(read.config.rlmModel).toBeUndefined();
      expect(read.config.runCode).toBe(false);
    }
    // Through a CLI that can run with no tool, as one of its accounts.
    expect(readConfig({ RELAY_RLM: 'cli:claude/haiku' }).config).toMatchObject({ runCode: true, rlmModel: 'cli:claude/haiku' });
    expect(readConfig({ RELAY_RLM: 'cli:copilot:work' }).problems).toEqual([]);
    // Not a model: `on` names none; nor a CLI whose runs keep a tool.
    for (const raw of ['on', 'claude-haiku-5-5', '/model', 'openai/', 'cli:codex/gpt-6.2-sol']) {
      const read = readConfig({ RELAY_RLM: raw });
      expect(read.config.rlmModel).toBeUndefined();
      expect(read.problems).toEqual([
        `RELAY_RLM=${raw} must be off, or the sub-model as <backend>/<model> (a model connection in Settings), such as anthropic/claude-haiku-5-5, or through claude, copilot, muse as cli:<provider>[:<account>][/<model>], such as cli:claude/haiku.`,
      ]);
    }
    // RLM mode is run_code's: turning run_code off with it is refused rather than one of them ignored.
    expect(readConfig({ RELAY_RLM: 'openai/gpt-5.4-nano', RELAY_RUN_CODE: 'off' }).problems).toEqual([
      'RELAY_RLM needs run_code: leave RELAY_RUN_CODE unset, or set it to on.',
    ]);
  });

  it('gives agents run_code only when RELAY_RUN_CODE is on, and refuses a value that is neither on nor off', () => {
    expect(readConfig({ RELAY_RUN_CODE: 'on' })).toMatchObject({ config: { runCode: true }, problems: [] });
    expect(readConfig({ RELAY_RUN_CODE: ' ON ' }).config.runCode).toBe(true);
    expect(readConfig({ RELAY_RUN_CODE: 'off' })).toMatchObject({ config: { runCode: false }, problems: [] });
    expect(readConfig({ RELAY_RUN_CODE: 'Off' }).config.runCode).toBe(false);
    // Not read as on: the server refuses to start rather than guess.
    for (const raw of ['1', 'true', 'yes', 'enabled']) {
      const read = readConfig({ RELAY_RUN_CODE: raw });
      expect(read.config.runCode).toBe(false);
      expect(read.problems).toEqual([`RELAY_RUN_CODE=${raw} is neither on nor off.`]);
    }
  });

  it("takes another cloud's Microsoft sign-in and Graph over https, or a stand-in's over http on this computer only", () => {
    const national = readConfig({
      RELAY_MICROSOFT_LOGIN_URL: 'https://login.microsoftonline.us/',
      RELAY_MICROSOFT_GRAPH_URL: ' https://graph.microsoft.us ',
    });
    expect(national.problems).toEqual([]);
    expect(national.config).toMatchObject({
      microsoftLoginUrl: 'https://login.microsoftonline.us',
      microsoftGraphUrl: 'https://graph.microsoft.us',
    });
    expect(readConfig({ RELAY_MICROSOFT_LOGIN_URL: 'http://127.0.0.1:9000' }).config.microsoftLoginUrl).toBe('http://127.0.0.1:9000');
    const plain = readConfig({ RELAY_MICROSOFT_LOGIN_URL: 'http://login.example.com', RELAY_MICROSOFT_GRAPH_URL: 'graph' });
    expect(plain.config.microsoftLoginUrl).toBeUndefined();
    expect(plain.config.microsoftGraphUrl).toBeUndefined();
    expect(plain.problems).toEqual([
      'RELAY_MICROSOFT_LOGIN_URL must be an https URL (plain http only to this computer).',
      'RELAY_MICROSOFT_GRAPH_URL is not a URL.',
    ]);
  });

  it("takes publishing's stand-ins on this computer only, and a folder of stand-in repositories", () => {
    const local = readConfig({
      RELAY_RENDER_API_URL: 'http://127.0.0.1:9100/v1',
      RELAY_NEON_API_URL: 'http://localhost:9101/api/v2',
      RELAY_PUBLISH_GIT_DIR: '/tmp/github',
    });
    expect(local.problems).toEqual([]);
    expect(local.config).toMatchObject({
      renderApiUrl: 'http://127.0.0.1:9100/v1',
      neonApiUrl: 'http://localhost:9101/api/v2',
      publishGitDir: resolve('/tmp/github'),
    });
    // A key goes there: never to another host, not even over https.
    const elsewhere = readConfig({ RELAY_RENDER_API_URL: 'https://api.render.example', RELAY_NEON_API_URL: 'http://10.0.0.2' });
    expect(elsewhere.config.renderApiUrl).toBeUndefined();
    expect(elsewhere.config.neonApiUrl).toBeUndefined();
    expect(elsewhere.problems).toEqual([
      "RELAY_RENDER_API_URL must be a stand-in's URL on this computer (127.0.0.1, localhost or [::1]).",
      "RELAY_NEON_API_URL must be a stand-in's URL on this computer (127.0.0.1, localhost or [::1]).",
    ]);
    expect(readConfig({ RELAY_PUBLISH_GIT_DIR: 'relative' }).problems).toHaveLength(1);
  });

  it("takes the end-to-end tests' stand-in for a computer that shows windows: off unless on", () => {
    expect(readConfig({}).config.headlessWindows).toBe(false);
    expect(readConfig({ RELAY_HEADLESS_WINDOWS: 'ON' }).config.headlessWindows).toBe(true);
    expect(readConfig({ RELAY_HEADLESS_WINDOWS: 'off' }).config.headlessWindows).toBe(false);
    const wrong = readConfig({ RELAY_HEADLESS_WINDOWS: '1' });
    expect(wrong.config.headlessWindows).toBe(false);
    expect(wrong.problems).toEqual(['RELAY_HEADLESS_WINDOWS=1 is neither on nor off.']);
  });

  it("takes Microsoft's mail servers as host:port, TLS or STARTTLS as the port says, plain TCP only to this computer", () => {
    const other = readConfig({ RELAY_MICROSOFT_IMAP: 'outlook.office365.us:993', RELAY_MICROSOFT_SMTP: ' smtp.office365.us:587 ' });
    expect(other.problems).toEqual([]);
    expect(other.config).toMatchObject({
      microsoftImap: { host: 'outlook.office365.us', port: 993, security: 'tls' },
      microsoftSmtp: { host: 'smtp.office365.us', port: 587, security: 'starttls' },
    });
    expect(readConfig({ RELAY_MICROSOFT_IMAP: 'imap.example.com:143' }).config.microsoftImap!.security).toBe('starttls');
    expect(readConfig({ RELAY_MICROSOFT_SMTP: 'smtp.example.com:465' }).config.microsoftSmtp!.security).toBe('tls');
    // A stand-in on this computer: plain TCP.
    const stand = readConfig({ RELAY_MICROSOFT_IMAP: '127.0.0.1:1143', RELAY_MICROSOFT_SMTP: '[::1]:1025' });
    expect(stand.config.microsoftImap).toEqual({ host: '127.0.0.1', port: 1143, security: 'none' });
    expect(stand.config.microsoftSmtp).toEqual({ host: '::1', port: 1025, security: 'none' });
    const bad = readConfig({ RELAY_MICROSOFT_IMAP: 'imaps://outlook.office365.com', RELAY_MICROSOFT_SMTP: 'smtp.example.com:70000' });
    expect(bad.config.microsoftImap).toBeUndefined();
    expect(bad.config.microsoftSmtp).toBeUndefined();
    expect(bad.problems).toEqual([
      "RELAY_MICROSOFT_IMAP must be a mail server's host:port.",
      "RELAY_MICROSOFT_SMTP must be a mail server's host:port.",
    ]);
  });

  it('reads the limits and the turn timeout as whole numbers in their ranges', () => {
    const { config, problems } = readConfig({ RELAY_MAX_ACCOUNTS: '20', RELAY_MAX_TEAM_AGENTS: ' 16 ', RELAY_TURN_TIMEOUT_MIN: '90' });
    expect(problems).toEqual([]);
    expect(limitsOf(config)).toEqual({ ...DEFAULT_LIMITS, maxAccounts: 20, maxTeamAgents: 16, turnTimeoutMinutes: 90 });
    expect(config.turnTimeoutMs).toBe(90 * 60_000);
    expect(limitsOf(readConfig({ RELAY_MAX_ACCOUNTS: '1', RELAY_MAX_TEAM_AGENTS: '32', RELAY_TURN_TIMEOUT_MIN: '10080' }).config)).toEqual({
      ...DEFAULT_LIMITS,
      maxAccounts: 1,
      maxTeamAgents: 32,
      turnTimeoutMinutes: 10080,
    });
    expect(readConfig({ RELAY_TURN_TIMEOUT_MIN: '1' }).config.turnTimeoutMs).toBe(60_000);
    // New runtime limits: RELAY_MAX_AUTO_TEAM_AGENTS and RELAY_CHECK_AUTO_FIXES.
    const extra = readConfig({ RELAY_MAX_TEAM_AGENTS: '10', RELAY_MAX_AUTO_TEAM_AGENTS: '7', RELAY_CHECK_AUTO_FIXES: '5' });
    expect(extra.problems).toEqual([]);
    expect(limitsOf(extra.config)).toEqual({ ...DEFAULT_LIMITS, maxTeamAgents: 10, maxAutoTeamAgents: 7, checkAutoFixes: 5 });
    // Lowering RELAY_MAX_TEAM_AGENTS alone below default 5 is allowed (planner caps at maxTeamAgents).
    expect(readConfig({ RELAY_MAX_TEAM_AGENTS: '2' }).problems).toEqual([]);
    // Explicitly setting RELAY_MAX_AUTO_TEAM_AGENTS above RELAY_MAX_TEAM_AGENTS is refused.
    expect(readConfig({ RELAY_MAX_AUTO_TEAM_AGENTS: '10' }).problems).toEqual([
      'RELAY_MAX_AUTO_TEAM_AGENTS=10 is more than the members a team may have (RELAY_MAX_TEAM_AGENTS=8): raise that too, or lower it.',
    ]);
    expect(readConfig({ RELAY_MAX_TEAM_AGENTS: '4', RELAY_MAX_AUTO_TEAM_AGENTS: '5' }).problems).toHaveLength(1);
    // An invalid RELAY_MAX_AUTO_TEAM_AGENTS when RELAY_MAX_TEAM_AGENTS < 5 reports only the parse error, not a bogus cross-limit error.
    const badAuto = readConfig({ RELAY_MAX_TEAM_AGENTS: '3', RELAY_MAX_AUTO_TEAM_AGENTS: 'abc' });
    expect(badAuto.problems).toHaveLength(1);
    expect(badAuto.problems[0]).toContain('RELAY_MAX_AUTO_TEAM_AGENTS=abc');
    expect(readEnvLimits({ RELAY_MAX_TEAM_AGENTS: '8', RELAY_CHECK_AUTO_FIXES: '6', RELAY_MAX_ACCOUNTS: 'bad' })).toEqual({
      maxTeamAgents: 8,
      checkAutoFixes: 6,
    });
  });

  it("reads background jobs' limits as whole numbers in their ranges, a chat's no more than the server's", () => {
    const set = readConfig({
      RELAY_JOBS_PER_CHAT: ' 3 ',
      RELAY_JOBS_RUNNING: '6',
      RELAY_JOB_MAX_HOURS: '72',
      RELAY_JOB_WAKES_IN_A_ROW: '25',
    });
    expect(set.problems).toEqual([]);
    expect(limitsOf(set.config)).toEqual({ ...DEFAULT_LIMITS, jobsPerChat: 3, jobsRunning: 6, jobMaxHours: 72, jobWakesInARow: 25 });
    // Each end of its range.
    expect(
      limitsOf(
        readConfig({ RELAY_JOBS_PER_CHAT: '1', RELAY_JOBS_RUNNING: '1', RELAY_JOB_MAX_HOURS: '1', RELAY_JOB_WAKES_IN_A_ROW: '1' }).config,
      ),
    ).toEqual({ ...DEFAULT_LIMITS, jobsPerChat: 1, jobsRunning: 1, jobMaxHours: 1, jobWakesInARow: 1 });
    expect(
      readConfig({ RELAY_JOBS_PER_CHAT: '16', RELAY_JOBS_RUNNING: '64', RELAY_JOB_MAX_HOURS: '168', RELAY_JOB_WAKES_IN_A_ROW: '100' }),
    ).toMatchObject({ config: { jobsPerChat: 16, jobsRunning: 64, jobMaxHours: 168, jobWakesInARow: 100 }, problems: [] });
    // Only the server's raised: a chat keeps its 2.
    expect(readConfig({ RELAY_JOBS_RUNNING: '10' })).toMatchObject({ config: { jobsPerChat: 2, jobsRunning: 10 }, problems: [] });
    // A chat's above the server's (its own, or the default 4) could never apply: refused, naming both.
    expect(readConfig({ RELAY_JOBS_PER_CHAT: '6' }).problems).toEqual([
      'RELAY_JOBS_PER_CHAT=6 is more than the background jobs this server runs at once (RELAY_JOBS_RUNNING=4): raise that too, or lower it.',
    ]);
    expect(readConfig({ RELAY_JOBS_PER_CHAT: '3', RELAY_JOBS_RUNNING: '2' }).problems).toHaveLength(1);
  });

  it('reads the automatic retries, model switches (0 to 5) and restarts carried on (0 to 20)', () => {
    const set = readConfig({ RELAY_TURN_RETRIES: '0', RELAY_MODEL_SWITCHES: ' 5 ', RELAY_RESTART_RESUMES: '15' });
    expect(set.problems).toEqual([]);
    expect(limitsOf(set.config)).toEqual({ ...DEFAULT_LIMITS, turnRetries: 0, modelSwitches: 5, restartResumes: 15 });
    for (const [name, value, max] of [
      ['RELAY_TURN_RETRIES', '6', 5],
      ['RELAY_TURN_RETRIES', '-1', 5],
      ['RELAY_MODEL_SWITCHES', 'two', 5],
      ['RELAY_RESTART_RESUMES', '1.5', 20],
      ['RELAY_RESTART_RESUMES', '21', 20],
    ] as const) {
      const { config, problems } = readConfig({ [name]: value });
      expect(problems, `${name}=${value}`).toEqual([
        expect.stringMatching(new RegExp(`^${name}=${value.replace('.', '\\.')} is not a whole number from 0 to ${max}\\.$`)),
      ]);
      expect(limitsOf(config)).toEqual(DEFAULT_LIMITS);
    }
    expect(readEnvLimits({ RELAY_TURN_RETRIES: '0', RELAY_RESTART_RESUMES: '25' })).toEqual({ turnRetries: 0 });
  });

  it("reads an automation's event retries (0 off), their first wait in minutes and the reminder in hours (0 off)", () => {
    const set = readConfig({
      RELAY_EVENT_RETRIES: '0',
      RELAY_EVENT_RETRY_MIN: '30',
      RELAY_PAUSE_REMINDER_HOURS: '0',
      RELAY_AUTONOMOUS_BUDGET_USD: '50',
      RELAY_AUTONOMOUS_BUDGET_TOKENS: '50000000',
    });
    expect(set.problems).toEqual([]);
    expect(limitsOf(set.config)).toEqual({
      ...DEFAULT_LIMITS,
      eventRetries: 0,
      eventRetryMinutes: 30,
      pauseReminderHours: 0,
      autonomousBudgetUsd: 50,
      autonomousBudgetTokens: 50_000_000,
    });
    for (const [name, value, range] of [
      ['RELAY_EVENT_RETRIES', '6', '0 to 5'],
      ['RELAY_EVENT_RETRY_MIN', '0', '1 to 1440'],
      ['RELAY_EVENT_RETRY_MIN', '1441', '1 to 1440'],
      ['RELAY_PAUSE_REMINDER_HOURS', '169', '0 to 168'],
      ['RELAY_AUTONOMOUS_BUDGET_USD', '0', '1 to 100000'],
      ['RELAY_AUTONOMOUS_BUDGET_USD', '100001', '1 to 100000'],
      ['RELAY_AUTONOMOUS_BUDGET_TOKENS', '0', '1000 to 10000000000'],
      ['RELAY_AUTONOMOUS_BUDGET_TOKENS', '999', '1000 to 10000000000'],
    ] as const) {
      const { config, problems } = readConfig({ [name]: value });
      expect(problems, `${name}=${value}`).toEqual([
        expect.stringMatching(new RegExp(`^${name}=${value} is not a whole number from ${range}\\.$`)),
      ]);
      expect(limitsOf(config)).toEqual(DEFAULT_LIMITS);
    }
  });

  it('reports a value that is not valid, and keeps the default for it', () => {
    for (const [name, value] of [
      ['RELAY_MAX_ACCOUNTS', '0'],
      ['RELAY_MAX_ACCOUNTS', '101'],
      ['RELAY_MAX_TEAM_AGENTS', 'twelve'],
      ['RELAY_MAX_TEAM_AGENTS', '33'],
      ['RELAY_MAX_TEAM_AGENTS', '-1'],
      ['RELAY_MAX_AUTO_TEAM_AGENTS', '0'],
      ['RELAY_MAX_AUTO_TEAM_AGENTS', '33'],
      ['RELAY_TURN_TIMEOUT_MIN', '1.5'],
      ['RELAY_TURN_TIMEOUT_MIN', '10081'],
      ['RELAY_TURN_TIMEOUT_MIN', '1e3'],
      ['RELAY_CHECK_AUTO_FIXES', '0'],
      ['RELAY_CHECK_AUTO_FIXES', '21'],
      ['RELAY_JOBS_PER_CHAT', '0'],
      ['RELAY_JOBS_PER_CHAT', '17'],
      ['RELAY_JOBS_RUNNING', '65'],
      ['RELAY_JOBS_RUNNING', 'four'],
      ['RELAY_JOB_MAX_HOURS', '169'],
      ['RELAY_JOB_MAX_HOURS', '0.5'],
      ['RELAY_JOB_WAKES_IN_A_ROW', '0'],
      ['RELAY_JOB_WAKES_IN_A_ROW', '101'],
    ] as const) {
      const { config, problems } = readConfig({ [name]: value });
      expect(problems, `${name}=${value}`).toEqual([
        expect.stringMatching(new RegExp(`^${name}=${value.replace('.', '\\.')} is not a whole number from 1 to \\d+\\.$`)),
      ]);
      expect(limitsOf(config)).toEqual(DEFAULT_LIMITS);
    }
    // Each one is reported.
    expect(readConfig({ RELAY_MAX_ACCOUNTS: 'x', RELAY_TURN_TIMEOUT_MIN: '0' }).problems).toHaveLength(2);
  });

  it('takes http and https folders to download voice input from, without a trailing slash', () => {
    const { config, problems } = readConfig({
      RELAY_VOICE_MODEL_BASE_URL: 'https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main/',
      RELAY_VOICE_ENGINE_BASE_URL: ' http://files.lan:8080/whisper ',
    });
    expect(problems).toEqual([]);
    expect(config.voiceModelBaseUrl).toBe('https://hf-mirror.com/ggerganov/whisper.cpp/resolve/main');
    expect(config.voiceEngineBaseUrl).toBe('http://files.lan:8080/whisper');
  });

  it('refuses an address that is not an http(s) folder, or that holds a password', () => {
    for (const [value, why] of [
      ['not a url', /is not a URL/],
      ['file:///srv/whisper', /http or https URL, not file:/],
      ['ftp://files.lan/whisper', /http or https URL, not ftp:/],
      ['https://me:secret@files.lan/whisper', /user name or password/],
      ['https://files.lan/whisper?token=1', /without \? or #/],
      ['https://files.lan/whisper#models', /without \? or #/],
      ['https://me:secret@files lan/', /is not a URL/],
    ] as const) {
      const { config, problems } = readConfig({ RELAY_VOICE_MODEL_BASE_URL: value, RELAY_VOICE_ENGINE_BASE_URL: value });
      expect(problems, value).toHaveLength(2);
      for (const p of problems) expect(p).toMatch(why);
      expect(problems[0]).toMatch(/^RELAY_VOICE_MODEL_BASE_URL/);
      expect(problems[1]).toMatch(/^RELAY_VOICE_ENGINE_BASE_URL/);
      // A password is never repeated back.
      for (const p of problems) expect(p).not.toContain('secret');
      expect(config.voiceModelBaseUrl).toBeUndefined();
      expect(config.voiceEngineBaseUrl).toBeUndefined();
    }
  });

  it("takes voice input's folder as an absolute path, or one from the home folder", () => {
    expect(readConfig({ RELAY_VOICE_DIR: '/srv/relay-voice/' })).toMatchObject({
      config: { voiceDir: resolve('/srv/relay-voice') },
      problems: [],
    });
    expect(readConfig({ RELAY_VOICE_DIR: '~/models/voice' }).config.voiceDir).toBe(join(homedir(), 'models/voice'));
    // The browser the browser tools start, the same way.
    expect(readConfig({ RELAY_BROWSER: '/opt/chromium/chrome' })).toMatchObject({
      config: { browser: resolve('/opt/chromium/chrome') },
      problems: [],
    });
    expect(readConfig({}).config.browser).toBeUndefined();
    expect(readConfig({ RELAY_BROWSER: 'chrome' }).problems).toEqual([
      'RELAY_BROWSER=chrome is not an absolute path (or one starting with ~/).',
    ]);
    expect(readConfig({ RELAY_VOICE_DIR: '~' }).config.voiceDir).toBe(homedir());
    // A relative one would depend on the folder the server starts in (the desktop app's own).
    const relative = readConfig({ RELAY_VOICE_DIR: 'voice-models' });
    expect(relative.config.voiceDir).toBeUndefined();
    expect(relative.problems).toEqual(['RELAY_VOICE_DIR=voice-models is not an absolute path (or one starting with ~/).']);
    expect(readConfig({ RELAY_VOICE_DIR: '~someone/voice' }).problems).toHaveLength(1);
  });

  it('takes the computer beside Harness Relay with the file its token is in, both or neither', () => {
    expect(readConfig({}).config.computer).toBeUndefined();
    expect(
      readConfig({ RELAY_COMPUTER: ' direct:Computer:3211 ', RELAY_COMPUTER_TOKEN_FILE: '/run/secrets/relay_computer_token' }),
    ).toMatchObject({
      config: { computer: { host: 'computer', port: 3211, tokenFile: resolve('/run/secrets/relay_computer_token') } },
      problems: [],
    });
    expect(readConfig({ RELAY_COMPUTER: ' ', RELAY_COMPUTER_TOKEN_FILE: ' ' })).toMatchObject({ problems: [] });
    expect(readConfig({ RELAY_COMPUTER_TOKEN_FILE: '/run/secrets/t' }).problems).toEqual([
      'RELAY_COMPUTER_TOKEN_FILE is set without RELAY_COMPUTER.',
    ]);
    const tokenless = readConfig({ RELAY_COMPUTER: 'direct:computer:3211' });
    expect(tokenless.config.computer).toBeUndefined();
    expect(tokenless.problems).toEqual([
      'RELAY_COMPUTER needs RELAY_COMPUTER_TOKEN_FILE: the file that holds the token its cua-spacesd takes.',
    ]);
    for (const bad of [
      'computer:3211',
      'local:computer',
      'direct:computer',
      'direct:computer:0',
      'direct:computer:70000',
      'direct:-x:3211',
      'direct:a b:3211',
      'direct:[::1]:3211',
    ]) {
      const r = readConfig({ RELAY_COMPUTER: bad, RELAY_COMPUTER_TOKEN_FILE: '/run/secrets/t' });
      expect(r.config.computer).toBeUndefined();
      expect(r.problems).toEqual([
        `RELAY_COMPUTER=${bad} must be direct:<host>:<port>, such as direct:computer:3211 (a Cua desktop's cua-spacesd).`,
      ]);
    }
    // A token file that is not an absolute path is refused, and no computer taken.
    const relative = readConfig({ RELAY_COMPUTER: 'direct:computer:3211', RELAY_COMPUTER_TOKEN_FILE: 'token' });
    expect(relative.config.computer).toBeUndefined();
    expect(relative.problems).toHaveLength(1);
  });

  it("takes voice input's files as provided with the installation only with RELAY_VOICE_DIR, and refuses a value that is neither on nor off", () => {
    expect(readConfig({}).config.voiceProvided).toBe(false);
    expect(readConfig({ RELAY_VOICE_DIR: '/opt/voice', RELAY_VOICE_PROVIDED: 'off' })).toMatchObject({
      config: { voiceProvided: false },
      problems: [],
    });
    expect(readConfig({ RELAY_VOICE_DIR: '/opt/voice', RELAY_VOICE_PROVIDED: 'on' })).toMatchObject({
      config: { voiceDir: resolve('/opt/voice'), voiceProvided: true },
      problems: [],
    });
    // Without its folder it would mean the data folder's, where Harness Relay installs: refused.
    for (const dir of [undefined, ' ']) {
      const lone = readConfig({ RELAY_VOICE_PROVIDED: 'on', ...(dir === undefined ? {} : { RELAY_VOICE_DIR: dir }) });
      expect(lone.config.voiceProvided).toBe(false);
      expect(lone.problems).toEqual(['RELAY_VOICE_PROVIDED=on needs RELAY_VOICE_DIR: the folder that holds the voice engine and models.']);
    }
    // A folder that is not valid is reported, and nothing is taken as provided.
    const relative = readConfig({ RELAY_VOICE_DIR: 'voice', RELAY_VOICE_PROVIDED: 'on' });
    expect(relative.config.voiceProvided).toBe(false);
    expect(relative.problems).toHaveLength(1);
    const wrong = readConfig({ RELAY_VOICE_DIR: '/opt/voice', RELAY_VOICE_PROVIDED: 'yes' });
    expect(wrong.config.voiceProvided).toBe(false);
    expect(wrong.problems).toHaveLength(1);
    expect(wrong.problems[0]).toContain('RELAY_VOICE_PROVIDED');
  });

  it("reads this server's environment once, which the tests leave unset", () => {
    expect(CONFIG_PROBLEMS).toEqual([]);
    expect(limitsOf(CONFIG)).toEqual(DEFAULT_LIMITS);
    expect(ENV_LIMITS).toEqual({});
    expect(CONFIG.runCode).toBe(false);
    expect(CONFIG.rlmModel).toBeUndefined();
    expect(CONFIG.workspaceIndex).toBe(false);
    expect(CONFIG.workspaceIndexMinFiles).toBe(10);
    expect(CONFIG.workspaceIndexMaxFileKb).toBe(2048);
    expect(CONFIG.workspaceIndexMaxFiles).toBe(10_000);
    expect(CONFIG.workspaceIndexMaxRows).toBe(100);
    expect(CONFIG.workspaceIndexMaxChars).toBe(16_000);
    expect(CONFIG.costProxy).toBe('off');
    expect(CONFIG.costProxyMaxBodyMb).toBe(32);
  });

  it('parses RELAY_WORKSPACE_INDEX_* and RELAY_COST_PROXY_* env vars', () => {
    const off = readConfig({
      RELAY_WORKSPACE_INDEX: 'off',
      RELAY_WORKSPACE_INDEX_MIN_FILES: '250',
      RELAY_WORKSPACE_INDEX_MAX_FILE_KB: '4096',
      RELAY_WORKSPACE_INDEX_MAX_FILES: '25000',
      RELAY_WORKSPACE_INDEX_MAX_ROWS: '200',
      RELAY_WORKSPACE_INDEX_MAX_CHARS: '32000',
      RELAY_COST_PROXY: 'off',
      RELAY_COST_PROXY_MAX_BODY_MB: '64',
    });
    expect(off.problems).toEqual([]);
    expect(off.config.workspaceIndex).toBe(false);
    expect(off.config.workspaceIndexMinFiles).toBe(250);
    expect(off.config.workspaceIndexMaxFileKb).toBe(4096);
    expect(off.config.workspaceIndexMaxFiles).toBe(25_000);
    expect(off.config.workspaceIndexMaxRows).toBe(200);
    expect(off.config.workspaceIndexMaxChars).toBe(32_000);
    expect(off.config.costProxy).toBe('off');
    expect(off.config.costProxyMaxBodyMb).toBe(64);

    const heavy = readConfig({ RELAY_COST_PROXY: 'heavy', RELAY_WORKSPACE_INDEX_MIN_FILES: '0' });
    expect(heavy.problems).toEqual([]);
    expect(heavy.config.costProxy).toBe('heavy');
    expect(heavy.config.workspaceIndexMinFiles).toBe(0);

    const bad = readConfig({
      RELAY_COST_PROXY: 'turbo',
      RELAY_WORKSPACE_INDEX: 'maybe',
      RELAY_WORKSPACE_INDEX_MIN_FILES: '-5',
      RELAY_WORKSPACE_INDEX_MAX_FILE_KB: '10',
      RELAY_WORKSPACE_INDEX_MAX_FILES: '5',
      RELAY_WORKSPACE_INDEX_MAX_ROWS: '1000',
      RELAY_WORKSPACE_INDEX_MAX_CHARS: '50',
      RELAY_COST_PROXY_MAX_BODY_MB: '0',
    });
    expect(bad.problems).toHaveLength(8);
    expect(bad.config.costProxy).toBe('medium');
    expect(bad.config.workspaceIndex).toBe(false);
    expect(bad.config.workspaceIndexMinFiles).toBe(10);
    expect(bad.config.workspaceIndexMaxFileKb).toBe(2048);
    expect(bad.config.workspaceIndexMaxFiles).toBe(10_000);
    expect(bad.config.workspaceIndexMaxRows).toBe(100);
    expect(bad.config.workspaceIndexMaxChars).toBe(16_000);
    expect(bad.config.costProxyMaxBodyMb).toBe(32);
  });
});

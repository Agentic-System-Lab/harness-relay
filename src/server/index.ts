import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AppPreviews, isPreviewHost } from './appPreviews';
import { previewObserveTool } from './previewObserve';
import { startContainerPreview } from './previewContainer';
import { cleanupPreviewRuntimes, startPreviewRuntime } from './previewRuntime';
import { serve } from '@hono/node-server';
import { AgentsViewSync } from './agentsview';
import { AlertWatcher, authAccountDisplay } from './alerts';
import { briefHeldPushValid, suggestedAdjustments } from '../shared/notify';
import { Inbox } from './inbox';
import { createApp } from './app';
import { getCookie, setCookie } from 'hono/cookie';
import { AUTH_KEY_HEADER, SIGNED_OUT, browserLabel } from '../shared/auth';
import { AuthStore, CODE_TTL_MS, SESSION_COOKIE, SESSION_MAX_AGE_S } from './auth';
import { signInLink } from './signin';
import { exitAfterRunDatabaseReads, exitOnUncaughtException, lockDataDir, openDatabase, runDatabaseReadsLeft } from './db';
import { Hub } from './hub';
import { Orchestrator } from './orchestrator';
import { findTailscale, Tailscale } from './tailscale';
import { desktopParent } from './parent';
import { parentFolderPicker } from './folderPicker';
import { Updates } from './updates';
import { relayVersion } from './about';
import { apiPort, DEFAULT_HOST, devWebPort, isDevRun } from './ports';
import { killAll, runProcess } from './process';
import { defaultInteractiveDeps } from './interactive';
import { ProviderService } from './providers';
import { PushService } from './push';
import { Scheduler } from './scheduler';
import { checkTrigger } from './watch';
import { IdleWatcher } from './idle';
import { GatewaySocketPathError, ToolGateway, guideTool, outboxTool } from './gateway';
import { jobTools } from './jobs';
import { findBrowser } from './browser/find';
import { BrowserService } from './browser/session';
import { browserTools } from './browser/tools';
import { handoverWindowAt, macGuiSession } from './browser/handover';
import { messagingTools } from './connectors/messaging';
import { TeamsGraph } from './connectors/teams';
import { appTools, githubStatus } from './connectors/apps';
import { connectorTools } from './connectors/tools';
import { Outbox } from './outbox';
import { clearShareTmp } from './share';
import { AppPublisher } from './publish';
import { clearPublishTmp } from './publish/git';
import { openSecretStore, openSystemKeyring, type SecretStore } from './secrets';
import { DATA_DIR, DB_FILE, SettingsStore } from './settings';
import {
  agentFolderOptions,
  agentProtectedReads,
  clearRunTmp,
  cuaHomeDir,
  agentHomeWarnings,
  dataDirInTemp,
  makeCodespaceGhDir,
  protectSignInFolders,
  protectedReads,
  setPrivatePlaces,
  relayTmpDir,
  voiceDirProblem,
} from './protect';
import { prepareProjectInputs } from './projectInputs';
import { CONFIG, CONFIG_PROBLEMS } from './config';
import { OPEN_PROVIDERS, type Lang } from '../shared/types';
import { runners, sessionLog } from './agents/index';
import { RUN_TMP_DIR, clearOpenRunLeftovers, privateRoots } from './agents/open';
import { keepMuseGrantsIn } from './agents/muse';
import { runCodeTool, sandboxedRunner } from './runCode';
import { BILLED_BY_USE_ENV, movableAccounts } from './turnRecovery';
import { BILLED_KEY_ENV } from './usage';
import { llmComplete, llmTarget } from './llmQuery';
import { subModelAsker } from './cliSubModel';
import { endpointModelLimits } from './contextWindow';
import { clearCheckTrees } from './checkCommands';
import {
  clearRelaySandboxLeftovers,
  gatewayNode,
  sandboxAvailable,
  localAddresses,
  noteListeningPort,
  noteSealedPort,
  servingPort,
  relayPorts,
  relaySandboxHostRoot,
  relaySandboxRoot,
} from './relaySandbox';
import { Store } from './store';
import { MeetingService, meetingTranscriptTool } from './meetings';
import { VoiceService } from './voice';
import { DecisionModelManager } from './decisionSetup';
import { OllamaManager } from './ollama';
import { CliInstaller } from './cliInstall';
import { SandboxSetup } from './sandboxSetup';
import { DesktopWsl } from './desktopWsl';
import { commonAppDependencies } from './appDependencies';
import { linuxRuntime, removeCuaRuntime } from './computer/cua';
import { cuaProcesses } from './computer/launch';
import { cuaAvailable, findCua, previousCua, rollbackCua, uninstallCua, usableCua } from './computer/install';
import { ComputerService } from './computer/session';
import { computerTools } from './computer/tools';
import { GitInstall } from './gitInstall';
import { serveWebApp, webAppDir } from './web';
import { NativeSetupService } from './native';
import { plannerContext } from './planner';
import { OfflineEntitlementService, type OfflineEntitlementOptions } from './extensions/contracts';
import { registerCommercialModules } from './extensions/server';
import { ensureSealedDir, validateDomainSeparation } from './privacy/domains';
import { bootstrapPrivacyRuntime } from './privacy/runtime';
import { createSealedApp } from './privacy/sealedApp';
import { privateWorkspaceAllowed } from './privacy/capabilities';

// A failure in a background task (a run winding down, a stream write) must not take the server — and
// every other conversation — down with it.
process.on('unhandledRejection', (reason) => console.error('[server] unhandled rejection:', reason));
// An uncaught exception ends the process, as Node's own handling does, but without waiting for a
// database read that may never end.
process.on('uncaughtException', (err) => exitOnUncaughtException(err));

// A value of the environment that is not valid (a limit, a timeout, an address): refuse to start rather
// than run with another one than the user meant.
const configProblems = [...CONFIG_PROBLEMS, voiceDirProblem()].filter((p): p is string => Boolean(p));
if (configProblems.length) {
  for (const p of configProblems) console.error(`[server] ${p}`);
  process.exit(1);
}

// One server per data folder: before the database is opened, since opening it already marks
// replies left streaming aborted (the Store), and the start sweeps below kill what runs left.
if (!lockDataDir(DATA_DIR)) {
  console.error(
    `[server] Another Harness Relay server is using the data folder ${DATA_DIR}. Stop it first, or give this one a folder of its own with RELAY_DATA_DIR.`,
  );
  process.exit(1);
}

prepareProjectInputs();
const db = openDatabase(DB_FILE);
const auth = new AuthStore(db);
// The OS credential store, else the database encrypted with the key file: refuse to start without
// that key rather than keep secrets that could not be read back.
let secrets: SecretStore;
try {
  secrets = openSecretStore(db, openSystemKeyring(), { dataDir: DATA_DIR });
} catch (err) {
  console.error(`[server] ${(err as Error).message}`);
  process.exit(1);
}
const settings = new SettingsStore(db, secrets);
// Every account folder kept from agents but from its own account's runs, made before any run.
protectSignInFolders(settings);
const store = new Store(db);
// What each Muse Code session was made with, in the database: a session resumes after a restart under the same.
keepMuseGrantsIn(store.sessionGrants('muse'));
const hub = new Hub();
const providers = new ProviderService(settings);
// What each CLI loads by itself: Settings shows it, and the lead agent reads it when it designs a team.
const native = new NativeSetupService(settings);
const voice = new VoiceService(settings);
const decisionManager = new DecisionModelManager(DATA_DIR);
const ollama = new OllamaManager(DATA_DIR);
const meetings = new MeetingService(db, voice, hub);
// Sends each conversation to AgentsView, when its address is set.
const agentsView = new AgentsViewSync(() => settings.agentsViewUrl);
const teams = new TeamsGraph();
const orchestrator = new Orchestrator(
  store,
  hub,
  settings,
  {
    // What the lead agent may choose from when it designs a team.
    context(cwd, addDirs, checkUsage, permission) {
      return plannerContext(
        {
          statuses: () => providers.statusAll(),
          refusedBelowFullAccess: (statuses) => providers.refusedBelowFullAccess(statuses),
          catalog: () => providers.modelsAll(),
          ...(checkUsage
            ? {
                usage: (p, account) => providers.usage(p, account, true),
                backends: () => ({
                  configured: settings.backends.configured(),
                  deletedEndpoints: settings.backends.view().deletedEndpoints ?? [],
                }),
              }
            : {}),
          presets: () => store.listPresets(),
          library: () => settings.tools.view(),
          async recommendations() {
            const [gh, tm] = await Promise.all([
              githubStatus().catch(() => ({ status: 'missing' as const })),
              teams.status().catch(() => ({ status: 'signed-out' as const })),
            ]);
            // recommendationsForLead() omits kind === 'cli' items, so skip PATH probes for CLIs here.
            return settings.tools.recommendationsView(
              settings.relayConnectionReady({
                github: gh.status === 'connected',
                ...(tm.status === 'connected' ? { teams: true } : {}),
              }),
              undefined,
              () => ({ installed: false, managed: false, canInstall: false }),
            );
          },
          native: (p, dir, account, dirs) => native.recent(p, dir, account || undefined, dirs),
          limits: () => settings.limits(),
        },
        cwd,
        undefined,
        addDirs,
        permission,
      );
    },
    // What an open agent with no model of its own runs on: what its model picker shows as the default.
    async defaultModel(p) {
      return (await providers.models(p)).defaultModel;
    },
    // What a CLI loads by itself, for the message box's `/` menu and the doctor's report: the last answer,
    // never asked again in the background (`known()`).
    native: (p, dir, account, dirs) => native.known(p, dir, account || undefined, dirs),
    // Where a member's turn may move when its model keeps failing: an account's models, and the accounts it may move
    // to: signed in (or it could not be told), never one on an API key its provider may bill by use.
    models: (p, account) => providers.models(p, false, account),
    async accounts(p) {
      const status = await providers.status(p);
      const keys = [...(BILLED_KEY_ENV[p] ?? []), ...(BILLED_BY_USE_ENV[p] ?? [])];
      return movableAccounts(status.accounts ?? [], (id) => keys.some((k) => settings.env(p, id)[k]?.trim()));
    },
    // When a plan's usage limit a turn ran out on resets, as the account's usage says: once every window used up has
    // reset (the latest of them); none when no window says it is used up, as which one ran out is not known then.
    async usageResetAt(p, account) {
      const usage = await providers.usage(p, account || undefined, true);
      const now = Date.now();
      const resets = (usage.limits ?? []).flatMap((l) =>
        l.usedPercent >= 100 && typeof l.resetsAt === 'number' && l.resetsAt > now ? [l.resetsAt] : [],
      );
      return resets.length ? Math.max(...resets) : undefined;
    },
  },
  agentsView,
);
// Private projects' folders and chats' worktrees, kept from every other run below full access from the first one.
setPrivatePlaces(() => orchestrator.privacy.places(join(DATA_DIR, 'worktrees')));

// Harness Relay's own tools (browser, mail, calendar), which agents reach through one MCP server of
// Harness Relay's (the gateway), and the outbox of what they asked to send.
const outbox = new Outbox(db);
const gateway = new ToolGateway(DATA_DIR, relayTmpDir(), () => gatewayNode());
const browser = new BrowserService({
  dataDir: DATA_DIR,
  // The browser set in Settings, else RELAY_BROWSER's, else one found on this computer.
  executable: () => findBrowser({ configured: settings.tools.browserPath() ?? CONFIG.browser }),
  // Harness Relay's own ports, and the gateway's HTTP endpoint: never opened by its browser.
  relayPorts: () => [...relayPorts(), ...(gateway.httpPort() ? [gateway.httpPort()!] : [])],
  own: () => localAddresses(),
  // Where a hand-over's window opens (`browser_hand_over`): beside the desktop app, or on this computer when
  // it can show one (anywhere, headless, for the end-to-end tests).
  windowAt: () =>
    CONFIG.headlessWindows
      ? 'server'
      : handoverWindowAt({ desktop: Boolean(parent), platform: process.platform, env: process.env, macGui: macGuiSession }),
  windowHeadless: CONFIG.headlessWindows,
  turnTimeoutMs: () => settings.limits().turnTimeoutMinutes * 60_000,
});
// The chat's computer: a Cua desktop the agents and the user share (`computer/`), through `cua mcp`. Beside
// Harness Relay (RELAY_COMPUTER), every chat's, with its token in each `cua` process's environment alone.
const computer = new ComputerService({
  ...cuaProcesses({ bin: () => usableCua()?.bin, ...(CONFIG.computer ? { direct: CONFIG.computer } : {}), tmp: () => relayTmpDir() }),
  available: cuaAvailable,
  found: () => findCua(),
  runtime: () => linuxRuntime(process.env, process.platform),
  dataDir: DATA_DIR,
  handovers: browser.handovers,
  // One computer per working directory: the chats there share it (but beside Harness Relay, where one is every chat's).
  folderOf: (id) => store.cwdOf(id),
  // Remove Cua's last step: Harness Relay's own copy of cua, and the one kept to roll back to (the user's own stays).
  uninstall: () => uninstallCua(),
  // Settings' Roll back: the copy its last update replaced, back in place.
  previous: () => previousCua(),
  rollback: (job) => rollbackCua(job),
  // Then Cua's own Linux VM (macOS), once no sandbox is left in Cua's home.
  removeRuntime: () => removeCuaRuntime(),
  // What a copy to or from a computer never touches: the folders kept from agents, Cua's home too.
  protectedPaths: () => [...agentProtectedReads(), cuaHomeDir()],
});
orchestrator.useMeetings(meetings);
gateway.register([
  outboxTool((id) => outbox.list(id)),
  guideTool(),
  meetingTranscriptTool(meetings),
  // Background jobs (Settings → Tools → Tool library): granted only to turns of chats that may edit files while they are on.
  ...jobTools(() => settings.limits().jobMaxHours),
  ...browserTools(browser),
  ...computerTools(computer, () => relayTmpDir()),
  ...messagingTools(settings.slackPosting, teams),
  ...connectorTools(settings.connectors, settings.oauth),
  ...appTools(
    settings.oauth,
    () => settings.tools.obsidianVaults(),
    () => agentFolderOptions(settings),
    undefined,
    teams,
  ),
]);
// Settings → Advanced → Labs: code that calls the tools above, in Harness Relay's own sandbox (`runCode.ts`), offered
// only while one of its modes is on (off unless chosen there, or RELAY_RUN_CODE / RELAY_RLM until then).
// Not on native Windows, where that sandbox does not exist.
if (process.platform !== 'win32') {
  gateway.register([
    runCodeTool({
      platform: process.platform,
      node: () => gatewayNode(),
      sandbox: sandboxedRunner(() => ({
        protectedPaths: protectedReads(),
        privateRoots: privateRoots(settings.openAgentHome('opencode'), undefined, settings.openAgentRoots()),
      })),
      runProcess,
      env: process.env,
      mode: () => settings.labs(),
      // RLM mode's sub-model, on a model connection of Settings or through one of the CLIs' accounts
      // (`cliSubModel.ts`), looked up at each question.
      // egress: RLM mode's sub-model. run_code and llm_query() are refused in a private project's chat (runCode.ts), so none of its words reach it.
      ask: subModelAsker({ settings, runners }, (model, req, signal) =>
        llmComplete(llmTarget(settings.backends.forRun(), model), req, signal),
      ),
      // Its context window and output limit, when it is a model of the user's own endpoints that has them.
      limits: (model) => endpointModelLimits(settings.backends.forRun(), model),
      isPrivate: (convId) => Boolean(orchestrator.privacy.of(convId)),
      available: () => sandboxAvailable(),
    }),
  ]);
}
// A chat's computer stays: the other chats in its folder share it (the user deletes it in Settings).
orchestrator.onDelete = (id) => void browser.close(id, true);
orchestrator.gateway = gateway;
// The password helper of the commands the user runs from their cards (sudo -A, ssh, git) asks over the gateway's socket.
orchestrator.interactiveDeps = {
  ...defaultInteractiveDeps,
  askpass: (ask) => gateway.askpassGrant(ask) ?? (gateway.unavailable() === 'no-node' ? 'no-node' : 'off'),
};
orchestrator.outbox = outbox;
orchestrator.reconcileOutbox();
settings.tools.browserStatus = () => {
  const using = findBrowser({ configured: settings.tools.browserPath() ?? CONFIG.browser });
  return { ...(CONFIG.browser ? { env: CONFIG.browser } : {}), ...(using ? { using } : {}) };
};
// Available while it listens (over HTTP no Node.js is needed); without a Node.js, the CLIs that start its
// program (Claude Code; Cline, OpenHands and Pi in full access) get none, which the reason says.
settings.tools.gatewayStatus = () => {
  if (!gateway.listening()) return { available: false, reason: 'not-started' };
  const why = gateway.unavailable();
  return { available: true, ...(why && why !== 'not-started' ? { reason: why } : {}) };
};

// Sends each conversation's scheduled message when it comes due.
const scheduler = new Scheduler(store, orchestrator, Date.now, checkTrigger(settings.connectors, settings.oauth));
// IMAP IDLE for the automations that wait for new mail: their mail servers say at once when mail arrives,
// and only the trigger on that folder is checked then.
const idle = new IdleWatcher({
  connectors: settings.connectors,
  oauth: settings.oauth,
  watching: () => store.mailWatches(),
  check: (id, key) => scheduler.mailArrived(id, key),
});
settings.oauth.onClientAvailabilityChange = () => idle.sync();
scheduler.listening = (id, trigger) => idle.live(id, trigger);

// Push notifications to the browsers that turned them on (a phone, say), when agents finish or need the user.
const push = new PushService(db);
const alerts = new AlertWatcher({
  list: () =>
    store.list(
      (id) => orchestrator.isRunning(id),
      (id) => orchestrator.isWaiting(id),
      (id) => orchestrator.isSorting(id),
    ),
  get: (id) => store.get(id),
  push,
  busy: () => orchestrator.busy() > 0,
  isPrivate: (id) => Boolean(orchestrator.privacy.of(id)),
  turnTimeoutMs: () => settings.limits().turnTimeoutMinutes * 60_000,
  hasAdjustments: (groupId, version) => {
    const plan = store.adjustmentPlan(groupId);
    return plan?.version === version && suggestedAdjustments(plan).length > 0;
  },
  hasBriefSynthesis: (convId, version, kind) => briefHeldPushValid(store.briefSynthesis(convId), version, kind),
  isAuthExpired: (provider, account) => Boolean(providers.runtimeExpiredInfo(provider, account)),
});
// The notification inbox (the sidebar's bell): every alert the team gives, kept whether or not a browser is open.
const inbox = new Inbox({
  list: () =>
    store.list(
      (id) => orchestrator.isRunning(id),
      (id) => orchestrator.isWaiting(id),
      (id) => orchestrator.isSorting(id),
    ),
  get: (id) => store.get(id),
  store,
  busy: () => orchestrator.busy() > 0,
});
// Every session a CLI reports for a run of Harness Relay's, so that reading the user's own leaves them out;
// a year on, no pass reads them any more.
sessionLog.record = (provider, sessionId) => store.recordCliSession(provider, sessionId);
store.pruneCliSessions(Date.now() - 365 * 86_400_000);
// New suggestions to explore are pushed like the team's alerts; the lead agent looks for them now and then.
orchestrator.onSuggestions = (made) => void alerts.announce(made).catch((err) => console.warn('[alerts] could not push suggestions:', err));
orchestrator.onProjectAdjustments = (proposed) =>
  void alerts.announceProjectAdjustments(proposed).catch((err) => console.warn('[alerts] could not push project adjustments:', err));
orchestrator.onProjectBrief = (ev) =>
  void alerts.announceProjectBrief(ev).catch((err) => console.warn('[alerts] could not push project brief synthesis:', err));
// An automation that still waits for the user's answer a while after it asked: reminded as its question was.
orchestrator.onReminder = (convId) => {
  try {
    inbox.remind(convId);
  } catch (err) {
    console.warn('[inbox] could not keep a reminder:', err);
  }
  void alerts.remind(convId).catch((err) => console.warn('[alerts] could not push a reminder:', err));
};
// Proactive auth / sign-in expiry alerts (deduplicated per provider+account in Orchestrator.authAlerts).
orchestrator.onAuthExpired = (ev) => {
  providers.markAuthExpired(ev.provider, ev.account, ev.detail);
  try {
    inbox.recordAuthExpired(ev.convId, authAccountDisplay(ev.provider, ev.accountLabel), ev.detail);
  } catch (err) {
    console.warn('[inbox] could not record auth expiry:', err);
  }
  void alerts.announceAuthExpired(ev).catch((err) => console.warn('[alerts] could not push auth expiry:', err));
};
orchestrator.onAuthRecovered = ({ provider, account }) => providers.clearAuthExpired(provider, account);
orchestrator.onCommandOnly = (ev) => {
  try {
    inbox.recordCommandOnly(ev);
  } catch (err) {
    console.warn('[inbox] could not record command-only schedule alert:', err);
  }
  void alerts.announceCommandOnly(ev).catch((err) => console.warn('[alerts] could not push command-only alert:', err));
};
providers.onAuthCleared = (provider, account) => orchestrator.clearAuthExpired(provider, account, 'signed_in');
orchestrator.suggestions.start();
// A conversation's event (a run starting or ending, a message): the watcher and the inbox read the states again.
hub.subscribeAll(() => {
  alerts.touch();
  inbox.touch();
});

// The desktop app, when it started this server (desktop/); undefined for `npm start` and `npm run dev`.
const parent = desktopParent();
// Read once: the agents' CLIs, which take this environment, must not take their stdin for the app's.
delete process.env.RELAY_PARENT;
const extraHosts = (process.env.RELAY_ALLOWED_HOSTS ?? '')
  .split(',')
  .map((h) => h.trim())
  .filter(Boolean);
// What the desktop app says of its updates, for the chat to show (only the version otherwise).
const updates = new Updates(parent, relayVersion);
const desktopWsl = new DesktopWsl(parent);
const clis = new CliInstaller(settings, { changed: (p) => providers.invalidate(p), busy: () => orchestrator.anyRunning() });
// On Windows: the user's PATH put back, as it was before an install this server's last run did not see end.
void clis.recover();
const sandboxSetup = new SandboxSetup({ changed: () => providers.invalidate() });
const gitInstall = new GitInstall(sandboxSetup.linux, {}, clis);
const appDependencies = commonAppDependencies(sandboxSetup.linux, () => Boolean(settings.tools.browserStatus().using), clis);
// The language the chat in the desktop app's window shows: the app's menus follow it.
const desktopLang = parent ? (lang: Lang) => parent.send({ type: 'lang', lang }) : undefined;
// An installation that only previews static sites never needs to contact Docker. The marker
// survives a crash. Serialize its first sweep with new starts so it only removes older containers.
const previewOwner = createHash('sha256').update(realpathSync(DATA_DIR)).digest('hex');
const previewMarker = join(DATA_DIR, 'preview-runtime-used');
let previewRecovered = !existsSync(previewMarker);
let recoveringPreviews: Promise<void> | undefined;
function recoverPreviews(): Promise<void> {
  if (previewRecovered) return Promise.resolve();
  return (recoveringPreviews ??= cleanupPreviewRuntimes(previewOwner)
    .then(() => {
      previewRecovered = true;
    })
    .finally(() => {
      recoveringPreviews = undefined;
    }));
}
if (!previewRecovered) void recoverPreviews().catch((err: unknown) => console.error('[preview] startup cleanup:', err));
const beforePreviewDocker = (signal: AbortSignal) => async () => {
  await recoverPreviews();
  signal.throwIfAborted();
  mkdirSync(previewMarker, { recursive: true, mode: 0o700 });
};
const previews = new AppPreviews(
  previewOwner,
  (options) => startPreviewRuntime({ ...options, beforeDocker: beforePreviewDocker(options.signal) }),
  Date.now,
  (options) => startContainerPreview({ ...options, beforeDocker: beforePreviewDocker(options.signal) }),
);
orchestrator.usePreviews(previews);
gateway.register([
  previewObserveTool({
    previews,
    getConversation: (id) => store.get(id),
    settings,
    secretValues: (conv) => orchestrator.secretValuesFor(conv),
  }),
]);
const publisher = new AppPublisher(settings.publish, { owner: previewOwner });
function assertNotSymlinkOrMissing(filePath: string): boolean {
  try {
    const st = lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Refusing non-regular or symlinked sealed file: ${filePath}`);
    }
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}

function writeSealedFileAtomic(filePath: string, content: string | Buffer): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const dirSt = lstatSync(dir);
  if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
    throw new Error(`Refusing symlinked sealed directory: ${dir}`);
  }
  assertNotSymlinkOrMissing(filePath);
  const tmp = `${filePath}.tmp.${process.pid}.${randomBytes(8).toString('hex')}`;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, filePath);
}

function resolveBuildDateMs(): number {
  const bundleDir = process.env.RELAY_PRO_BUNDLE_DIR?.trim();
  if (bundleDir) {
    try {
      const descPath = join(bundleDir, 'build-descriptor.json');
      if (assertNotSymlinkOrMissing(descPath)) {
        const parsed = JSON.parse(readFileSync(descPath, 'utf8')) as { base_date?: unknown };
        if (typeof parsed.base_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.base_date)) {
          const ms = Date.parse(`${parsed.base_date}T00:00:00.000Z`);
          if (Number.isFinite(ms)) return ms;
        }
      }
    } catch {
      /* fall back below */
    }
  }
  return Date.now();
}

// Bootstrap and freeze the commercial module registry & privacy runtime before the server listens (SPLIT §5.4, §6.2).
let sealedInstallKeyHash: string | null = null;
let sealedLicenseFile: string | undefined;
let sealedOfflineOpts: OfflineEntitlementOptions | undefined;
let sealedLedgerOpts: { filePath: string; hmacKey: Buffer } | undefined;
if (CONFIG.sealedDir) {
  let ensuredSealedRoot: string;
  try {
    validateDomainSeparation(DATA_DIR, CONFIG.sealedDir);
    ensuredSealedRoot = ensureSealedDir(CONFIG.sealedDir);
  } catch (err) {
    console.error(`[server] ${(err as Error).message}`);
    process.exit(1);
  }
  const licensingDir = join(ensuredSealedRoot, 'licensing');
  mkdirSync(licensingDir, { recursive: true, mode: 0o700 });
  const installKeyPath = join(licensingDir, 'install.key');
  let privPem: string;
  if (assertNotSymlinkOrMissing(installKeyPath)) {
    privPem = readFileSync(installKeyPath, 'utf8');
  } else {
    const pair = generateKeyPairSync('ed25519');
    privPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    writeSealedFileAtomic(installKeyPath, privPem);
  }
  const spkiDer = createPublicKey(createPrivateKey(privPem)).export({ type: 'spki', format: 'der' }) as Buffer;
  sealedInstallKeyHash = createHash('sha256').update(spkiDer).digest('hex');
  sealedLicenseFile = process.env.RELAY_PRO_LICENSE_FILE?.trim() || join(licensingDir, 'license.relay');
  if (!process.env.RELAY_PRO_INSTALL_HASH?.trim()) process.env.RELAY_PRO_INSTALL_HASH = sealedInstallKeyHash;
  if (!process.env.RELAY_PRO_LICENSE_FILE?.trim()) process.env.RELAY_PRO_LICENSE_FILE = sealedLicenseFile;

  // Persistent 0600 HMAC-keyed outbound ledger inside the sealed domain (never in main DB).
  const ledgerDir = join(ensuredSealedRoot, 'ledger');
  mkdirSync(ledgerDir, { recursive: true, mode: 0o700 });
  const hmacKeyPath = join(ledgerDir, 'hmac.key');
  let hmacKey: Buffer;
  if (assertNotSymlinkOrMissing(hmacKeyPath)) {
    hmacKey = readFileSync(hmacKeyPath);
    if (hmacKey.length < 32) hmacKey = createHash('sha256').update(hmacKey).digest();
  } else {
    hmacKey = randomBytes(32);
    writeSealedFileAtomic(hmacKeyPath, hmacKey);
  }
  sealedLedgerOpts = { filePath: join(ledgerDir, 'outbound.jsonl'), hmacKey };

  // Load pinned issuer public keys (JSON keyset file or single PEM + kid) for OfflineEntitlementService.
  let publicKeys: Record<string, string> | undefined;
  const keysetFile = process.env.RELAY_PRO_ISSUER_KEYSET_FILE?.trim();
  const singlePubFile = process.env.RELAY_PRO_ISSUER_PUBKEY_FILE?.trim();
  if (keysetFile && assertNotSymlinkOrMissing(keysetFile)) {
    try {
      const parsed = JSON.parse(readFileSync(keysetFile, 'utf8')) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const entries: [string, string][] = [];
        for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
          if (typeof v === 'string' && v.trim().length > 0) entries.push([k, v]);
        }
        publicKeys = Object.fromEntries(entries);
      }
    } catch {
      /* fail closed below */
    }
  } else if (singlePubFile && assertNotSymlinkOrMissing(singlePubFile)) {
    const kid = process.env.RELAY_PRO_ISSUER_KID?.trim() || 'k_pilot_1';
    publicKeys = { [kid]: readFileSync(singlePubFile, 'utf8') };
  }
  if (publicKeys && Object.keys(publicKeys).length > 0) {
    const readLicenseToken = (): string | null => {
      try {
        return sealedLicenseFile && assertNotSymlinkOrMissing(sealedLicenseFile)
          ? readFileSync(sealedLicenseFile, 'utf8').trim() || null
          : null;
      } catch {
        return null;
      }
    };
    sealedOfflineOpts = {
      publicKeys,
      readToken: readLicenseToken,
      installationKeyHash: sealedInstallKeyHash,
      expectedAudience: 'harness-relay',
      buildDateMs: resolveBuildDateMs(),
    };
  }
}

let privacyRuntime: ReturnType<typeof bootstrapPrivacyRuntime>;
try {
  privacyRuntime = bootstrapPrivacyRuntime({
    dataDir: DATA_DIR,
    ...(CONFIG.sealedDir ? { sealedDir: CONFIG.sealedDir } : {}),
    ...(sealedOfflineOpts ? { offlineEntitlement: sealedOfflineOpts } : {}),
    ...(sealedLedgerOpts ? { ledger: sealedLedgerOpts } : {}),
    register: registerCommercialModules,
  });
} catch (err) {
  console.error(`[server] ${(err as Error).message}`);
  process.exit(1);
}
let actualMainPort: number | undefined;
let actualSealedPort: number | undefined;

const app = createApp({
  previews,
  publisher,
  teams,
  auth,
  store,
  settings,
  hub,
  orchestrator,
  providers,
  voice,
  decisionManager,
  ollama,
  meetings,
  clis,
  sandboxSetup,
  gitInstall,
  appDependencies,
  agentsView,
  native,
  extraHosts,
  desktopApp: Boolean(parent),
  // In WSL, where the desktop app runs it on Windows by default, Windows' folder dialog through the app.
  ...(parent?.pickFolder ? { folderPicker: parentFolderPicker(parent.pickFolder) } : {}),
  phoneAddress: () => {
    if (!extraHosts.some((name) => name.toLowerCase().endsWith('.ts.net'))) return undefined;
    const bin = findTailscale(process.env);
    if (bin) return new Tailscale(bin, process.env).servedUrl(servingPort());
    return undefined;
  },
  updates,
  desktopWsl,
  desktopLang,
  push,
  alerts,
  scheduler,
  handovers: browser.handovers,
  computer,
  capabilities: privacyRuntime.capabilities,
  ...(CONFIG.sealedDir
    ? {
        sealedInfo: {
          sealedPort: () => actualSealedPort ?? null,
          installationKeyHash: sealedInstallKeyHash,
          licenseStatus: () => privacyRuntime.entitlements.grant('local-first', 'personal'),
          createSealedLink: (query?: string) => {
            if (!actualSealedPort) return null;
            const { code } = auth.createCode(60_000);
            const u = new URL(signInLink(code, { host: '127.0.0.1', port: actualSealedPort, dev: false }));
            if (query) u.search = query;
            return u.toString();
          },
        },
      }
    : {}),
});

// --- Static web app (production build) ------------------------------------------

const built = serveWebApp(app, webAppDir());
if (!built) {
  app.get('/', (c) => c.text(`Web UI is not built. Run \`npm run dev\` (http://localhost:${devWebPort()}) or \`npm run build\` first.`));
}

// --- Start -------------------------------------------------------------------------

// What shares left behind when the server stopped during them (none is being made yet).
await clearShareTmp().catch((err: unknown) => console.error('[server] could not clear the temporary share folders:', err));
await clearPublishTmp().catch((err: unknown) => console.error('[server] could not clear the temporary publish folders:', err));
// There before any agent runs, so that every sandbox is kept out of it from the first turn (protectedReads).
mkdirSync(relayTmpDir(), { recursive: true, mode: 0o700 });
// In a codespace, gh's sign-in folder: there before any turn, so that every sandbox keeps it out.
try {
  makeCodespaceGhDir();
} catch (err) {
  console.error("[server] could not make gh's folder:", err);
}
// What turns the server was stopped during left there (a Claude Code turn's settings may hold an
// endpoint's key); none is running yet.
try {
  clearRunTmp();
} catch (err) {
  console.error("[server] could not clear the turns' temporary folders:", err);
}
// The temporary folders of relay-sandbox runs the server was stopped during (none is running yet).
// Whether nothing of them still runs: only then may permissions be given back to remove what is locked.
let swept = false;
try {
  swept = clearRelaySandboxLeftovers();
} catch (err) {
  console.error('[server] could not clear the relay sandbox folders:', err);
}
// The check trees of a parallel result's checks a stopped server left (none is in use yet).
try {
  clearCheckTrees();
} catch (err) {
  console.error('[server] could not clear the team checks folders:', err);
}
// Where open agents' runs keep their temp folders: there before any run, so that every sandboxed run
// is kept from reading other runs' folders in them from the first turn (`privateRoots`).
// What open agents' runs a stopped server was running left: their temp folders, and the state folders of
// runs without a key.
clearOpenRunLeftovers(
  [
    ...OPEN_PROVIDERS.flatMap((p) => settings.openAgentHomes(p)),
    ...settings.customAcp.list().flatMap((h) => settings.openAgentHomes(h.provider)),
  ],
  undefined,
  { restore: swept },
);
for (const dir of [relaySandboxRoot(), relaySandboxHostRoot(), RUN_TMP_DIR]) mkdirSync(dir, { recursive: true, mode: 0o700 });
// The gateway's socket: agents get Harness Relay's own tools only once it listens.
await gateway
  .start()
  .catch((err: unknown) =>
    console.error(
      "[server] could not start the gateway for Harness Relay's own tools:",
      err instanceof GatewaySocketPathError ? `${err.message}.` : err,
    ),
  );

const port = apiPort();
const host = process.env.HOST ?? DEFAULT_HOST;
// Private projects (docs/architecture.md, "Private projects"): their turns run only while this server is reached from
// this computer alone, and their folders and chats' worktrees are kept from every other run below full access.
orchestrator.privacy.configure({
  host,
  allowedHosts: extraHosts,
  sealedDomain: !privacyRuntime.constraints.allowFullAccess,
  privateWorkspaceAllowed: async () => privateWorkspaceAllowed(await privacyRuntime.capabilities.state('local-first.private-workspace')),
  tailscale: async () => {
    const bin = findTailscale(process.env);
    return bin ? Boolean(await new Tailscale(bin, process.env).servedUrl(servingPort())) : false;
  },
});
const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
  actualMainPort = info.port;
  // Kept from the open agents' sandbox like the port the settings name, also when PORT=0 let it pick one.
  noteListeningPort(info.port);
  console.log(`Harness Relay API listening on http://${host}:${info.port}`);
  if (dataDirInTemp()) {
    console.warn(
      `[server] The data folder ${DATA_DIR} is in a temp folder, which agents' sandboxes may write in: set RELAY_DATA_DIR to a folder elsewhere.`,
    );
  }
  for (const said of agentHomeWarnings(settings)) console.warn(said);
  if (parent) {
    // The desktop app asks for a link each time it opens the chat (over its port: none goes to the
    // log, which agents could read), so no code is printed.
    parent.onSignInLink(() => signInLink(auth.createCode(CODE_TTL_MS.desktop).code, { host, port: info.port }));
    parent.send({ type: 'listening', host, port: info.port });
  } else {
    // Only this terminal gets the code (nothing keeps it but its hash): a browser opens the link once.
    // With `npm run dev`, the link is Vite's, also when an older build is there.
    const { code } = auth.createCode(CODE_TTL_MS.startup);
    const dev = !built || isDevRun();
    console.log(`Sign this browser in (once, within an hour): ${signInLink(code, { host, port: info.port, dev })}`);
  }
  // The runs a stop of the server cut off carry on, or go back to their schedules (decided before it returns its
  // promise, so before the scheduler's first look below); the ones that carry on start each on its own.
  void orchestrator.resumeInterrupted().catch((err) => console.error('[orchestrator] could not carry on cut-off runs:', err));
  // Times missed while the server was not running are handled now, by each schedule's choice.
  scheduler.start();
  idle.start();
  alerts.start();
  inbox.start();
  // Reconnect a previously configured managed ollaya decision model in the background.
  void decisionManager.restore(settings);
  // Reconnect or restart a managed local Ollama daemon if local Ollama models were connected.
  void ollama.restore(settings, () => providers.backendsChanged());
});
// Dedicated loopback-only sealed listener when `RELAY_SEALED_DIR` is configured (SPLIT §5.4).
let sealedServer: ReturnType<typeof serve> | undefined;
if (CONFIG.sealedDir) {
  const sealedPort = CONFIG.sealedPort ?? 0;
  if (sealedPort !== 0 && sealedPort === port) {
    console.error(`[sealed-server] RELAY_SEALED_PORT (${sealedPort}) must not equal PORT (${port}).`);
    void shutdown(1);
  } else {
    // Dedicated cookie name so the sealed listener (:8788) and main listener (:8787) stay signed in simultaneously on 127.0.0.1.
    const SEALED_SESSION_COOKIE = `${SESSION_COOKIE}_sealed`;
    const sealedApp = createSealedApp({
      capabilities: privacyRuntime.capabilities,
      ledger: privacyRuntime.ledger,
      registry: privacyRuntime.registry,
      mainPort: () => actualMainPort ?? port,
      authCheck: (c) =>
        auth.check(getCookie(c, SEALED_SESSION_COOKIE), c.req.header(AUTH_KEY_HEADER))
          ? undefined
          : c.json({ error: 'Authentication required', code: SIGNED_OUT }, 401),
      authRoutes: {
        status: (c) =>
          c.json({
            signedIn: Boolean(auth.check(getCookie(c, SEALED_SESSION_COOKIE), c.req.header(AUTH_KEY_HEADER))),
            sealed: true,
          }),
        login: async (c) => {
          if (auth.tooManyFailures()) return c.json({ error: 'Too many wrong codes; try again in a minute.' }, 429);
          const cl = Number(c.req.header('content-length') ?? '0');
          if (Number.isFinite(cl) && cl > 16 * 1024) return c.json({ error: 'Request body too large' }, 413);
          let raw: unknown;
          try {
            const text = await c.req.text();
            if (Buffer.byteLength(text, 'utf8') > 16 * 1024) return c.json({ error: 'Request body too large' }, 413);
            raw = JSON.parse(text);
          } catch {
            return c.json({ error: 'Request body must be valid JSON' }, 400);
          }
          const code = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as { code?: unknown }).code : undefined;
          const previous = auth.check(getCookie(c, SEALED_SESSION_COOKIE), null);
          const signedIn = typeof code === 'string' ? auth.redeem(code, browserLabel(c.req.header('user-agent'), false)) : undefined;
          if (!signedIn) return c.json({ error: 'That sign-in code did not work.' }, 400);
          if (previous) auth.revoke(previous);
          setCookie(c, SEALED_SESSION_COOKIE, signedIn.cookie, {
            path: '/api',
            httpOnly: true,
            sameSite: 'Strict',
            maxAge: SESSION_MAX_AGE_S,
          });
          return c.json({ key: signedIn.key });
        },
      },
      getLicenseInfo: async () => ({
        installationKeyHash: sealedInstallKeyHash,
        status: await privacyRuntime.entitlements.grant('local-first', 'personal'),
      }),
      ...(sealedOfflineOpts && sealedLicenseFile
        ? {
            onImportLicense: async (envelope: string) => {
              const candidate = new OfflineEntitlementService({ ...sealedOfflineOpts!, readToken: undefined, token: envelope });
              const status = candidate.grant('local-first', 'personal');
              if (status === 'active') {
                writeSealedFileAtomic(sealedLicenseFile!, `${envelope.trim()}\n`);
              }
              return { status };
            },
          }
        : {}),
    });
    serveWebApp(sealedApp, webAppDir(), { sealed: true });
    sealedServer = serve({ fetch: sealedApp.fetch, port: sealedPort, hostname: '127.0.0.1' }, (sInfo) => {
      actualSealedPort = sInfo.port;
      noteSealedPort(sInfo.port);
      console.log(`Harness Relay Sealed API listening on http://127.0.0.1:${sInfo.port}`);
      if (sealedInstallKeyHash) {
        console.log(`Installation key hash (for offline Pro trial license): ${sealedInstallKeyHash}`);
      }
      if (!parent) {
        const { code: sealedCode } = auth.createCode(CODE_TTL_MS.startup);
        console.log(
          `Sign in to the sealed listener (once, within an hour): ${signInLink(sealedCode, { host: '127.0.0.1', port: sInfo.port, dev: false })}`,
        );
      }
    });
    sealedServer.on('error', (err: NodeJS.ErrnoException) => {
      console.error(`[sealed-server] could not listen on http://127.0.0.1:${sealedPort}: ${err.message}`);
      void shutdown(1);
    });
  }
}

// A preview app's WebSockets (see `AppPreviews.upgrade`); no other route of this server upgrades.
(server as import('node:http').Server).on('upgrade', (request, socket, head) => {
  const where = (request.headers.host ?? '').toLowerCase();
  if (!isPreviewHost(where, CONFIG.previewDomain)) return socket.destroy();
  const peer = request.socket.remoteAddress;
  // On this computer, unless something in between forwarded it (as the app's middleware decides).
  const local =
    (peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1') &&
    !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto'].some((name) => request.headers[name] !== undefined);
  previews.upgrade(request, socket, head, where, local).catch(() => socket.destroy());
});
// Without a listener, a port already in use would end the process with a stack trace.
server.on('error', (err: NodeJS.ErrnoException) => {
  const hint = err.code === 'EADDRINUSE' ? ' Another program (or another Harness Relay) is using it; start with another PORT.' : '';
  console.error(`[server] could not listen on http://${host}:${port}: ${err.message}.${hint}`);
  parent?.send({ type: 'error', code: err.code ?? 'ERROR', message: err.message });
  void shutdown(1);
});

let shuttingDown = false;
async function shutdown(code = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  // Never hang on the way out (Node would wait for a stuck database read: `exitAfterRunDatabaseReads`).
  setTimeout(() => {
    if (runDatabaseReadsLeft()) process.kill(process.pid, 'SIGKILL');
    process.exit(1);
  }, 10_000).unref();
  server.close();
  sealedServer?.close();
  scheduler.stop();
  void idle.stop();
  alerts.stop();
  inbox.stop();
  orchestrator.stopAll();
  void gateway.stop();
  browser.closeAll();
  // The chats' computers are suspended, to wake with the next server.
  const computersStopped = computer.shutdown();
  providers.shutdown();
  meetings.shutdown();
  voice.shutdown();
  decisionManager.stop();
  ollama.stop();
  // Installs under way stop; each cleans up after itself (on Windows, the user's PATH put back).
  const installsStopped = Promise.all([
    previews.close(),
    publisher.close(),
    clis.shutdown(),
    sandboxSetup.shutdown(),
    gitInstall.shutdown(),
    appDependencies.shutdown(),
    teams.shutdown(),
    computersStopped,
  ]);
  // Let stopped runs write their final state while the database is still open.
  await Promise.all([orchestrator.settled(5000), Promise.race([installsStopped, new Promise((r) => setTimeout(r, 5000))])]);
  // And give AgentsView the last turns (each request times out on its own).
  await Promise.race([agentsView.idle(), new Promise((r) => setTimeout(r, 3000))]);
  // SIGTERM, then SIGKILL every agent process group that is still around (including subprocesses).
  await killAll();
  // Every CLI gone: the runs stopped carry on in their sessions at the next start.
  orchestrator.stoppedCleanly();
  store.flushAll();
  db.close();
  await exitAfterRunDatabaseReads(code);
}
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());
// The desktop app asks over its port: on Windows it has no signal to send.
parent?.onShutdown(() => void shutdown());
// Before it updates, the app waits until no conversation has agents at work, and no CLI (nor what the sandboxes need, nor Cua's desktop image) is being installed.
parent?.onBusy(
  () =>
    orchestrator.busy() +
    clis.running() +
    sandboxSetup.running() +
    gitInstall.running() +
    appDependencies.running() +
    computer.busy() +
    teams.running() +
    publisher.busy() +
    ollama.running(),
);

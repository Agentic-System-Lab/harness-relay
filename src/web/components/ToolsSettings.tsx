import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import '../toolLibrary.css';
import {
  type CheckList,
  type CustomAcpHarnessView,
  type LocalBrowserMode,
  type OAuthView,
  type ConnectorsView,
  PROVIDERS,
  providerLabel,
  TOOL_LIMITS,
  type McpServerView,
  type McpTransport,
  type MemoryScope,
  type Provider,
  type SettingsView,
  type RelayToolGroup,
  type SkillCandidate,
  type ToolLibraryView,
} from '../../shared/types';
import { DEFAULT_LOCAL_CDP_URL } from '../../shared/apps';
import { api } from '../api';
import { checkProblems, hooksFromRows, sameChecks } from '../checks';
import { useT } from '../i18n';
import { sameServerUrl } from '../oauth';
import { givenToText, memoryScopeChoices, toolProviderChoices } from '../tools';
import { providerColor } from '../util';
import { RECOMMENDED_TOOLS_ANCHOR, itemId, revealAnchor, sectionId, settingsHref, type LibraryItem } from '../route';
import { ChecksEditor, HooksEditor, useChecksEnvironment } from './ChecksEditor';
import { AppDependencyInstall } from './AppDependencyInstall';
import { CommonApps } from './CommonApps';
import { SkillPreviewDialog, type SkillPreviewTarget } from './SkillPreviewDialog';
import { JobsSection } from './JobsSettings';
import { GenerativeUiSection } from './GenerativeUiSettings';
import { CostOptimizationSection } from './CostOptimizationSettings';
import { ActionGuardSection } from './ActionGuardSettings';
import { ConnectorsSettings } from './ConnectorsSettings';
import { McpSignIn } from './McpSignIn';
import { SectionTitle } from './SectionTitle';
import { useDialog } from './useDialog';
import { DialogClose } from './DialogShell';
import { Loading } from './Loading';

/** Settings → Tool library: MCP servers, skills and the shared memory every agent can be given. */
/**
 * What Settings' Apps (Common apps) and Advanced (the tool library) share: the library, the accounts and the
 * connectors, read once for both; each change applied in the order made.
 */
export function useToolLibrary() {
  const [lib, setLib] = useState<ToolLibraryView | null>(null);
  const [error, setError] = useState('');
  const [appError, setAppError] = useState('');
  const [oauth, setOauth] = useState<OAuthView | null>(null);
  const [connectors, setConnectors] = useState<ConnectorsView | null>(null);
  const [oauthError, setOauthError] = useState('');
  const [connectorError, setConnectorError] = useState('');
  const oauthRead = useRef(0);
  const reloadOAuth = useCallback(async () => {
    const id = ++oauthRead.current;
    const current = await api.oauth();
    if (id === oauthRead.current) setOauth(current);
  }, []);
  // A connector mutation returns a snapshot of both services. An older response can arrive
  // after a newer mutation, so read current state after each write and apply only the latest read.
  const connectorRead = useRef(0);
  const reloadConnectors = useCallback(async () => {
    const id = ++connectorRead.current;
    const latest = await api.connectors();
    if (id === connectorRead.current) setConnectors(latest);
  }, []);
  const toolsRead = useRef(0);
  const reloadTools = useCallback(async () => {
    const id = ++toolsRead.current;
    try {
      const latest = await api.tools();
      if (id === toolsRead.current) setLib(latest);
    } catch (e) {
      if (id === toolsRead.current) setError((e as Error).message);
    }
  }, []);
  const refreshAccounts = async () => {
    setOauthError('');
    setConnectorError('');
    await Promise.all([
      reloadOAuth().catch((e: Error) => setOauthError(e.message)),
      reloadConnectors().catch((e: Error) => setConnectorError(e.message)),
    ]);
  };

  useEffect(() => {
    void refreshAccounts();
    void reloadTools();
  }, [reloadTools]);

  // The endpoint returns a whole-library snapshot. Apply concurrent edits in the order requested.
  const pendingChange = useRef(Promise.resolve());
  /** Runs a change and shows the library it returns, or the error. */
  const change = async (call: () => Promise<ToolLibraryView>, report: (error: string) => void = setError): Promise<boolean> => {
    report('');
    try {
      const result = pendingChange.current.then(call);
      pendingChange.current = result.then(
        () => undefined,
        () => undefined,
      );
      setLib(await result);
      return true;
    } catch (e) {
      report((e as Error).message);
      return false;
    }
  };
  return {
    lib,
    setLib,
    reloadTools,
    error,
    appError,
    setAppError,
    oauth,
    connectors,
    oauthError,
    connectorError,
    reloadOAuth,
    reloadConnectors,
    refreshAccounts,
    change,
  };
}
export type ToolLibraryState = ReturnType<typeof useToolLibrary>;

/** Settings → Tools' Common apps (`part: 'apps'`) or Tool library (`part: 'tools'`). */
export function ToolsCard({
  part,
  tools,
  settings,
  activeApps,
}: {
  part: 'apps' | 'tools';
  tools: ToolLibraryState;
  activeApps: boolean;
  settings: SettingsView | null;
}) {
  const env = useChecksEnvironment();
  const t = useT();
  const {
    lib,
    error,
    appError,
    setAppError,
    oauth,
    connectors,
    oauthError,
    connectorError,
    reloadOAuth,
    reloadConnectors,
    refreshAccounts,
    change,
  } = tools;
  const [outlookPs, setOutlookPs] = useState<import('../../shared/types').OutlookPsConnection>();
  useEffect(() => {
    if (part !== 'apps') return;
    let active = true;
    void api
      .outlookStatus()
      .then((res) => {
        if (active) setOutlookPs(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [part]);
  const customHarnesses = useMemo(() => settings?.customAcp ?? [], [settings?.customAcp]);
  const allProviders = useMemo(() => toolProviderChoices(customHarnesses), [customHarnesses]);
  const hostedAccounts = useMemo(
    () => ({
      claude: settings?.providers.find((p) => p.provider === 'claude')?.accounts ?? [],
      codex: settings?.providers.find((p) => p.provider === 'codex')?.accounts ?? [],
    }),
    [settings?.providers],
  );

  if (part === 'apps') {
    return (
      <section className="card tools-card" id={sectionId('apps')} aria-label={t.apps.title}>
        <SectionTitle section="apps">{t.apps.title}</SectionTitle>
        <div id="common-apps-panel" className="apps-tools-panel">
          {(appError || oauthError || connectorError) && (
            <p className="error-line" role="alert">
              {[appError, oauthError, connectorError].filter(Boolean).join(' ')}
            </p>
          )}
          {lib ? (
            <CommonApps
              activeApps={activeApps}
              lib={lib}
              oauth={oauth}
              hostedAccounts={hostedAccounts}
              outlookPs={outlookPs}
              connectors={connectors}
              accountSettings={(kind) => (
                <ConnectorsSettings
                  kind={kind}
                  view={connectors}
                  reloadConnectors={reloadConnectors}
                  oauth={oauth}
                  reloadOAuth={reloadOAuth}
                  hostedAccounts={hostedAccounts}
                  activeApps={activeApps}
                  outlookPs={outlookPs}
                  setOutlookPs={setOutlookPs}
                />
              )}
              relayAccess={(group) => (
                <RelayAccess
                  group={group}
                  lib={lib}
                  choices={allProviders}
                  customHarnesses={customHarnesses}
                  change={(call) => change(call, setAppError)}
                />
              )}
              mcpAccess={(server) => (
                <McpAppAccess
                  server={server}
                  choices={allProviders}
                  customHarnesses={customHarnesses}
                  change={(call) => change(call, setAppError)}
                />
              )}
              browserSettings={<BrowserPath lib={lib} change={(call, report = setAppError) => change(call, report)} />}
              change={(call, report = setAppError) => change(call, report)}
              refreshAccounts={refreshAccounts}
            />
          ) : error ? (
            <p>{error}</p>
          ) : (
            <Loading />
          )}
        </div>
      </section>
    );
  }
  return (
    <section className="card tools-card" id={sectionId('tools')} aria-label={t.tools.title}>
      <SectionTitle section="tools">{t.tools.title}</SectionTitle>
      <div className="apps-tools-panel">
        <p className="muted small">
          {t.tools.hint} <a href={settingsHref('agents')}>{t.tools.agentSettings}</a>
        </p>
        <p className="muted small">
          {t.tools.recommendedShortcut}{' '}
          <a href={settingsHref('apps')} onClick={() => revealAnchor(RECOMMENDED_TOOLS_ANCHOR)}>
            {t.tools.recommendedShortcutLink}
          </a>
        </p>
        {error && <p className="error-line">{error}</p>}
        {!lib ? (
          !error && <Loading />
        ) : (
          <div className="library-categories">
            <McpSection lib={lib} choices={allProviders} customHarnesses={customHarnesses} change={change} />
            <SkillsSection lib={lib} choices={allProviders} customHarnesses={customHarnesses} change={change} />
            <MemorySection lib={lib} customHarnesses={customHarnesses} change={change} />
            <JobsSection />
            <GenerativeUiSection />
            <CostOptimizationSection />
            <ActionGuardSection />
            {settings && (
              <>
                <ChecksDefaultSection part="hooks" defaults={settings.checksDefault} env={env} />
                <ChecksDefaultSection part="checks" defaults={settings.checksDefault} env={env} />
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

type Change = (call: () => Promise<ToolLibraryView>, report?: (error: string) => void) => Promise<boolean>;

/**
 * A row of a folded list (the tool library's parts, and what the lead member does by itself in its card): its
 * title and a few words, opened on a click. A native disclosure keeps its editors and any unsaved changes
 * mounted when folded. `item`: which part of the library it is, for its own link (#/settings/tools/<item>),
 * which opens it; a row with none has no link of its own, but may have an `id` (Settings' search opens it).
 */
export function LibraryCategory({
  item,
  id,
  className,
  title,
  hint,
  children,
}: {
  item?: LibraryItem;
  id?: string;
  /** Another class of its own besides `library-category` (Runtime limits' groups). */
  className?: string;
  title: string;
  hint: string;
  children: ReactNode;
}) {
  const hintId = useId();
  return (
    <details id={item ? itemId(item) : id} className={className ? `library-category ${className}` : 'library-category'} aria-label={title}>
      <summary aria-label={title} aria-describedby={hintId}>
        <h4 aria-label={title}>
          {title}
          <span className="library-category-hint" id={hintId}>
            {hint}
          </span>
        </h4>
      </summary>
      <div className="tools-section library-category-body">{children}</div>
    </details>
  );
}

/** One toggle per CLI: the CLIs whose agents get an item by default (built-ins + configured custom ACP CLIs). */
export function ProviderPicks({
  value,
  onChange,
  label,
  choices = PROVIDERS,
  customHarnesses,
}: {
  value: Provider[];
  onChange: (v: Provider[]) => void;
  label: string;
  choices?: readonly Provider[];
  customHarnesses?: readonly CustomAcpHarnessView[];
}) {
  return (
    <div className="provider-picks" role="group" aria-label={label}>
      {choices.map((p) => {
        const on = value.includes(p);
        return (
          <button
            key={p}
            type="button"
            aria-pressed={on}
            className={on ? 'on' : ''}
            style={{ ['--accent' as string]: providerColor(p) }}
            onClick={() =>
              onChange(on ? value.filter((x) => x !== p && choices.includes(x)) : choices.filter((x) => x === p || value.includes(x)))
            }
          >
            {providerLabel(p, customHarnesses)}
          </button>
        );
      })}
    </div>
  );
}

/** Harness Relay's own tool groups (through the gateway), and which CLIs' members get each. */
function RelayAccess({
  group,
  lib,
  choices,
  customHarnesses,
  change,
}: {
  group: RelayToolGroup;
  lib: ToolLibraryView;
  choices: readonly Provider[];
  customHarnesses: readonly CustomAcpHarnessView[];
  change: Change;
}) {
  const t = useT();
  const rawProviders = lib.relayTools.find((g) => g.group === group)?.providers ?? [];
  const providers = choices.filter((p) => rawProviders.includes(p));
  const [saving, setSaving] = useState(false);
  const setAccess = async (next: Provider[]) => {
    setSaving(true);
    try {
      await change(() => api.updateTools({ relayTools: { [group]: next } }));
    } finally {
      setSaving(false);
    }
  };
  return (
    <details className="sub app-chat-access">
      <summary>{group === 'slack' ? t.apps.postingAssistants(providers.length) : t.apps.chatAccess(providers.length)}</summary>
      <fieldset className="sub-body app-access-controls" disabled={saving} aria-label={t.tools.givenTo}>
        <p className="small muted">
          {group === 'browser' || group === 'computer' || group === 'obsidian' ? t.apps.deviceGrant : t.apps.grantHint}
        </p>
        {(!lib.gateway.available || lib.gateway.reason) && (
          <p className="warn-line small">{t.tools.relay.unavailable[lib.gateway.reason ?? 'not-started']}</p>
        )}
        <ProviderPicks
          value={providers}
          choices={choices}
          customHarnesses={customHarnesses}
          label={`${t.tools.relay.groups[group]} · ${t.tools.givenTo}`}
          onChange={setAccess}
        />
        <button type="button" className="link-button" onClick={() => void setAccess(providers.length ? [] : [...choices])}>
          {providers.length ? t.apps.disable : t.apps.enable}
        </button>
      </fieldset>
    </details>
  );
}

/** Member access picker for a signed-in remote MCP app in Common apps (Notion, Heptabase). */
function McpAppAccess({
  server,
  choices,
  customHarnesses,
  change,
}: {
  server: McpServerView;
  choices: readonly Provider[];
  customHarnesses: readonly CustomAcpHarnessView[];
  change: Change;
}) {
  const t = useT();
  const providers = choices.filter((p) => server.providers.includes(p));
  const [saving, setSaving] = useState(false);
  const setAccess = async (next: Provider[]) => {
    setSaving(true);
    try {
      await change(() =>
        api.saveMcpServer(server.name, {
          transport: server.transport,
          ...(server.transport === 'http'
            ? { url: server.url, headers: server.headers.map((h) => ({ name: h.name })) }
            : { command: server.command, args: server.args, env: server.env.map((e) => ({ name: e.name })) }),
          providers: next,
          ...(server.onDemand && !next.length ? { onDemand: true } : {}),
          previousName: server.name,
        }),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <details className="sub app-chat-access">
      <summary>{t.apps.chatAccess(providers.length)}</summary>
      <fieldset className="sub-body app-access-controls" disabled={saving} aria-label={t.tools.givenTo}>
        <p className="small muted">{t.apps.grantHint}</p>
        <ProviderPicks
          value={providers}
          choices={choices}
          customHarnesses={customHarnesses}
          label={`${server.name} · ${t.tools.givenTo}`}
          onChange={setAccess}
        />
        <button type="button" className="link-button" onClick={() => void setAccess(providers.length ? [] : [...choices])}>
          {providers.length ? t.apps.disable : t.apps.enable}
        </button>
      </fieldset>
    </details>
  );
}

/**
 * Which browser the browser tools start: a path of the user's (`browser` in the library), else
 * RELAY_BROWSER's, else the first found; and the one in use now, or none found. Plus an opt-in
 * Advanced section to connect the user's running local Chrome (Chrome 144+ remote debugging MCP).
 */
function BrowserPath({ lib, change }: { lib: ToolLibraryView; change: Change }) {
  const t = useT();
  const saved = lib.browser.path ?? '';
  const [path, setPath] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [installed, setInstalled] = useState(false);
  useEffect(() => setPath(saved), [saved]);
  const save = async () => {
    setBusy(true);
    await change(() => api.updateTools({ browser: path.trim() }));
    setBusy(false);
  };
  const dirty = path.trim() !== saved;
  return (
    <>
      <details className="sub browser-path" open={Boolean(saved) || !lib.browser.using || installed}>
        <summary>
          {t.tools.relay.browserPath}
          {saved && ` (${saved})`}
        </summary>
        <div className="sub-body">
          <p className="muted small">{t.tools.relay.browserPathHint(lib.browser.env ?? '')}</p>
          <div className="input-row">
            <input
              value={path}
              placeholder={lib.browser.using ?? ''}
              aria-label={t.tools.relay.browserPath}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !busy && dirty && void save()}
              spellCheck={false}
            />
            <button className="ghost" onClick={() => void save()} disabled={busy || !dirty}>
              {t.common.save}
            </button>
          </div>
          <p role={installed ? 'status' : undefined} className={`small ${lib.browser.using ? 'muted' : 'warn-text'}`}>
            {lib.browser.using ? t.tools.relay.browserUsing(lib.browser.using) : t.tools.relay.browserNone}
          </p>
          {!lib.browser.using && (
            <AppDependencyInstall
              name="browser"
              onReady={async () => {
                setInstalled(true);
                await change(api.tools);
              }}
            />
          )}
        </div>
      </details>
      <LocalChromeSettings lib={lib} change={change} />
    </>
  );
}

const CHROME_DEBUG_URL = 'chrome://inspect/#remote-debugging';
const CDP_LAUNCH_FLAG = '--remote-debugging-port=9222';

/**
 * Opt-in advanced toggle to also connect the user's running local Chromium browser via
 * `chrome-devtools-mcp` (`--autoConnect` for Chrome 144+ or loopback `--browserUrl` for Edge,
 * Brave, Arc, Vivaldi, Chromium, or custom Chrome profiles) on interactive desktop chats
 * (never on unattended automations).
 */
function LocalChromeSettings({ lib, change }: { lib: ToolLibraryView; change: Change }) {
  const t = useT();
  const modeGroupName = useId();
  const lc = lib.browser.localChrome ?? {
    enabled: false,
    mode: 'auto' as LocalBrowserMode,
    desktopAvailable: false,
    npxAvailable: false,
    chromeAvailable: Boolean(lib.browser.using),
  };
  const mode: LocalBrowserMode = lc.mode === 'cdp' ? 'cdp' : 'auto';
  const savedCdpUrl = lc.cdpUrl ?? DEFAULT_LOCAL_CDP_URL;
  const [busy, setBusy] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'chrome' | 'flag' | null>(null);
  const [cdpDraft, setCdpDraft] = useState(savedCdpUrl);
  const [cdpError, setCdpError] = useState('');
  const [cdpSaved, setCdpSaved] = useState(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const savedTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    setCdpDraft(savedCdpUrl);
  }, [savedCdpUrl]);
  useEffect(
    () => () => {
      window.clearTimeout(copyTimer.current);
      window.clearTimeout(savedTimer.current);
    },
    [],
  );
  const toggle = async (next: boolean) => {
    setBusy(true);
    await change(() => api.updateTools({ localChrome: next }), setCdpError);
    setBusy(false);
  };
  const switchMode = async (nextMode: LocalBrowserMode) => {
    if (nextMode === mode) return;
    setBusy(true);
    setCdpError('');
    await change(() => api.updateTools({ localChromeMode: nextMode }), setCdpError);
    setBusy(false);
  };
  const saveCdpUrl = async () => {
    setBusy(true);
    setCdpSaved(false);
    const trimmed = cdpDraft.trim();
    const ok = await change(() => api.updateTools({ localChromeMode: 'cdp', localChromeCdpUrl: trimmed }), setCdpError);
    setBusy(false);
    if (ok) {
      if (!trimmed) setCdpDraft(DEFAULT_LOCAL_CDP_URL);
      setCdpSaved(true);
      window.clearTimeout(savedTimer.current);
      savedTimer.current = window.setTimeout(() => setCdpSaved(false), 1800);
    }
  };
  const copyText = async (key: 'chrome' | 'flag', text: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedKey(key);
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      /* clipboard unavailable */
    }
  };
  const s = t.tools.relay.localChrome;
  const cdpDirty = cdpDraft.trim() !== savedCdpUrl;
  return (
    <details className="sub browser-local-chrome" open={lc.enabled}>
      <summary>
        {s.title}
        {lc.enabled ? ` · ${s.enabledBadge}` : ''}
      </summary>
      <div className="sub-body">
        <p className="muted small">{s.intro}</p>
        <p className="small local-chrome-warn" role="note">
          {s.warning}
        </p>
        <label className="check-row local-chrome-toggle">
          <input type="checkbox" checked={lc.enabled} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
          <span>{s.toggleLabel}</span>
        </label>
        <ul className="local-chrome-checks small">
          <li className={lc.desktopAvailable ? 'muted' : 'warn-text'}>{lc.desktopAvailable ? s.checkDesktopOk : s.checkDesktopMissing}</li>
          <li className={lc.npxAvailable ? 'muted' : 'warn-text'}>{lc.npxAvailable ? s.checkNpxOk : s.checkNpxMissing}</li>
          <li className={lc.chromeAvailable ? 'muted' : 'warn-text'}>{lc.chromeAvailable ? s.checkChromeOk : s.checkChromeMissing}</li>
        </ul>
        <fieldset className="local-chrome-modes">
          <legend className="small muted">{s.modeLegend}</legend>
          <label className={`check-row local-chrome-mode-opt${mode === 'auto' ? ' is-selected' : ''}`}>
            <input
              type="radio"
              name={modeGroupName}
              value="auto"
              checked={mode === 'auto'}
              disabled={busy}
              onChange={() => void switchMode('auto')}
            />
            <span className="local-chrome-mode-text">
              <span className="local-chrome-mode-title">{s.modeAutoTitle}</span>
              <span className="small muted">{s.modeAutoHint}</span>
            </span>
          </label>
          <label className={`check-row local-chrome-mode-opt${mode === 'cdp' ? ' is-selected' : ''}`}>
            <input
              type="radio"
              name={modeGroupName}
              value="cdp"
              checked={mode === 'cdp'}
              disabled={busy}
              onChange={() => void switchMode('cdp')}
            />
            <span className="local-chrome-mode-text">
              <span className="local-chrome-mode-title">{s.modeCdpTitle}</span>
              <span className="small muted">{s.modeCdpHint}</span>
            </span>
          </label>
        </fieldset>
        {cdpError && (
          <p className="warn-line small" role="alert">
            {cdpError}
          </p>
        )}
        {mode === 'auto' ? (
          <div className="local-chrome-setup">
            <p className="small muted">{s.setupAutoTitle}</p>
            <ol className="small muted local-chrome-steps">
              <li>
                <span>{s.step1}</span>
                <span className="local-chrome-addr-row">
                  <code className="local-chrome-addr">{CHROME_DEBUG_URL}</code>
                  <button type="button" className="ghost small-button" onClick={() => void copyText('chrome', CHROME_DEBUG_URL)}>
                    {copiedKey === 'chrome' ? t.common.copied : t.common.copy}
                  </button>
                </span>
              </li>
              <li>{s.step2}</li>
            </ol>
          </div>
        ) : (
          <div className="local-chrome-setup">
            <label className="small muted" htmlFor={`${modeGroupName}-cdp`}>
              {s.cdpUrlLabel}
            </label>
            <div className="input-row local-chrome-cdp-row">
              <input
                id={`${modeGroupName}-cdp`}
                type="url"
                value={cdpDraft}
                onChange={(e) => {
                  setCdpDraft(e.target.value);
                  setCdpError('');
                  setCdpSaved(false);
                }}
                onKeyDown={(e) => e.key === 'Enter' && !busy && void saveCdpUrl()}
                placeholder={DEFAULT_LOCAL_CDP_URL}
                aria-label={s.cdpUrlLabel}
                spellCheck={false}
              />
              <button
                type="button"
                className="primary small-button"
                disabled={busy || (!cdpDirty && !cdpError)}
                onClick={() => void saveCdpUrl()}
              >
                {cdpSaved ? s.cdpSaved : s.cdpSave}
              </button>
            </div>
            <p className="small muted">{s.cdpUrlHint}</p>
            <p className="small muted">{s.setupCdpTitle}</p>
            <ol className="small muted local-chrome-steps">
              <li>
                <span>{s.cdpStep1}</span>
                <span className="local-chrome-addr-row">
                  <code className="local-chrome-addr">{CDP_LAUNCH_FLAG}</code>
                  <button type="button" className="ghost small-button" onClick={() => void copyText('flag', CDP_LAUNCH_FLAG)}>
                    {copiedKey === 'flag' ? t.common.copied : t.common.copy}
                  </button>
                </span>
              </li>
              <li>{s.cdpStep2}</li>
            </ol>
          </div>
        )}
        <p className="small muted local-chrome-note">{s.unsupportedBrowsersNote}</p>
        <p className="small muted local-chrome-note">{s.cliNote}</p>
      </div>
    </details>
  );
}

function McpSection({
  lib,
  choices,
  customHarnesses,
  change,
}: {
  lib: ToolLibraryView;
  choices: readonly Provider[];
  customHarnesses: readonly CustomAcpHarnessView[];
  change: Change;
}) {
  const t = useT();
  /** The server being edited ('' = a new one), or null. */
  const [editing, setEditing] = useState<string | null>(null);

  return (
    <LibraryCategory item="mcp" title={t.tools.mcp} hint={t.tools.categories.mcp}>
      <p className="muted small">
        {t.tools.mcpHint} {t.tools.secretsIn(t.settings.keyStorageName[lib.secretStorage])}
      </p>
      <p className="muted small">{t.tools.signIn.hint}</p>
      {lib.mcpServers.length === 0 && editing === null && <p className="muted small">{t.tools.noMcp}</p>}
      <ul className="lib-list">
        {lib.mcpServers.map((s) =>
          editing === s.name ? (
            <li key={s.name}>
              <McpForm server={s} choices={choices} customHarnesses={customHarnesses} change={change} onDone={() => setEditing(null)} />
            </li>
          ) : (
            <li key={s.name} className={`lib-row ${s.transport === 'http' ? 'mcp-http' : ''}`}>
              <div className="lib-row-main">
                <span className="lib-name">{s.name}</span>
                <code className="lib-detail">{s.transport === 'http' ? s.url : [s.command, ...s.args].join(' ')}</code>
                <span className={`tool-scope ${s.providers.length || s.onDemand ? '' : 'off'}`}>
                  {givenToText(s.providers, t, choices, s.onDemand, customHarnesses)}
                </span>
                {s.oauth && (
                  <span className={`badge ${s.oauth.status === 'reauth' ? 'warn' : ''}`}>
                    {s.oauth.status === 'reauth' ? t.tools.signIn.reauth : t.tools.signIn.signedIn}
                  </span>
                )}
              </div>
              <div className="lib-row-actions">
                <button className="ghost small-button" onClick={() => setEditing(s.name)}>
                  {t.tools.edit}
                </button>
                <button
                  className="icon-button danger"
                  aria-label={t.common.remove}
                  onClick={() => confirm(t.tools.confirmRemove(s.name)) && change(() => api.deleteMcpServer(s.name))}
                >
                  ×
                </button>
              </div>
              {s.transport === 'http' && <McpSignIn server={s} change={change} />}
            </li>
          ),
        )}
      </ul>
      {editing === '' ? (
        <McpForm choices={choices} customHarnesses={customHarnesses} change={change} onDone={() => setEditing(null)} />
      ) : (
        lib.mcpServers.length < TOOL_LIMITS.maxMcpServers && (
          <div className="button-row">
            <button className="ghost" onClick={() => setEditing('')}>
              + {t.tools.addMcp}
            </button>
          </div>
        )
      )}
    </LibraryCategory>
  );
}

interface VarRow {
  name: string;
  value: string;
  /** The stored value, masked, and the name it is stored under; kept while `value` is empty and the name unchanged. */
  masked?: string;
  stored?: string;
}

function McpForm({
  server,
  choices,
  customHarnesses,
  change,
  onDone,
}: {
  server?: McpServerView;
  choices: readonly Provider[];
  customHarnesses: readonly CustomAcpHarnessView[];
  change: Change;
  onDone: () => void;
}) {
  const t = useT();
  const [name, setName] = useState(server?.name ?? '');
  const [transport, setTransport] = useState<McpTransport>(server?.transport ?? 'stdio');
  const [command, setCommand] = useState(server?.command ?? '');
  const [args, setArgs] = useState((server?.args ?? []).join('\n'));
  const [url, setUrl] = useState(server?.url ?? '');
  const [env, setEnv] = useState<VarRow[]>((server?.env ?? []).map((v) => ({ name: v.name, value: '', masked: v.masked, stored: v.name })));
  const [headers, setHeaders] = useState<VarRow[]>(
    (server?.headers ?? []).map((v) => ({ name: v.name, value: '', masked: v.masked, stored: v.name })),
  );
  const [providers, setProviders] = useState<Provider[]>(() =>
    server ? choices.filter((p) => server.providers.includes(p)) : [...choices],
  );
  const [onDemand, setOnDemand] = useState<boolean>(Boolean(server?.onDemand && !server.providers.length));
  const [saving, setSaving] = useState(false);

  const visibleProviders = choices.filter((p) => providers.includes(p));
  const http = transport === 'http';
  const rows = http ? headers : env;
  const setRows = http ? setHeaders : setEnv;
  /** A stored value is kept only for a row whose name is unchanged; a renamed row needs its value again. */
  const keeps = (r: VarRow) => r.masked !== undefined && r.name.trim() === r.stored;
  const vars = (list: VarRow[]) =>
    list
      .filter((r) => r.name.trim())
      .map((r) => (r.value || !keeps(r) ? { name: r.name.trim(), value: r.value } : { name: r.name.trim() }));

  // A stored value cannot follow a new name: the row needs its value typed again.
  const renamed = rows.filter((r) => r.masked !== undefined && r.name.trim() && r.name.trim() !== r.stored && !r.value);
  // A server signed in: another URL or transport is another server, and signs it out (said, louder once changed).
  const signsOut = Boolean(server?.oauth && (transport !== server.transport || !sameServerUrl(url, server.url)));

  const save = async () => {
    setSaving(true);
    const ok = await change(() =>
      api.saveMcpServer(name.trim(), {
        transport,
        ...(http
          ? { url: url.trim(), headers: vars(headers) }
          : {
              command: command.trim(),
              args: args
                .split('\n')
                .map((a) => a.trim())
                .filter(Boolean),
              env: vars(env),
            }),
        providers: visibleProviders,
        ...(onDemand && !visibleProviders.length ? { onDemand: true } : {}),
        ...(server ? { previousName: server.name } : {}),
      }),
    );
    setSaving(false);
    if (ok) onDone();
  };

  return (
    <div className="mcp-form">
      <div className="mcp-form-grid">
        <label className="field">
          <span>{t.tools.name}</span>
          <input value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} maxLength={40} placeholder="github" />
        </label>
        <div className="field">
          <span>{t.tools.transport}</span>
          <div className="segmented" role="radiogroup" aria-label={t.tools.transport}>
            {(['stdio', 'http'] as const).map((tr) => (
              <button
                key={tr}
                role="radio"
                aria-checked={transport === tr}
                className={transport === tr ? 'on' : ''}
                onClick={() => setTransport(tr)}
              >
                {t.tools[tr]}
              </button>
            ))}
          </div>
        </div>
      </div>
      {server?.oauth && (
        <p className={`small ${signsOut ? 'warn-text' : 'muted'}`} role={signsOut ? 'alert' : undefined}>
          {t.tools.signIn.changeSignsOut}
        </p>
      )}
      {http ? (
        <label className="field">
          <span>{t.tools.url}</span>
          <input value={url} onChange={(e) => setUrl(e.target.value)} spellCheck={false} placeholder="https://example.com/mcp" />
        </label>
      ) : (
        <>
          <label className="field">
            <span>{t.tools.command}</span>
            <input value={command} onChange={(e) => setCommand(e.target.value)} spellCheck={false} placeholder="npx" />
          </label>
          <label className="field">
            <span>{t.tools.args}</span>
            <textarea
              value={args}
              rows={3}
              onChange={(e) => setArgs(e.target.value)}
              spellCheck={false}
              placeholder={'-y\n@modelcontextprotocol/server-github'}
            />
          </label>
        </>
      )}
      <div className="field">
        <span>{http ? t.tools.headers : t.tools.env}</span>
        <span className="muted small">{t.tools.tokenHint}</span>
        {rows.map((r, i) => (
          <div key={i} className="var-row">
            <label className="field">
              <span>{t.tools.varName}</span>
              <input
                value={r.name}
                spellCheck={false}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
              />
            </label>
            <label className="field">
              <span>{t.tools.varValue}</span>
              <input
                value={r.value}
                type="password"
                autoComplete="off"
                placeholder={keeps(r) ? t.tools.keepValue(r.masked!) : undefined}
                onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
              />
            </label>
            <button className="icon-button danger" aria-label={t.common.remove} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
              ×
            </button>
          </div>
        ))}
        {rows.length < TOOL_LIMITS.maxVars && (
          <div>
            <button className="link-button" onClick={() => setRows([...rows, { name: '', value: '' }])}>
              + {t.tools.addVar}
            </button>
          </div>
        )}
      </div>
      <details className="sub library-access">
        <summary>
          {t.tools.givenTo} ·{' '}
          {onDemand && !visibleProviders.length
            ? t.tools.recommendations.status['on-demand']
            : t.tools.defaultAccess(visibleProviders.length, choices.length)}
        </summary>
        <div className="field">
          <label className="check-row small">
            <input
              type="checkbox"
              checked={onDemand && !visibleProviders.length}
              onChange={(e) => {
                const next = e.target.checked;
                setOnDemand(next);
                if (next) setProviders([]);
              }}
            />
            <span>{t.tools.onDemandLabel}</span>
          </label>
          <ProviderPicks
            value={visibleProviders}
            choices={choices}
            customHarnesses={customHarnesses}
            onChange={(next) => {
              setProviders(next);
              if (next.length) setOnDemand(false);
            }}
            label={t.tools.givenTo}
          />
          <span className="muted small">{givenToText(visibleProviders, t, choices, onDemand, customHarnesses)}</span>
        </div>
      </details>
      <div className="button-row">
        <button className="ghost" onClick={onDone}>
          {t.common.cancel}
        </button>
        {renamed.length > 0 && (
          <span className="warn-line small">
            {t.tools.renamedNeedsValue(renamed.map((r) => r.name.trim()).join(t.common.listSeparator))}
          </span>
        )}
        <button className="primary" disabled={saving || !name.trim() || renamed.length > 0} onClick={save}>
          {t.common.save}
        </button>
      </div>
    </div>
  );
}

function SkillsSection({
  lib,
  choices,
  customHarnesses,
  change,
}: {
  lib: ToolLibraryView;
  choices: readonly Provider[];
  customHarnesses: readonly CustomAcpHarnessView[];
  change: Change;
}) {
  const t = useT();
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState<{ path: string; skills: SkillCandidate[] } | null>(null);
  const [previewTarget, setPreviewTarget] = useState<SkillPreviewTarget | null>(null);
  const list = lib.skills.map((s) => ({
    path: s.path,
    providers: choices.filter((p) => s.providers.includes(p)),
    ...(s.onDemand ? { onDemand: true } : {}),
  }));

  const addPaths = async (paths: string[]) =>
    change(() => api.updateTools({ skills: [...list, ...paths.map((p) => ({ path: p, providers: [...choices] }))] }));

  // Look first: one new skill is added right away; several are offered to pick from.
  const add = async () => {
    setBusy(true);
    setNote('');
    try {
      const found = await api.scanSkills(path.trim());
      const fresh = found.skills.filter((s) => !s.added);
      if (!found.skills.length) setNote(t.tools.noSkillsFound(found.path));
      else if (found.skills.length === 1 && fresh.length === 1) {
        if (await addPaths([fresh[0]!.path])) setPath('');
      } else setPicking(found);
    } catch (e) {
      setNote((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <LibraryCategory item="skills" title={t.tools.skills} hint={t.tools.categories.skills}>
      <p className="muted small">{t.tools.skillsHint}</p>
      {lib.skills.length === 0 && <p className="muted small">{t.tools.noSkills}</p>}
      <ul className="lib-list">
        {lib.skills.map((s, i) => {
          const activeProviders = choices.filter((p) => s.providers.includes(p));
          return (
            <li key={s.path} className="lib-row">
              <div className="lib-row-main">
                <span className="lib-name">{s.name}</span>
                {s.description && <span className="lib-description">{s.description}</span>}
                <code className="lib-detail" title={s.path}>
                  {s.path}
                </code>
                {s.problem && <span className="warn-line">{s.problem}</span>}
                <details className="sub library-access">
                  <summary>
                    {t.tools.givenTo} ·{' '}
                    {s.onDemand && !activeProviders.length
                      ? t.tools.recommendations.status['on-demand']
                      : t.tools.defaultAccess(activeProviders.length, choices.length)}
                  </summary>
                  <label className="check-row small">
                    <input
                      type="checkbox"
                      checked={Boolean(s.onDemand && !activeProviders.length)}
                      onChange={(e) => {
                        const next = e.target.checked;
                        void change(() =>
                          api.updateTools({
                            skills: list.map((x, j) =>
                              j === i ? { path: x.path, providers: next ? [] : x.providers, ...(next ? { onDemand: true } : {}) } : x,
                            ),
                          }),
                        );
                      }}
                    />
                    <span>{t.tools.onDemandLabel}</span>
                  </label>
                  <ProviderPicks
                    value={activeProviders}
                    choices={choices}
                    customHarnesses={customHarnesses}
                    label={`${s.name}: ${t.tools.givenTo}`}
                    onChange={(providers) =>
                      change(() =>
                        api.updateTools({
                          skills: list.map((x, j) =>
                            j === i ? { path: x.path, providers, ...(providers.length ? {} : x.onDemand ? { onDemand: true } : {}) } : x,
                          ),
                        }),
                      )
                    }
                  />
                </details>
              </div>
              <div className="lib-row-actions">
                {!s.problem && (
                  <button
                    type="button"
                    className="ghost small-button"
                    onClick={() => setPreviewTarget({ kind: 'library', path: s.path, title: s.name })}
                  >
                    {t.tools.recommendations.actions.preview}
                  </button>
                )}
                <button
                  className="icon-button danger"
                  aria-label={t.common.remove}
                  onClick={() => change(() => api.updateTools({ skills: list.filter((_, j) => j !== i) }))}
                >
                  ×
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="input-row">
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && path.trim() && !busy && add()}
          placeholder="~/.claude/skills"
          aria-label={t.tools.skillPath}
          spellCheck={false}
        />
        <button className="primary" disabled={!path.trim() || busy} onClick={add}>
          {busy ? t.tools.scanning : t.tools.addSkill}
        </button>
      </div>
      {note && <p className="warn-line small">{note}</p>}
      {picking && (
        <SkillPicker
          found={picking}
          onClose={() => setPicking(null)}
          onAdd={async (paths) => {
            if (await addPaths(paths)) {
              setPicking(null);
              setPath('');
            }
          }}
        />
      )}
      {previewTarget && (
        <SkillPreviewDialog
          target={previewTarget}
          onClose={() => setPreviewTarget(null)}
          onLibraryChanged={(next) => void change(() => Promise.resolve(next))}
        />
      )}
    </LibraryCategory>
  );
}

/** The skills found under a folder, to tick the ones to add. */
function SkillPicker({
  found,
  onClose,
  onAdd,
}: {
  found: { path: string; skills: SkillCandidate[] };
  onClose: () => void;
  onAdd: (paths: string[]) => Promise<void>;
}) {
  const t = useT();
  const dialog = useRef<HTMLDivElement>(null);
  useDialog(dialog, onClose);
  // Nothing ticked at first: a folder such as ~/.claude/skills can hold dozens of skills.
  const [chosen, setChosen] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [saving, setSaving] = useState(false);
  const q = query.trim().toLowerCase();
  const shown = found.skills.filter((s) => !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q));
  const selectable = shown.filter((s) => !s.added);
  const rel = (p: string) => (p === found.path ? '.' : p.startsWith(found.path) ? p.slice(found.path.length).replace(/^[\\/]/, '') : p);
  const toggle = (p: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(p);
    else next.delete(p);
    setChosen(next);
  };

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div
        ref={dialog}
        className="modal skill-picker"
        role="dialog"
        aria-modal="true"
        aria-label={t.tools.pickTitle}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="drawer-head">
          <h2>{t.tools.pickTitle}</h2>
          <DialogClose onClick={onClose} />
        </header>
        <p className="muted small">{t.tools.pickHint(found.skills.length, found.path)}</p>
        <div className="skill-picker-tools">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t.tools.filterSkills}
            aria-label={t.tools.filterSkills}
          />
          <button className="link-button" onClick={() => setChosen(new Set([...chosen, ...selectable.map((s) => s.path)]))}>
            {t.tools.selectAll}
          </button>
          <button
            className="link-button"
            onClick={() => setChosen(new Set([...chosen].filter((p) => !selectable.some((s) => s.path === p))))}
          >
            {t.tools.selectNone}
          </button>
        </div>
        <ul className="skill-picker-list">
          {shown.map((s) => (
            <li key={s.path}>
              <label className={`skill-option ${s.added ? 'added' : ''}`}>
                <input
                  type="checkbox"
                  disabled={s.added}
                  checked={s.added || chosen.has(s.path)}
                  onChange={(e) => toggle(s.path, e.target.checked)}
                />
                <span className="skill-option-text">
                  <span className="skill-option-head">
                    <strong>{s.name}</strong>
                    <code>{rel(s.path)}</code>
                    {s.added && <span className="badge">{t.tools.alreadyAdded}</span>}
                  </span>
                  {s.description && <span className="skill-option-description">{s.description}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <footer className="button-row end">
          <button className="ghost" onClick={onClose}>
            {t.common.cancel}
          </button>
          <button
            className="primary"
            disabled={!chosen.size || saving}
            onClick={async () => {
              setSaving(true);
              await onAdd(found.skills.filter((s) => chosen.has(s.path)).map((s) => s.path));
              setSaving(false);
            }}
          >
            {t.tools.addSelected(chosen.size)}
          </button>
        </footer>
      </div>
    </div>
  );
}

function MemorySection({
  lib,
  customHarnesses,
  change,
}: {
  lib: ToolLibraryView;
  customHarnesses: readonly CustomAcpHarnessView[];
  change: Change;
}) {
  const t = useT();
  const scopes = useMemo(() => memoryScopeChoices(customHarnesses), [customHarnesses]);
  const [memory, setMemory] = useState<Partial<Record<MemoryScope, string>>>(() => ({ ...lib.memory }));
  const [scope, setScope] = useState<MemoryScope>('all');
  const [saved, setSaved] = useState(false);
  const prevLibMemory = useRef(lib.memory);
  useEffect(() => {
    const prev = prevLibMemory.current;
    prevLibMemory.current = lib.memory;
    setMemory((cur) => {
      const next: Partial<Record<MemoryScope, string>> = {};
      for (const s of scopes) {
        const wasDirty = (cur[s] ?? '') !== (prev[s] ?? '');
        next[s] = wasDirty ? (cur[s] ?? '') : (lib.memory[s] ?? '');
      }
      return next;
    });
  }, [lib.memory, scopes]);
  const activeScope: MemoryScope = scopes.includes(scope) ? scope : 'all';
  const max = TOOL_LIMITS.maxMemoryChars;
  const scopeName = (s: MemoryScope) => (s === 'all' ? t.tools.allMembers : providerLabel(s, customHarnesses));
  const changed = scopes.filter((s) => (memory[s] ?? '') !== (lib.memory[s] ?? ''));
  const currentText = memory[activeScope] ?? '';

  return (
    <LibraryCategory item="memory" title={t.tools.memory} hint={t.tools.categories.memory}>
      <p className="muted small">{t.tools.memoryHint}</p>
      <div
        className="cli-picker-wrap memory-scopes-wrap"
        style={activeScope === 'all' ? undefined : { ['--accent' as string]: providerColor(activeScope) }}
      >
        <span className={`cli-picker-dot${activeScope === 'all' ? ' all' : ''}`} aria-hidden="true" />
        <select
          className="cli-picker memory-scopes"
          aria-label={t.tools.memory}
          value={activeScope}
          onChange={(e) => setScope(e.target.value as MemoryScope)}
        >
          {scopes.map((s) => (
            <option key={s} value={s}>
              {(memory[s] ?? '').trim() ? `${scopeName(s)} •` : scopeName(s)}
            </option>
          ))}
        </select>
      </div>
      <textarea
        className="memory-input"
        value={currentText}
        rows={6}
        maxLength={max}
        aria-label={t.tools.memoryFor(scopeName(activeScope))}
        placeholder={t.tools.memoryPlaceholder}
        onChange={(e) => {
          setMemory({ ...memory, [activeScope]: e.target.value });
          setSaved(false);
        }}
      />
      <div className="button-row">
        <span className="muted small">{saved && !changed.length ? t.tools.saved : t.tools.chars(currentText.length, max)}</span>
        <button
          className="primary"
          disabled={!changed.length}
          onClick={async () =>
            setSaved(await change(() => api.updateTools({ memory: Object.fromEntries(changed.map((s) => [s, memory[s] ?? ''])) })))
          }
        >
          {t.common.save}
        </button>
      </div>
    </LibraryCategory>
  );
}

/** One independently saved section of the defaults copied into new chats and automations. */
function ChecksDefaultSection({
  part,
  defaults,
  env,
}: {
  part: 'hooks' | 'checks';
  defaults?: CheckList;
  env: ReturnType<typeof useChecksEnvironment>;
}) {
  const t = useT();
  const hooksOnly = part === 'hooks';
  const sectionOf = (list: CheckList = {}): CheckList => {
    const { hooks, ...checks } = list;
    return hooksOnly ? { hooks } : checks;
  };
  const [saved, setSaved] = useState(() => sectionOf(defaults));
  const [draft, setDraft] = useState<CheckList | undefined>(saved);
  const [opened, setOpened] = useState(0);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const changed = !sameChecks(draft, saved);
  const problem = checkProblems(draft, t.checks)[0];
  const edit = (next: CheckList | undefined) => {
    setDraft(next);
    setDone(false);
    setError('');
  };
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const patch = hooksOnly
        ? { hooks: draft?.hooks ?? [] }
        : {
            protectedPaths: draft?.protectedPaths ?? [],
            commitPattern: draft?.commitPattern ?? '',
            commands: draft?.commands ?? [],
            previewApp: Boolean(draft?.previewApp),
            autoFix: Boolean(draft?.autoFix),
          };
      const kept = sectionOf(await api.updateCheckDefaults(patch));
      setSaved(kept);
      setDraft(kept);
      setOpened((n) => n + 1);
      setDone(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const title = hooksOnly ? t.checks.hooks : t.tools.checksDefault;
  return (
    <LibraryCategory item={part} title={title} hint={t.tools.categories[part]}>
      <p className="muted small">{hooksOnly ? t.tools.hooksDefaultHint : t.tools.checksDefaultHint}</p>
      <fieldset className="team-fieldset" disabled={busy} aria-label={title}>
        {hooksOnly ? (
          <HooksEditor key={opened} value={saved.hooks} env={env} onChange={(hooks) => edit({ hooks: hooksFromRows(hooks) })} />
        ) : (
          <ChecksEditor key={opened} value={draft} onChange={edit} env={env} variant="defaults" />
        )}
      </fieldset>
      {(problem || error) && <p className="error-line">{problem || error}</p>}
      <div className="button-row">
        <span className="muted small" role="status">
          {done && !changed ? t.tools.saved : ''}
        </span>
        <button className="primary" disabled={busy || !changed || Boolean(problem)} onClick={() => void save()}>
          {t.common.save}
        </button>
      </div>
    </LibraryCategory>
  );
}

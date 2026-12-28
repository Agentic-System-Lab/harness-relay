import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  CustomAcpHarnessView,
  Provider,
  RecommendedApplyMode,
  RecommendedToolView,
  RecommendationsView,
  ScenarioKitId,
  ToolLibraryView,
} from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { RECOMMENDED_TOOLS_ANCHOR, hashFor, itemHref, openAnchor, peekPendingAnchor, takePendingAnchor, type AppsItem } from '../route';
import { scrollInContainer, prefersReducedMotion } from '../scroll';
import { toolProviderChoices } from '../tools';
import { readKitsCollapsed, shouldAutoExpandKits, writeKitsCollapsed } from '../tour';
import { MailIcon } from './icons';
import { AppSignIn } from './McpSignIn';
import { Loading } from './Loading';
import { SkillPreviewDialog, type SkillPreviewTarget } from './SkillPreviewDialog';
import { ProviderPicks } from './ToolsSettings';

/**
 * Curated scenario tool kits in Settings → Tools (`#recommended-tools`):
 * lets AI-native users pick workflow scenarios, one-click apply vetted offline skills,
 * official remote HTTPS MCP servers, and built-in apps (defaulting to on-demand so
 * unrelated chats pay zero token overhead), and customize or disable individual items.
 */
export function RecommendedTools({
  lib,
  customHarnesses = [],
  onLibraryChanged,
  autoExpand,
  onboarding,
  onCompleteOnboarding,
  onSuggest,
  selectedKitRequest,
}: {
  lib: ToolLibraryView | null;
  customHarnesses?: readonly CustomAcpHarnessView[];
  onLibraryChanged: (next: ToolLibraryView) => void;
  /** Auto-expand when visiting Settings → Tools directly with zero applied tools (unless collapsed by the user). */
  autoExpand?: boolean;
  onboarding?: boolean;
  onCompleteOnboarding?: () => void;
  onSuggest?: () => void;
  /** Selects a specific scenario kit when navigated here from Settings search. */
  selectedKitRequest?: { kit: ScenarioKitId; key: number };
}) {
  const t = useT();
  const r = t.tools.recommendations;
  const allProviders = useMemo(() => toolProviderChoices(customHarnesses), [customHarnesses]);
  const kitSelectId = useId();
  const kitPanelTitleId = useId();
  const [view, setView] = useState<RecommendationsView | null>(null);
  const [selectedKit, setSelectedKit] = useState<ScenarioKitId>('engineering');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewTarget, setPreviewTarget] = useState<SkillPreviewTarget | null>(null);
  // Keep the onboarding "Start asking" banner visible while the user finishes applying kits on this visit.
  const [showOnboardingBanner, setShowOnboardingBanner] = useState(Boolean(onboarding));
  useEffect(() => {
    if (onboarding) setShowOnboardingBanner(true);
  }, [onboarding]);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const userToggleRef = useRef(false);
  const autoExpandedRef = useRef(false);
  const requestedKit = selectedKitRequest?.kit;
  const requestedKitKey = selectedKitRequest?.key;
  useEffect(() => {
    if (!requestedKit || requestedKitKey === undefined) return;
    setSelectedKit(requestedKit);
    setNotice('');
  }, [requestedKit, requestedKitKey]);
  const aliveRef = useRef(true);
  const reqIdRef = useRef(0);
  const selfLibRef = useRef<ToolLibraryView | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    const id = ++reqIdRef.current;
    try {
      const next = await api.toolRecommendations();
      if (aliveRef.current && reqIdRef.current === id) setView(next);
    } catch (e) {
      if (aliveRef.current && reqIdRef.current === id) setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (lib && lib === selfLibRef.current) {
      selfLibRef.current = null;
      return;
    }
    void reload();
  }, [reload, lib]);

  // If navigated here from the guided tour, creation prompt, or a shortcut link, expand automatically once mounted.
  useEffect(() => {
    if (peekPendingAnchor() !== RECOMMENDED_TOOLS_ANCHOR) return;
    const opened = openAnchor(RECOMMENDED_TOOLS_ANCHOR);
    if (opened) {
      takePendingAnchor(RECOMMENDED_TOOLS_ANCHOR);
      scrollInContainer(opened, { block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }, []);

  // Auto-expand on direct Settings → Tools visits when nothing is applied yet (unless the user collapsed it).
  useEffect(() => {
    if (!autoExpand || !view || autoExpandedRef.current) return;
    autoExpandedRef.current = true;
    const applied = view.items.filter((i) => i.status === 'on-demand' || i.status === 'always').length;
    if (shouldAutoExpandKits(applied, readKitsCollapsed()) && detailsRef.current && !detailsRef.current.open) {
      detailsRef.current.open = true;
    }
  }, [autoExpand, view]);

  const itemById = useMemo(() => new Map((view?.items ?? []).map((item) => [item.id, item])), [view]);
  const activeKit = view?.kits.find((k) => k.id === selectedKit) ?? view?.kits[0];
  const activeItems = useMemo(
    () => (activeKit ? activeKit.items.map((id) => itemById.get(id)).filter((x): x is RecommendedToolView => Boolean(x)) : []),
    [activeKit, itemById],
  );

  const runApply = async (itemIds: string[], mode: RecommendedApplyMode, key: string) => {
    if (!itemIds.length) return;
    setBusyId(key);
    setError('');
    setNotice('');
    try {
      const res = await api.applyRecommendations({ itemIds, mode });
      if (!aliveRef.current) return;
      reqIdRef.current++;
      selfLibRef.current = res.library;
      setView(res.recommendations);
      onLibraryChanged(res.library);
      const summary = r.resultSummary(res.applied.length, res.needsSignIn.length, res.needsConnection.length);
      if (summary) setNotice(summary);
      if (res.applied.length > 0) onCompleteOnboarding?.();
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const runDisable = async (itemIdValue: string, disabled: boolean) => {
    setBusyId(`disable:${itemIdValue}`);
    setError('');
    setNotice('');
    try {
      const res = await api.disableRecommendation({ itemId: itemIdValue, disabled });
      if (!aliveRef.current) return;
      reqIdRef.current++;
      selfLibRef.current = res.library;
      setView(res.recommendations);
      onLibraryChanged(res.library);
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const runRemove = async (itemIds: string[], key: string, announce = false) => {
    if (!itemIds.length) return;
    setBusyId(key);
    setError('');
    setNotice('');
    try {
      const res = await api.removeRecommendations(itemIds);
      if (!aliveRef.current) return;
      reqIdRef.current++;
      selfLibRef.current = res.library;
      setView(res.recommendations);
      onLibraryChanged(res.library);
      if (announce) setNotice(r.removedSummary(itemIds.length));
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const runInstallCli = async (item: RecommendedToolView, displayName: string) => {
    setBusyId(`cli-install:${item.id}`);
    setError('');
    setNotice('');
    try {
      const res = await api.installRecommendedCli(item.id);
      if (!aliveRef.current) return;
      reqIdRef.current++;
      setView(res.recommendations);
      setNotice(r.cliInstalledNotice(displayName, res.installed.version));
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const runRemoveCli = async (item: RecommendedToolView, displayName: string) => {
    setBusyId(`cli-remove:${item.id}`);
    setError('');
    setNotice('');
    try {
      const res = await api.removeRecommendedCli(item.id);
      if (!aliveRef.current) return;
      reqIdRef.current++;
      setView(res.recommendations);
      setNotice(r.cliRemovedNotice(displayName));
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const itemCopy = (item: RecommendedToolView) => {
    const map = r.items as Record<string, { name: string; description: string } | undefined>;
    return map[item.id] ?? { name: item.slug, description: '' };
  };

  const trustLabel = (item: RecommendedToolView): string => {
    if (item.kind === 'skill') {
      return item.source ? r.trust.offlineSkillAdapted(item.source.repo, item.source.license) : r.trust.offlineSkill;
    }
    if (item.kind === 'relay') return r.trust.localTool;
    if (item.kind === 'cli') {
      return item.sandboxNote === 'sandbox-ok'
        ? r.trust.officialCliSandboxOk(item.officialBy ?? '')
        : r.trust.officialCliDevice(item.officialBy ?? '');
    }
    return item.auth === 'oauth' ? r.trust.oauthHttps(item.officialBy ?? '') : r.trust.readOnlyHttps(item.officialBy ?? '');
  };

  // Items in the active kit ready to apply, switch modes, or remove in one click.
  const kitApplicable = activeItems.filter((item) => item.status === 'not-applied');
  const kitSwitchableOnDemand = activeItems.filter((item) => item.status === 'not-applied' || item.status === 'always');
  const kitSwitchableAlways = activeItems.filter((item) => item.status === 'not-applied' || item.status === 'on-demand');
  const kitRemovable = activeItems.filter(
    (item) => item.status === 'on-demand' || item.status === 'always' || item.status === 'needs-signin',
  );

  const activeApplicableItems = activeItems.filter((item) => item.kind !== 'cli');
  const activeAppliedCount = activeApplicableItems.filter((item) => item.status === 'on-demand' || item.status === 'always').length;
  const activeCliItems = activeItems.filter((item) => item.kind === 'cli');
  const activeInstalledCliCount = activeCliItems.filter((item) => item.status === 'installed').length;

  const totalApplied = useMemo(
    () => (view ? view.items.filter((i) => i.status === 'on-demand' || i.status === 'always').length : 0),
    [view],
  );
  const summaryMeta = view ? r.summaryMeta(view.kits.length, totalApplied) : '';

  const setItemProviders = async (item: RecommendedToolView, providers: Provider[]) => {
    if (!lib) return;
    setBusyId(`access:${item.id}`);
    setError('');
    setNotice('');
    try {
      let updated: ToolLibraryView | undefined;
      if (item.kind === 'skill' && item.skillPath) {
        updated = await api.updateTools({
          skills: lib.skills.map((s) =>
            s.path === item.skillPath
              ? { path: s.path, providers, ...(providers.length ? {} : { onDemand: true }) }
              : { path: s.path, providers: s.providers, ...(s.onDemand ? { onDemand: true } : {}) },
          ),
        });
      } else if (item.kind === 'mcp' && item.serverName) {
        const server = lib.mcpServers.find((s) => s.name === item.serverName);
        if (server) {
          updated = await api.saveMcpServer(server.name, {
            transport: server.transport,
            ...(server.transport === 'http'
              ? { url: server.url, headers: server.headers.map((h) => ({ name: h.name })) }
              : { command: server.command, args: server.args, env: server.env.map((e) => ({ name: e.name })) }),
            providers,
            ...(providers.length ? {} : { onDemand: true }),
            previousName: server.name,
          });
        }
      } else if (item.kind === 'relay' && item.group) {
        updated = await api.updateTools({
          relayTools: { [item.group]: providers },
          ...(providers.length ? {} : { relayToolsOnDemand: { [item.group]: true } }),
        });
      }
      if (!aliveRef.current || !updated) return;
      reqIdRef.current++;
      selfLibRef.current = updated;
      onLibraryChanged(updated);
      await reload();
    } catch (e) {
      if (aliveRef.current) setError((e as Error).message);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  return (
    <details
      ref={detailsRef}
      className="card library-category recommended-tools"
      id={RECOMMENDED_TOOLS_ANCHOR}
      onToggle={(e) => {
        if (!userToggleRef.current) return;
        userToggleRef.current = false;
        writeKitsCollapsed(!e.currentTarget.open);
      }}
    >
      <summary
        onClick={() => {
          userToggleRef.current = true;
        }}
      >
        <h3 className="recommended-tools-title">
          <span>{r.title}</span>
          {summaryMeta && <span className="recommended-tools-meta">{summaryMeta}</span>}
        </h3>
      </summary>
      <div className="library-category-body recommended-tools-body">
        {showOnboardingBanner && (
          <div className="recommended-onboarding" role="region" aria-label={r.onboarding.startAsking}>
            <p className="small">{totalApplied > 0 ? r.onboarding.kitsAppliedHint(totalApplied) : r.onboarding.kitsHint}</p>
            <a
              className={totalApplied > 0 ? 'primary small-button rec-link-button' : 'ghost small-button rec-link-button'}
              href={hashFor({ page: 'new' })}
              onClick={onCompleteOnboarding}
            >
              {totalApplied > 0 ? r.onboarding.startAsking : r.onboarding.skipAsking}
            </a>
          </div>
        )}
        <div className="recommended-head">
          <p className="muted small">{r.hint}</p>
          <p className="muted small recommended-safety">{r.safetyNote}</p>
          {onSuggest && (
            <div className="recommended-suggest">
              <span className="muted small">{r.suggestPrompt}</span>
              <button type="button" className="ghost small-button rec-suggest-button" onClick={onSuggest}>
                <MailIcon size={14} />
                <span>{r.suggestButton}</span>
              </button>
            </div>
          )}
        </div>
        {error && (
          <p className="error-line" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="recommended-notice small" role="status">
            {notice}
          </p>
        )}
        {!view ? (
          <Loading />
        ) : (
          <>
            <div className="kit-picker">
              <label className="kit-picker-label small muted" htmlFor={kitSelectId}>
                {r.kitPickerLabel}
              </label>
              <select
                id={kitSelectId}
                className="kit-select"
                value={activeKit?.id ?? selectedKit}
                onChange={(e) => {
                  setSelectedKit(e.target.value as ScenarioKitId);
                  setNotice('');
                }}
              >
                {view.kits.map((kit) => (
                  <option key={kit.id} value={kit.id}>
                    {r.kits[kit.id].name}
                  </option>
                ))}
              </select>
            </div>
            {activeKit && (
              <div className="kit-panel" id={`kit-panel-${activeKit.id}`} role="region" aria-labelledby={kitPanelTitleId}>
                <div className="kit-panel-head">
                  <div className="kit-panel-copy">
                    <strong id={kitPanelTitleId}>{r.kits[activeKit.id].name}</strong>
                    <p className="muted small kit-panel-stats">
                      {r.appliedCount(activeAppliedCount, activeApplicableItems.length, activeInstalledCliCount, activeCliItems.length)}
                    </p>
                    <p className="muted small">{r.kits[activeKit.id].summary}</p>
                  </div>
                  <div className="kit-panel-actions">
                    {kitApplicable.length > 0 ? (
                      <button
                        type="button"
                        className="primary small-button"
                        disabled={busyId !== null}
                        onClick={() =>
                          void runApply(
                            kitApplicable.map((i) => i.id),
                            'on-demand',
                            `kit:${activeKit.id}:on-demand`,
                          )
                        }
                      >
                        {busyId === `kit:${activeKit.id}:on-demand` ? r.applying : r.applyKitOnDemand}
                      </button>
                    ) : (
                      <>
                        <span className="muted small">{r.kitAllReady}</span>
                        {kitSwitchableOnDemand.length > 0 && (
                          <button
                            type="button"
                            className="ghost small-button"
                            disabled={busyId !== null}
                            onClick={() =>
                              void runApply(
                                kitSwitchableOnDemand.map((i) => i.id),
                                'on-demand',
                                `kit:${activeKit.id}:on-demand`,
                              )
                            }
                          >
                            {busyId === `kit:${activeKit.id}:on-demand` ? r.applying : r.switchKitOnDemand}
                          </button>
                        )}
                      </>
                    )}
                    {kitSwitchableAlways.length > 0 && (
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={busyId !== null}
                        onClick={() =>
                          void runApply(
                            kitSwitchableAlways.map((i) => i.id),
                            'always',
                            `kit:${activeKit.id}:always`,
                          )
                        }
                      >
                        {busyId === `kit:${activeKit.id}:always` ? r.applying : r.applyKitAlways}
                      </button>
                    )}
                    {kitRemovable.length > 0 && (
                      <button
                        type="button"
                        className="ghost small-button"
                        disabled={busyId !== null}
                        onClick={() =>
                          void runRemove(
                            kitRemovable.map((i) => i.id),
                            `kit:${activeKit.id}:remove`,
                            true,
                          )
                        }
                      >
                        {busyId === `kit:${activeKit.id}:remove` ? r.removing : r.removeKitAll}
                      </button>
                    )}
                  </div>
                </div>
                <ul className="lib-list rec-list">
                  {activeItems.map((item) => {
                    const copy = itemCopy(item);
                    const server = item.serverName ? lib?.mcpServers.find((s) => s.name === item.serverName) : undefined;
                    const skillEntry = item.skillPath ? lib?.skills.find((s) => s.path === item.skillPath) : undefined;
                    const relayEntry = item.group ? lib?.relayTools.find((g) => g.group === item.group) : undefined;
                    const rawProviders =
                      item.kind === 'skill'
                        ? skillEntry?.providers
                        : item.kind === 'mcp'
                          ? server?.providers
                          : item.kind === 'relay'
                            ? relayEntry?.providers
                            : undefined;
                    const activeProviders = rawProviders ? allProviders.filter((p) => rawProviders.includes(p)) : undefined;
                    const showAccess =
                      activeProviders !== undefined && item.kind !== 'cli' && (item.status === 'always' || item.status === 'on-demand');
                    const rowBusy = busyId !== null;
                    return (
                      <li key={item.id} className={`lib-row rec-row rec-status-${item.status}`}>
                        <div className="lib-row-main">
                          <div className="rec-title-group">
                            <span className="lib-name">{copy.name}</span>
                            <div className="rec-badges">
                              <span className="badge rec-kind">{r.kind[item.kind]}</span>
                              <span className={`badge rec-status ${item.status}`}>{r.status[item.status]}</span>
                              {item.commandTemplate && <span className="badge rec-script-badge">{r.scriptBadge}</span>}
                              {item.cliManaged && <span className="badge rec-script-badge">{r.cliManagedBadge}</span>}
                            </div>
                          </div>
                          {copy.description && <span className="lib-description">{copy.description}</span>}
                          <span className="rec-trust muted small">
                            {trustLabel(item)}
                            {item.kind === 'cli' && item.cliVersion ? <> · v{item.cliVersion}</> : null}
                            {item.url ? (
                              <>
                                {' · '}
                                <code>{item.url}</code>
                              </>
                            ) : null}
                            {item.kind === 'cli' && item.installHint && item.status === 'not-installed' ? (
                              <>
                                {' · '}
                                {r.actions.installCommand} <code>{item.installHint}</code>
                              </>
                            ) : null}
                          </span>
                          {showAccess && (
                            <details className="sub library-access">
                              <summary>
                                {t.tools.givenTo} ·{' '}
                                {!activeProviders.length
                                  ? r.status['on-demand']
                                  : t.tools.defaultAccess(activeProviders.length, allProviders.length)}
                              </summary>
                              <fieldset className="sub-body app-access-controls" disabled={rowBusy} aria-label={t.tools.givenTo}>
                                <ProviderPicks
                                  value={activeProviders}
                                  choices={allProviders}
                                  customHarnesses={customHarnesses}
                                  label={`${copy.name}: ${t.tools.givenTo}`}
                                  onChange={(next) => void setItemProviders(item, next)}
                                />
                              </fieldset>
                            </details>
                          )}
                        </div>
                        <div className="rec-row-actions">
                          {item.kind === 'skill' && (
                            <button
                              type="button"
                              className="ghost small-button"
                              onClick={() => setPreviewTarget({ kind: 'recommended', itemId: item.id, title: copy.name })}
                            >
                              {r.actions.preview}
                            </button>
                          )}
                          {item.status === 'not-applied' && (
                            <>
                              <button
                                type="button"
                                className="primary small-button"
                                disabled={rowBusy}
                                onClick={() => void runApply([item.id], 'on-demand', `apply:${item.id}`)}
                              >
                                {busyId === `apply:${item.id}` ? r.applying : r.actions.applyOnDemand}
                              </button>
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={rowBusy}
                                onClick={() => void runApply([item.id], 'always', `always:${item.id}`)}
                              >
                                {r.actions.applyAlways}
                              </button>
                              <button
                                type="button"
                                className="link-button small-button"
                                disabled={rowBusy}
                                onClick={() => void runDisable(item.id, true)}
                              >
                                {r.actions.disable}
                              </button>
                            </>
                          )}
                          {item.status === 'on-demand' && (
                            <>
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={rowBusy}
                                onClick={() => void runApply([item.id], 'always', `always:${item.id}`)}
                              >
                                {r.actions.switchToAlways}
                              </button>
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={rowBusy}
                                onClick={() => void runRemove([item.id], `remove:${item.id}`)}
                              >
                                {r.actions.remove}
                              </button>
                              <button
                                type="button"
                                className="link-button small-button"
                                disabled={rowBusy}
                                onClick={() => void runDisable(item.id, true)}
                              >
                                {r.actions.disable}
                              </button>
                            </>
                          )}
                          {item.status === 'always' && (
                            <>
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={rowBusy}
                                onClick={() => void runApply([item.id], 'on-demand', `apply:${item.id}`)}
                              >
                                {r.actions.switchToOnDemand}
                              </button>
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={rowBusy}
                                onClick={() => void runRemove([item.id], `remove:${item.id}`)}
                              >
                                {r.actions.remove}
                              </button>
                              <button
                                type="button"
                                className="link-button small-button"
                                disabled={rowBusy}
                                onClick={() => void runDisable(item.id, true)}
                              >
                                {r.actions.disable}
                              </button>
                            </>
                          )}
                          {item.status === 'needs-signin' && item.app && (
                            <>
                              <AppSignIn
                                name={copy.name}
                                oauth={server?.oauth}
                                button={r.actions.signIn}
                                startRequest={() => api.startAppSignIn(item.app!)}
                                onDone={async () => {
                                  const updated = await api.tools();
                                  onLibraryChanged(updated);
                                  await reload();
                                }}
                                onSignOut={async () => {
                                  if (!server) return false;
                                  const updated = await api.signOutMcp(server.name);
                                  onLibraryChanged(updated);
                                  await reload();
                                  return true;
                                }}
                              />
                              <button
                                type="button"
                                className="ghost small-button"
                                disabled={rowBusy}
                                onClick={() => void runRemove([item.id], `remove:${item.id}`)}
                              >
                                {r.actions.remove}
                              </button>
                            </>
                          )}
                          {item.status === 'needs-connection' && item.group && (
                            <>
                              <a className="ghost small-button rec-link-button" href={itemHref(item.group as AppsItem)}>
                                {r.actions.connectInApps}
                              </a>
                              <button
                                type="button"
                                className="link-button small-button"
                                disabled={rowBusy}
                                onClick={() => void runDisable(item.id, true)}
                              >
                                {r.actions.disable}
                              </button>
                            </>
                          )}
                          {item.kind === 'cli' && (item.status === 'installed' || item.status === 'not-installed') && (
                            <>
                              {item.status === 'not-installed' && item.cliCanInstall && (
                                <button
                                  type="button"
                                  className="primary small-button"
                                  disabled={rowBusy}
                                  onClick={() => void runInstallCli(item, copy.name)}
                                >
                                  {busyId === `cli-install:${item.id}` ? r.actions.installingCli : r.actions.installCli}
                                </button>
                              )}
                              {item.status === 'installed' && item.cliManaged && (
                                <button
                                  type="button"
                                  className="ghost small-button"
                                  disabled={rowBusy}
                                  onClick={() => void runRemoveCli(item, copy.name)}
                                >
                                  {busyId === `cli-remove:${item.id}` ? r.actions.removingCli : r.actions.removeCli}
                                </button>
                              )}
                              {item.docsUrl && (
                                <a className="ghost small-button rec-link-button" href={item.docsUrl} target="_blank" rel="noreferrer">
                                  {r.actions.officialDocs}
                                </a>
                              )}
                              <button
                                type="button"
                                className="link-button small-button"
                                disabled={rowBusy}
                                onClick={() => void runDisable(item.id, true)}
                              >
                                {r.actions.disable}
                              </button>
                            </>
                          )}
                          {item.status === 'disabled' && (
                            <button
                              type="button"
                              className="ghost small-button"
                              disabled={rowBusy}
                              onClick={() => void runDisable(item.id, false)}
                            >
                              {r.actions.reEnable}
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
      {previewTarget && (
        <SkillPreviewDialog target={previewTarget} onClose={() => setPreviewTarget(null)} onLibraryChanged={onLibraryChanged} />
      )}
    </details>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { RecommendedApplyMode, RecommendedToolView, RecommendationsView, ScenarioKitId, ToolLibraryView } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { RECOMMENDED_TOOLS_ANCHOR, hashFor, itemHref, openAnchor, peekPendingAnchor, takePendingAnchor, type AppsItem } from '../route';
import { scrollInContainer, prefersReducedMotion } from '../scroll';
import { MailIcon } from './icons';
import { AppSignIn } from './McpSignIn';
import { Loading } from './Loading';
import { SkillPreviewDialog, type SkillPreviewTarget } from './SkillPreviewDialog';

/**
 * Curated scenario tool kits in Settings → Tools (`#recommended-tools`):
 * lets AI-native users pick workflow scenarios, one-click apply vetted offline skills,
 * official remote HTTPS MCP servers, and built-in apps (defaulting to on-demand so
 * unrelated chats pay zero token overhead), and customize or disable individual items.
 */
export function RecommendedTools({
  lib,
  onLibraryChanged,
  onboarding,
  onCompleteOnboarding,
  onSuggest,
  selectedKitRequest,
}: {
  lib: ToolLibraryView | null;
  onLibraryChanged: (next: ToolLibraryView) => void;
  onboarding?: boolean;
  onCompleteOnboarding?: () => void;
  onSuggest?: () => void;
  /** Selects and reveals a specific scenario kit tab when navigated here from Settings search. */
  selectedKitRequest?: { kit: ScenarioKitId; key: number };
}) {
  const t = useT();
  const r = t.tools.recommendations;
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
  useEffect(() => {
    if (!selectedKitRequest) return;
    setSelectedKit(selectedKitRequest.kit);
    setNotice('');
    const el = tabRefs.current[selectedKitRequest.kit];
    if (el) {
      scrollInContainer(el, {
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'nearest',
        inline: 'nearest',
        container: el.parentElement,
      });
    }
  }, [selectedKitRequest]);
  const aliveRef = useRef(true);
  const reqIdRef = useRef(0);
  const selfLibRef = useRef<ToolLibraryView | null>(null);
  const tabRefs = useRef<Partial<Record<ScenarioKitId, HTMLButtonElement | null>>>({});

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

  // If navigated here from the guided tour or a shortcut link, expand automatically once mounted.
  useEffect(() => {
    if (peekPendingAnchor() !== RECOMMENDED_TOOLS_ANCHOR) return;
    const opened = openAnchor(RECOMMENDED_TOOLS_ANCHOR);
    if (opened) {
      takePendingAnchor(RECOMMENDED_TOOLS_ANCHOR);
      scrollInContainer(opened, { block: 'start', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
    }
  }, []);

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

  const itemCopy = (item: RecommendedToolView) => {
    const map = r.items as Record<string, { name: string; description: string } | undefined>;
    return map[item.id] ?? { name: item.slug, description: '' };
  };

  const trustLabel = (item: RecommendedToolView): string => {
    if (item.kind === 'skill') {
      return item.source ? r.trust.offlineSkillAdapted(item.source.repo, item.source.license) : r.trust.offlineSkill;
    }
    if (item.kind === 'relay') return r.trust.localTool;
    return item.auth === 'oauth' ? r.trust.oauthHttps(item.officialBy ?? '') : r.trust.readOnlyHttps(item.officialBy ?? '');
  };

  // Items in the active kit ready to apply, switch modes, or remove in one click.
  const kitApplicable = activeItems.filter((item) => item.status === 'not-applied');
  const kitSwitchableOnDemand = activeItems.filter((item) => item.status === 'not-applied' || item.status === 'always');
  const kitSwitchableAlways = activeItems.filter((item) => item.status === 'not-applied' || item.status === 'on-demand');
  const kitRemovable = activeItems.filter(
    (item) => item.status === 'on-demand' || item.status === 'always' || item.status === 'needs-signin',
  );

  const totalApplied = useMemo(
    () => (view ? view.items.filter((i) => i.status === 'on-demand' || i.status === 'always').length : 0),
    [view],
  );
  const summaryMeta = view ? r.summaryMeta(view.kits.length, totalApplied) : '';

  return (
    <details className="card library-category recommended-tools" id={RECOMMENDED_TOOLS_ANCHOR}>
      <summary>
        <h4>
          <span>{r.title}</span>
          {summaryMeta && <span className="muted small">{summaryMeta}</span>}
        </h4>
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
            <div
              className="kit-tabs"
              role="tablist"
              aria-label={r.title}
              onWheel={(e) => {
                const el = e.currentTarget;
                if (el.scrollWidth <= el.clientWidth) return;
                if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
                const next = Math.max(0, Math.min(el.scrollWidth - el.clientWidth, el.scrollLeft + e.deltaY));
                if (next === el.scrollLeft) return;
                e.preventDefault();
                el.scrollLeft = next;
              }}
            >
              {view.kits.map((kit, idx) => {
                const items = kit.items.map((id) => itemById.get(id)).filter((x): x is RecommendedToolView => Boolean(x));
                const appliedCount = items.filter((i) => i.status === 'on-demand' || i.status === 'always').length;
                const selected = kit.id === activeKit?.id;
                const selectKit = (id: ScenarioKitId, focusTab = false) => {
                  setSelectedKit(id);
                  setNotice('');
                  const el = tabRefs.current[id];
                  if (el) {
                    if (focusTab) el.focus();
                    scrollInContainer(el, {
                      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                      block: 'nearest',
                      inline: 'nearest',
                      container: el.parentElement,
                    });
                  }
                };
                const moveTab = (nextIdx: number) => {
                  const target = view.kits[(nextIdx + view.kits.length) % view.kits.length];
                  if (!target) return;
                  selectKit(target.id, true);
                };
                return (
                  <button
                    key={kit.id}
                    ref={(el) => {
                      tabRefs.current[kit.id] = el;
                    }}
                    id={`kit-tab-${kit.id}`}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`kit-panel-${kit.id}`}
                    tabIndex={selected ? 0 : -1}
                    className={`kit-tab${selected ? ' on' : ''}`}
                    onClick={() => selectKit(kit.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        moveTab(idx + 1);
                      } else if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        moveTab(idx - 1);
                      } else if (e.key === 'Home') {
                        e.preventDefault();
                        moveTab(0);
                      } else if (e.key === 'End') {
                        e.preventDefault();
                        moveTab(view.kits.length - 1);
                      }
                    }}
                  >
                    <span className="kit-tab-name">{r.kits[kit.id].name}</span>
                    <span className="kit-tab-count">{r.appliedCount(appliedCount, items.length)}</span>
                  </button>
                );
              })}
            </div>
            {activeKit && (
              <div className="kit-panel" id={`kit-panel-${activeKit.id}`} role="tabpanel" aria-labelledby={`kit-tab-${activeKit.id}`}>
                <div className="kit-panel-head">
                  <div className="kit-panel-copy">
                    <strong>{r.kits[activeKit.id].name}</strong>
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
                    const rowBusy = busyId !== null;
                    return (
                      <li key={item.id} className={`lib-row rec-row rec-status-${item.status}`}>
                        <div className="lib-row-main">
                          <div className="rec-title-line">
                            <span className="lib-name">{copy.name}</span>
                            <span className="badge rec-kind">{r.kind[item.kind]}</span>
                            <span className={`badge rec-status ${item.status}`}>{r.status[item.status]}</span>
                          </div>
                          {copy.description && <span className="lib-description">{copy.description}</span>}
                          <span className="rec-trust muted small">
                            {trustLabel(item)}
                            {item.url ? (
                              <>
                                {' · '}
                                <code>{item.url}</code>
                              </>
                            ) : null}
                          </span>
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
            {onSuggest && (
              <div className="recommended-footer">
                <span className="muted small">{r.suggestPrompt}</span>
                <button type="button" className="ghost small-button rec-suggest-button" onClick={onSuggest}>
                  <MailIcon size={14} />
                  <span>{r.suggestButton}</span>
                </button>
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

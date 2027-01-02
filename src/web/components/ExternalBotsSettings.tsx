import { useCallback, useEffect, useRef, useState } from 'react';
import { EXTERNAL_BOT_LIMITS, normalizeExternalBotPublicOrigin, normalizeExternalBotWebhookUrl } from '../../shared/externalBots';
import type {
  ExternalBotApprovalPolicy,
  ExternalBotClientView,
  ExternalBotCreatedToken,
  ExternalBotMaxPermission,
  ExternalBotPreset,
  ExternalBotScope,
  ExternalBotsView,
} from '../../shared/types';
import { api } from '../api';
import { useI18n } from '../i18n';
import { sectionId } from '../route';
import { SITE_DOCS, siteDocUrl } from '../siteDocs';
import { Loading } from './Loading';
import { SectionTitle } from './SectionTitle';

type GuidePlatform = Exclude<ExternalBotPreset, 'custom'>;
const GUIDE_PLATFORMS: readonly GuidePlatform[] = ['claude-duet', 'grok-bot', 'openai-dot', 'meta-muse'];
const PLATFORM_GUIDE_DOCS: Record<GuidePlatform, keyof typeof SITE_DOCS> = {
  'claude-duet': 'externalBotClaudeDuet',
  'grok-bot': 'externalBotGrokBot',
  'openai-dot': 'externalBotOpenaiDot',
  'meta-muse': 'externalBotMetaMuse',
};

/**
 * Settings → Advanced → External bots (Remote MCP + OAuth 2.1 + Outbound Webhooks).
 * Shares the isolated public HTTPS tunnel with Inbound channels in the same card, and stays opt-in
 * and disabled by default so users who do not connect external cloud bots see zero UI clutter.
 */
export function ExternalBotsCard({ embedded = false, tunnelKey }: { embedded?: boolean; tunnelKey?: string }) {
  const { t, lang } = useI18n();
  const eb = t.externalBots;
  const [view, setView] = useState<ExternalBotsView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [toggleError, setToggleError] = useState('');
  const [saveFeedback, setSaveFeedback] = useState<{ kind: 'ok' | 'error'; text: string; seq: number } | null>(null);
  const [createError, setCreateError] = useState('');
  const [clientNote, setClientNote] = useState('');
  const [clientError, setClientError] = useState('');
  const saveSeqRef = useRef(0);
  const saveTimerRef = useRef<number | undefined>(undefined);

  // Editable settings form state
  const [publicOrigin, setPublicOrigin] = useState('');
  const [maxPermission, setMaxPermission] = useState<ExternalBotMaxPermission>('auto');
  const [approvals, setApprovals] = useState<ExternalBotApprovalPolicy>('ask');
  const [maxConcurrentRuns, setMaxConcurrentRuns] = useState<string>(String(EXTERNAL_BOT_LIMITS.defaultConcurrentRuns));
  const [defaultBudgetUsd, setDefaultBudgetUsd] = useState('');
  const [groupName, setGroupName] = useState<string>(EXTERNAL_BOT_LIMITS.defaultGroupName);
  const [quietWhenBrowserActive, setQuietWhenBrowserActive] = useState(true);

  // Create personal token form
  const [botName, setBotName] = useState('');
  const [botPreset, setBotPreset] = useState<ExternalBotPreset>('claude-duet');
  const [botScope, setBotScope] = useState<ExternalBotScope>('read');
  const [botWebhookUrl, setBotWebhookUrl] = useState('');
  const [created, setCreated] = useState<ExternalBotCreatedToken | null>(null);

  // Inline webhook editor per client
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const [editingWebhookUrl, setEditingWebhookUrl] = useState('');
  const [rotatedSecret, setRotatedSecret] = useState<{ clientId: string; secret: string } | null>(null);

  // Copy feedback
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const clearSaveFeedback = useCallback(() => {
    window.clearTimeout(saveTimerRef.current);
    setSaveFeedback(null);
  }, []);

  useEffect(() => () => window.clearTimeout(saveTimerRef.current), []);

  const syncForm = useCallback((v: ExternalBotsView) => {
    setPublicOrigin(v.settings.publicOrigin ?? '');
    setMaxPermission(v.settings.maxPermission);
    setApprovals(v.settings.approvals);
    setMaxConcurrentRuns(String(v.settings.maxConcurrentRuns));
    setDefaultBudgetUsd(v.settings.defaultBudgetUsd !== undefined ? String(v.settings.defaultBudgetUsd) : '');
    setGroupName(v.settings.groupName);
    setQuietWhenBrowserActive(v.settings.quietWhenBrowserActive);
  }, []);

  const refresh = useCallback(async () => {
    setLoadError('');
    try {
      const next = await api.externalBots();
      setView(next);
      syncForm(next);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, [syncForm]);

  useEffect(() => {
    void refresh();
  }, [refresh, tunnelKey]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1800);
    } catch {
      /* clipboard may be unavailable */
    }
  };

  const toggleEnabled = async (enabled: boolean) => {
    const prev = view;
    if (prev) setView({ ...prev, settings: { ...prev.settings, enabled } });
    setBusy(true);
    setToggleError('');
    clearSaveFeedback();
    try {
      const next = await api.updateExternalBots({ enabled });
      setView(next);
      syncForm(next);
    } catch (e) {
      if (prev) setView(prev);
      setToggleError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveSettings = async () => {
    clearSaveFeedback();
    const seq = ++saveSeqRef.current;
    const originCheck = normalizeExternalBotPublicOrigin(publicOrigin);
    if (originCheck.error) {
      setSaveFeedback({ kind: 'error', text: eb.publicOriginInvalid, seq });
      return;
    }
    const parsedConcurrent = Number(maxConcurrentRuns.trim());
    if (
      !maxConcurrentRuns.trim() ||
      !Number.isInteger(parsedConcurrent) ||
      parsedConcurrent < EXTERNAL_BOT_LIMITS.minConcurrentRuns ||
      parsedConcurrent > EXTERNAL_BOT_LIMITS.maxConcurrentRuns
    ) {
      setSaveFeedback({
        kind: 'error',
        text: eb.maxConcurrentRunsInvalid(EXTERNAL_BOT_LIMITS.minConcurrentRuns, EXTERNAL_BOT_LIMITS.maxConcurrentRuns),
        seq,
      });
      return;
    }
    const parsedBudget = defaultBudgetUsd.trim() ? Number(defaultBudgetUsd.trim()) : null;
    if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget <= 0 || parsedBudget > EXTERNAL_BOT_LIMITS.maxBudgetUsd)) {
      setSaveFeedback({ kind: 'error', text: eb.defaultBudgetInvalid(EXTERNAL_BOT_LIMITS.maxBudgetUsd), seq });
      return;
    }
    const enablingFull = maxPermission === 'full' && view?.settings.maxPermission !== 'full';
    if (enablingFull && !confirm(eb.confirmFullAccess)) {
      return;
    }
    setBusy(true);
    setSaving(true);
    try {
      const next = await api.updateExternalBots({
        publicOrigin: originCheck.value ?? null,
        maxPermission,
        approvals,
        ...(enablingFull ? { confirmFullAccess: true } : {}),
        maxConcurrentRuns: parsedConcurrent,
        defaultBudgetUsd: parsedBudget,
        groupName: groupName.trim() || EXTERNAL_BOT_LIMITS.defaultGroupName,
        quietWhenBrowserActive,
      });
      setView(next);
      syncForm(next);
      setSaveFeedback({ kind: 'ok', text: eb.saved, seq });
      saveTimerRef.current = window.setTimeout(() => {
        setSaveFeedback((cur) => (cur?.seq === seq ? null : cur));
      }, 4500);
    } catch (e) {
      setSaveFeedback({ kind: 'error', text: (e as Error).message, seq });
    } finally {
      setSaving(false);
      setBusy(false);
    }
  };

  const createToken = async () => {
    setCreateError('');
    if (!botName.trim()) {
      setCreateError(eb.botName);
      return;
    }
    const wh = normalizeExternalBotWebhookUrl(botWebhookUrl);
    if (wh.error) {
      setCreateError(eb.webhookUrlInvalid);
      return;
    }
    setBusy(true);
    try {
      const res = await api.createExternalBotToken({
        name: botName.trim(),
        preset: botPreset,
        scope: botScope,
        ...(wh.value ? { webhookUrl: wh.value } : {}),
      });
      setCreated(res);
      setBotName('');
      setBotWebhookUrl('');
      await refresh();
    } catch (e) {
      setCreateError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const saveClientWebhook = async (client: ExternalBotClientView) => {
    setClientError('');
    setClientNote('');
    const wh = normalizeExternalBotWebhookUrl(editingWebhookUrl);
    if (wh.error) {
      setClientError(eb.webhookUrlInvalid);
      return;
    }
    setBusy(true);
    try {
      const res = await api.updateExternalBotClient(client.id, { webhookUrl: wh.value ?? null });
      setEditingClientId(null);
      setEditingWebhookUrl('');
      if (res.webhookSecret) setRotatedSecret({ clientId: client.id, secret: res.webhookSecret });
      setClientNote(eb.saved);
      await refresh();
    } catch (e) {
      setClientError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const testWebhook = async (client: ExternalBotClientView) => {
    setBusy(true);
    setClientError('');
    setClientNote('');
    try {
      await api.testExternalBotWebhook(client.id);
      setClientNote(eb.testWebhookOk);
    } catch (e) {
      setClientError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const revokeClient = async (client: ExternalBotClientView) => {
    if (!confirm(eb.confirmRevoke(client.name))) return;
    setBusy(true);
    setClientError('');
    setClientNote('');
    try {
      await api.revokeExternalBotClient(client.id);
      if (created?.client.id === client.id) setCreated(null);
      if (rotatedSecret?.clientId === client.id) setRotatedSecret(null);
      await refresh();
    } catch (e) {
      setClientError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const when = (ms: number) => new Date(ms).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const Wrapper = embedded ? 'div' : 'section';

  return (
    <Wrapper className={embedded ? 'ext-access-part' : 'card'} id={sectionId('external-bots')}>
      <SectionTitle section="external-bots">{eb.title}</SectionTitle>
      <p className="muted small">{eb.hint}</p>

      {view === null ? (
        !loadError && <Loading />
      ) : (
        <div className="ext-bots-body">
          <div className="ext-bots-toggle-row">
            <label className="check-row">
              <input
                type="checkbox"
                checked={view.settings.enabled}
                disabled={busy}
                onChange={(e) => void toggleEnabled(e.target.checked)}
              />
              <span>{eb.enable}</span>
            </label>
          </div>
          {toggleError && (
            <p className="error-line ext-bots-inline-error" role="alert">
              {toggleError}
            </p>
          )}

          {!view.settings.enabled ? (
            <p className="muted small">{eb.disabledNote}</p>
          ) : (
            <>
              <div className="ext-bots-section">
                <h3 className="ext-bots-subhead">{eb.endpointTitle}</h3>
                {view.sharedTunnelUrl && !view.settings.publicOrigin ? (
                  <p className="small ext-bots-shared-status" role="status">
                    {eb.sharedTunnelActive(view.sharedTunnelUrl)}
                  </p>
                ) : !view.settings.publicOrigin ? (
                  <p className="muted small ext-bots-shared-hint">{eb.sharedTunnelInactive}</p>
                ) : null}
                <div className="ext-bots-copy-row">
                  <div className="ext-bots-copy-meta">
                    <span className="small muted">{eb.mcpUrl}</span>
                    <code className="ext-bots-code">{view.mcpUrl}</code>
                  </div>
                  <button type="button" className="ghost small-button" onClick={() => void copyText('mcp', view.mcpUrl)}>
                    {copiedKey === 'mcp' ? eb.copied : eb.copy}
                  </button>
                </div>
                <div className="ext-bots-copy-row">
                  <div className="ext-bots-copy-meta">
                    <span className="small muted">{eb.oauthUrl}</span>
                    <code className="ext-bots-code">{view.oauthMetadataUrl}</code>
                  </div>
                  <button type="button" className="ghost small-button" onClick={() => void copyText('oauth', view.oauthMetadataUrl)}>
                    {copiedKey === 'oauth' ? eb.copied : eb.copy}
                  </button>
                </div>

                <div className="ext-bots-field">
                  <label className="small" htmlFor="ext-bot-public-origin">
                    {eb.publicOrigin}
                  </label>
                  <input
                    id="ext-bot-public-origin"
                    type="url"
                    value={publicOrigin}
                    placeholder={eb.publicOriginPlaceholder}
                    disabled={busy}
                    onChange={(e) => {
                      setPublicOrigin(e.target.value);
                      clearSaveFeedback();
                    }}
                  />
                  <p className="muted small ext-bots-field-hint">
                    {eb.publicOriginHint}{' '}
                    <a href={siteDocUrl(lang, 'externalBotHttpsSetup')} target="_blank" rel="noreferrer">
                      {eb.publicOriginGuide}
                    </a>
                  </p>
                </div>
              </div>

              <div className="ext-bots-section">
                <h3 className="ext-bots-subhead">{eb.safetyTitle}</h3>
                <p className="muted small ext-bots-safety-note">{eb.safetyNote}</p>

                <div className="ext-bots-grid">
                  <label className="ext-bots-field">
                    <span className="small">{eb.maxPermission}</span>
                    <select
                      value={maxPermission}
                      disabled={busy}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (v === 'read-only' || v === 'edit' || v === 'auto' || v === 'full') {
                          setMaxPermission(v);
                          clearSaveFeedback();
                        }
                      }}
                    >
                      <option value="auto">{eb.permAuto}</option>
                      <option value="edit">{eb.permEdit}</option>
                      <option value="read-only">{eb.permReadOnly}</option>
                      <option value="full">{eb.permFull}</option>
                    </select>
                    {maxPermission === 'full' && <span className="small danger-text">{eb.permFullWarning}</span>}
                  </label>

                  {maxPermission !== 'full' && (
                    <label className="ext-bots-field">
                      <span className="small">{eb.approvals}</span>
                      <select
                        value={approvals}
                        disabled={busy}
                        onChange={(e) => {
                          setApprovals(e.target.value === 'deny' ? 'deny' : 'ask');
                          clearSaveFeedback();
                        }}
                      >
                        <option value="ask">{eb.approvalsAsk}</option>
                        <option value="deny">{eb.approvalsDeny}</option>
                      </select>
                      <span className="muted small">{eb.approvalsHint}</span>
                    </label>
                  )}

                  <label className="ext-bots-field">
                    <span className="small">{eb.maxConcurrentRuns}</span>
                    <input
                      type="number"
                      min={EXTERNAL_BOT_LIMITS.minConcurrentRuns}
                      max={EXTERNAL_BOT_LIMITS.maxConcurrentRuns}
                      value={maxConcurrentRuns}
                      disabled={busy}
                      onChange={(e) => {
                        setMaxConcurrentRuns(e.target.value);
                        clearSaveFeedback();
                      }}
                    />
                  </label>

                  <label className="ext-bots-field">
                    <span className="small">{eb.defaultBudgetUsd}</span>
                    <input
                      type="number"
                      min={0.1}
                      max={EXTERNAL_BOT_LIMITS.maxBudgetUsd}
                      step="0.5"
                      value={defaultBudgetUsd}
                      placeholder={eb.defaultBudgetPlaceholder}
                      disabled={busy}
                      onChange={(e) => {
                        setDefaultBudgetUsd(e.target.value);
                        clearSaveFeedback();
                      }}
                    />
                  </label>

                  <label className="ext-bots-field">
                    <span className="small">{eb.groupName}</span>
                    <input
                      type="text"
                      maxLength={EXTERNAL_BOT_LIMITS.maxGroupName}
                      value={groupName}
                      disabled={busy}
                      onChange={(e) => {
                        setGroupName(e.target.value);
                        clearSaveFeedback();
                      }}
                    />
                    <span className="muted small">{eb.groupNameHint}</span>
                  </label>
                </div>

                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={quietWhenBrowserActive}
                    disabled={busy}
                    onChange={(e) => {
                      setQuietWhenBrowserActive(e.target.checked);
                      clearSaveFeedback();
                    }}
                  />
                  <span>{eb.quietWhenBrowserActive}</span>
                </label>

                <div className="button-row ext-bots-save-row">
                  <button type="button" className="primary" disabled={busy} onClick={() => void saveSettings()}>
                    {saving ? eb.saving : eb.save}
                  </button>
                  {saveFeedback?.kind === 'ok' && (
                    <span key={saveFeedback.seq} className="ext-bots-save-ok small" role="status" aria-live="polite">
                      ✓ {saveFeedback.text}
                    </span>
                  )}
                </div>
                {saveFeedback?.kind === 'error' && (
                  <p className="error-line ext-bots-inline-error" role="alert">
                    {saveFeedback.text}
                  </p>
                )}
              </div>

              <div className="ext-bots-section">
                <h3 className="ext-bots-subhead">{eb.guideTitle}</h3>
                <p className="muted small ext-bots-guide-hint">{eb.guideHint}</p>
                <div className="ext-bots-guide-grid">
                  {GUIDE_PLATFORMS.map((p) => (
                    <a
                      key={p}
                      className="ext-bots-guide-card"
                      href={siteDocUrl(lang, PLATFORM_GUIDE_DOCS[p])}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <span className="ext-bots-guide-card-head">
                        <strong>{eb.presets[p]}</strong>
                        <span className="ext-bots-guide-arrow" aria-hidden="true">
                          ↗
                        </span>
                      </span>
                      <span className="muted small">{eb.guideSummaries[p]}</span>
                    </a>
                  ))}
                </div>
              </div>

              <div className="ext-bots-section">
                <h3 className="ext-bots-subhead">{eb.createTitle}</h3>
                <div className="ext-bots-grid">
                  <label className="ext-bots-field">
                    <span className="small">{eb.botName}</span>
                    <input
                      type="text"
                      maxLength={EXTERNAL_BOT_LIMITS.maxClientName}
                      value={botName}
                      placeholder={eb.botNamePlaceholder}
                      disabled={busy}
                      onChange={(e) => setBotName(e.target.value)}
                    />
                  </label>
                  <label className="ext-bots-field">
                    <span className="small">{eb.platform}</span>
                    <select value={botPreset} disabled={busy} onChange={(e) => setBotPreset(e.target.value as ExternalBotPreset)}>
                      {(['claude-duet', 'grok-bot', 'openai-dot', 'meta-muse', 'custom'] as const).map((p) => (
                        <option key={p} value={p}>
                          {eb.presets[p]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="ext-bots-field">
                    <span className="small">{eb.scope}</span>
                    <select value={botScope} disabled={busy} onChange={(e) => setBotScope(e.target.value === 'write' ? 'write' : 'read')}>
                      <option value="read">{eb.scopeRead}</option>
                      <option value="write">{eb.scopeWrite}</option>
                    </select>
                  </label>
                  <div className="ext-bots-field">
                    <label className="small" htmlFor="ext-bot-webhook-url">
                      {eb.webhookUrl}
                    </label>
                    <input
                      id="ext-bot-webhook-url"
                      type="url"
                      value={botWebhookUrl}
                      placeholder={eb.webhookUrlPlaceholder}
                      disabled={busy}
                      onChange={(e) => setBotWebhookUrl(e.target.value)}
                    />
                    <p className="muted small ext-bots-field-hint">
                      {eb.webhookUrlHint}{' '}
                      <a href={siteDocUrl(lang, 'externalBotWebhookSetup')} target="_blank" rel="noreferrer">
                        {eb.webhookUrlGuide}
                      </a>
                    </p>
                  </div>
                </div>
                <div className="button-row">
                  <button type="button" className="ghost" disabled={busy || !botName.trim()} onClick={() => void createToken()}>
                    {eb.createToken}
                  </button>
                </div>
                {createError && (
                  <p className="error-line ext-bots-inline-error" role="alert">
                    {createError}
                  </p>
                )}

                {created && (
                  <div className="ext-bots-secret-box" role="status">
                    <p className="small">{eb.createdNotice}</p>
                    <div className="ext-bots-copy-row">
                      <div className="ext-bots-copy-meta">
                        <span className="small muted">{eb.bearerToken}</span>
                        <code className="ext-bots-code">{created.token}</code>
                      </div>
                      <button type="button" className="ghost small-button" onClick={() => void copyText('created-token', created.token)}>
                        {copiedKey === 'created-token' ? eb.copied : eb.copy}
                      </button>
                    </div>
                    {created.webhookSecret && (
                      <div className="ext-bots-copy-row">
                        <div className="ext-bots-copy-meta">
                          <span className="small muted">{eb.webhookSecret}</span>
                          <code className="ext-bots-code">{created.webhookSecret}</code>
                        </div>
                        <button
                          type="button"
                          className="ghost small-button"
                          onClick={() => void copyText('created-wh', created.webhookSecret!)}
                        >
                          {copiedKey === 'created-wh' ? eb.copied : eb.copy}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div className="ext-bots-section">
                <div className="ext-bots-clients-head">
                  <h3 className="ext-bots-subhead">{eb.clientsTitle}</h3>
                  <span className="muted small">{eb.activeRuns(view.activeBotRuns)}</span>
                </div>
                {clientNote && (
                  <p className="ext-bots-save-ok small" role="status" aria-live="polite">
                    ✓ {clientNote}
                  </p>
                )}
                {clientError && (
                  <p className="error-line ext-bots-inline-error" role="alert">
                    {clientError}
                  </p>
                )}

                {view.clients.length === 0 ? (
                  <p className="muted small">{eb.emptyClients}</p>
                ) : (
                  <ul className="share-list">
                    {view.clients.map((client) => (
                      <li key={client.id} className="share-row ext-bots-client-row">
                        <div className="share-row-text">
                          <span className="share-row-title ext-bots-client-title">
                            <span>{client.name}</span>
                            <span className="ext-bots-pill">{eb.presets[client.preset]}</span>
                            <span className="ext-bots-pill">{eb.scopeLabel[client.scope]}</span>
                          </span>
                          <span className="muted small">
                            {eb.used(when(client.createdAt), client.lastUsedAt ? when(client.lastUsedAt) : undefined)}
                          </span>
                          {client.webhookUrl && (
                            <span className="muted small ext-bots-webhook-line">{eb.webhookSet(client.webhookUrl)}</span>
                          )}
                          {rotatedSecret?.clientId === client.id && (
                            <div className="ext-bots-copy-row">
                              <div className="ext-bots-copy-meta">
                                <span className="small muted">{eb.webhookSecret}</span>
                                <code className="ext-bots-code">{rotatedSecret.secret}</code>
                              </div>
                              <button
                                type="button"
                                className="ghost small-button"
                                onClick={() => void copyText(`rot-${client.id}`, rotatedSecret.secret)}
                              >
                                {copiedKey === `rot-${client.id}` ? eb.copied : eb.copy}
                              </button>
                            </div>
                          )}
                          {editingClientId === client.id && (
                            <div className="ext-bots-webhook-edit">
                              <input
                                type="url"
                                value={editingWebhookUrl}
                                placeholder={eb.webhookUrlPlaceholder}
                                disabled={busy}
                                onChange={(e) => setEditingWebhookUrl(e.target.value)}
                              />
                              <p className="muted small ext-bots-field-hint">
                                <a href={siteDocUrl(lang, 'externalBotWebhookSetup')} target="_blank" rel="noreferrer">
                                  {eb.webhookUrlGuide}
                                </a>
                              </p>
                              <div className="ext-bots-client-actions">
                                <button
                                  type="button"
                                  className="primary small-button"
                                  disabled={busy}
                                  onClick={() => void saveClientWebhook(client)}
                                >
                                  {eb.saveWebhook}
                                </button>
                                <button
                                  type="button"
                                  className="ghost small-button"
                                  disabled={busy}
                                  onClick={() => {
                                    setEditingClientId(null);
                                    setEditingWebhookUrl('');
                                  }}
                                >
                                  {eb.cancel}
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="ext-bots-client-actions">
                          {editingClientId !== client.id && (
                            <button
                              type="button"
                              className="ghost small-button"
                              disabled={busy}
                              onClick={() => {
                                setEditingClientId(client.id);
                                setEditingWebhookUrl(client.webhookUrl ?? '');
                              }}
                            >
                              {eb.editWebhook}
                            </button>
                          )}
                          {client.webhookUrl && (
                            <button type="button" className="ghost small-button" disabled={busy} onClick={() => void testWebhook(client)}>
                              {eb.testWebhook}
                            </button>
                          )}
                          <button
                            type="button"
                            className="ghost small-button danger"
                            disabled={busy}
                            onClick={() => void revokeClient(client)}
                          >
                            {eb.revoke}
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {loadError && (
        <p className="error-line" role="alert">
          {loadError}
        </p>
      )}
    </Wrapper>
  );
}

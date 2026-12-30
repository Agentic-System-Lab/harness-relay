import { useCallback, useEffect, useState } from 'react';
import { INBOUND_CHANNEL_KINDS, type ConversationSummary, type InboundChannel, type InboundChannelKind } from '../../shared/types';
import { api } from '../api';
import { useT } from '../i18n';
import { hashFor, sectionId } from '../route';
import { relativeTime } from '../util';
import { SectionTitle } from './SectionTitle';

/**
 * Settings → Advanced → Inbound channels (`#/settings/channels`):
 * Token-authenticated external webhooks that turn external messages, form submissions, or payment
 * events into untrusted `<event>` data inside a conversation.
 */
export function ChannelsCard({ onConversationsChanged }: { onConversationsChanged?: () => void }) {
  const t = useT();
  const c = t.workspaceOps.channels;
  const [channels, setChannels] = useState<InboundChannel[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<InboundChannelKind>('webhook');
  const [eventFilter, setEventFilter] = useState('');
  const [targetConvId, setTargetConvId] = useState('');
  const [promptTemplate, setPromptTemplate] = useState('');
  const [newToken, setNewToken] = useState<{ channelId: string; channelName: string; token: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [lastTestConvId, setLastTestConvId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const reload = useCallback(async () => {
    try {
      const [chRes, convRes] = await Promise.all([api.channels(), api.listConversations()]);
      setChannels(chRes.channels);
      setConversations(convRes.slice(0, 80));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(''), 1800);
    } catch {
      /* clipboard denied */
    }
  };

  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError('');
    setStatusNote('');
    try {
      const res = await api.createChannel({
        kind,
        name: name.trim(),
        eventFilter: eventFilter.trim(),
        promptTemplate: promptTemplate.trim(),
        ...(targetConvId ? { targetConversationId: targetConvId } : {}),
      });
      setNewToken({ channelId: res.channel.id, channelName: res.channel.name, token: res.token });
      setName('');
      setEventFilter('');
      setPromptTemplate('');
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (ch: InboundChannel) => {
    setBusy(true);
    setError('');
    try {
      await api.updateChannel(ch.id, { enabled: !ch.enabled });
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const remove = async (ch: InboundChannel) => {
    setBusy(true);
    setError('');
    try {
      await api.deleteChannel(ch.id);
      if (newToken?.channelId === ch.id) setNewToken(null);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async (ch: InboundChannel) => {
    setBusy(true);
    setError('');
    setStatusNote('');
    try {
      const res = await api.testChannel(ch.id);
      setLastTestConvId(res.conversationId);
      setStatusNote(c.testSent(ch.name));
      onConversationsChanged?.();
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const endpointOf = (id: string) => `${location.origin}/api/channels/${encodeURIComponent(id)}/ingest`;

  return (
    <section className="card" id={sectionId('channels')} aria-label={c.title}>
      <SectionTitle section="channels">{c.title}</SectionTitle>
      <p className="muted small">{c.hint}</p>
      {error && (
        <p className="error-line" role="alert">
          {error}
        </p>
      )}
      {statusNote && (
        <p className="small ops-status-line" role="status">
          {statusNote}{' '}
          {lastTestConvId && (
            <a href={hashFor({ page: 'chat', id: lastTestConvId })} className="ops-inline-link">
              {c.openTargetChat}
            </a>
          )}
        </p>
      )}

      {newToken && (
        <div className="ops-token-box" role="status">
          <p className="small">
            <strong>{c.tokenCreatedTitle(newToken.channelName)}</strong> — {c.tokenOnceHint}
          </p>
          <div className="ops-code-line">
            <code>{endpointOf(newToken.channelId)}</code>
          </div>
          <div className="ops-code-line">
            <code>{newToken.token}</code>
          </div>
          <div className="button-row">
            <button type="button" className="ghost small-button" onClick={() => void copyText('url', endpointOf(newToken.channelId))}>
              {copiedKey === 'url' ? c.copied : c.copyUrl}
            </button>
            <button type="button" className="ghost small-button" onClick={() => void copyText('token', newToken.token)}>
              {copiedKey === 'token' ? c.copied : c.copyToken}
            </button>
            <button
              type="button"
              className="ghost small-button"
              onClick={() =>
                void copyText(
                  'curl',
                  `curl -X POST "${endpointOf(newToken.channelId)}" -H "Content-Type: application/json" -H "Authorization: Bearer ${newToken.token}" -d '{"type":"message","summary":"Hello from webhook"}'`,
                )
              }
            >
              {copiedKey === 'curl' ? c.copied : c.copyCurl}
            </button>
            <button type="button" className="ghost small-button" onClick={() => setNewToken(null)}>
              {t.common.close}
            </button>
          </div>
        </div>
      )}

      <form
        className="ops-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <div className="ops-form-grid">
          <label className="ops-field">
            <span className="small muted">{c.nameLabel}</span>
            <input type="text" value={name} onChange={(e) => setName(e.target.value)} placeholder={c.namePlaceholder} disabled={busy} />
          </label>
          <label className="ops-field">
            <span className="small muted">{c.kindLabel}</span>
            <select value={kind} onChange={(e) => setKind(e.target.value as InboundChannelKind)} disabled={busy}>
              {INBOUND_CHANNEL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {c.kinds[k]}
                </option>
              ))}
            </select>
          </label>
          <label className="ops-field">
            <span className="small muted">{c.targetLabel}</span>
            <select value={targetConvId} onChange={(e) => setTargetConvId(e.target.value)} disabled={busy}>
              <option value="">{c.targetNewChat}</option>
              {conversations.map((conv) => (
                <option key={conv.id} value={conv.id}>
                  {conv.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="ops-form-grid ops-form-grid-2">
          <label className="ops-field">
            <span className="small muted">{c.filterLabel}</span>
            <input
              type="text"
              value={eventFilter}
              onChange={(e) => setEventFilter(e.target.value)}
              placeholder={c.filterPlaceholder}
              disabled={busy}
            />
          </label>
          <label className="ops-field">
            <span className="small muted">{c.promptLabel}</span>
            <input
              type="text"
              value={promptTemplate}
              onChange={(e) => setPromptTemplate(e.target.value)}
              placeholder={c.promptPlaceholder}
              disabled={busy}
            />
          </label>
        </div>
        <div className="button-row">
          <button type="submit" className="primary small-button" disabled={busy || !name.trim()}>
            {c.createButton}
          </button>
        </div>
      </form>

      {channels.length === 0 ? (
        <p className="muted small">{c.empty}</p>
      ) : (
        <ul className="ops-list">
          {channels.map((ch) => (
            <li key={ch.id} className={`ops-list-item${ch.enabled ? '' : ' is-muted'}`}>
              <div className="ops-list-main">
                <div className="ops-list-head">
                  <strong>{ch.name}</strong>
                  <span className="ops-badge">{c.kinds[ch.kind]}</span>
                  <span className="muted small">{c.eventCount(ch.eventCount)}</span>
                  {ch.lastEventAt && <span className="muted small">· {relativeTime(ch.lastEventAt, t)}</span>}
                </div>
                <div className="muted small ops-endpoint-text">
                  <code>POST /api/channels/{ch.id}/ingest</code>
                  {ch.eventFilter && <span> · {c.filterSummary(ch.eventFilter)}</span>}
                </div>
              </div>
              <div className="button-row">
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void sendTest(ch)}>
                  {c.testButton}
                </button>
                <button type="button" className="ghost small-button" disabled={busy} onClick={() => void toggle(ch)}>
                  {ch.enabled ? c.disable : c.enable}
                </button>
                <button type="button" className="ghost small-button danger" disabled={busy} onClick={() => void remove(ch)}>
                  {t.common.remove}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

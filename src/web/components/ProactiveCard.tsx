import { useRef, useState } from 'react';
import { PROVIDER_LABEL, type ProactiveFeedbackType, type ProactiveItem } from '../../shared/types';
import { useT } from '../i18n';
import { hashFor } from '../route';
import { relativeTime } from '../util';

interface Props {
  item: ProactiveItem;
  busy: boolean;
  onDelegate: (id: string) => void;
  onFeedback: (id: string, event: ProactiveFeedbackType, dwellMs?: number) => void;
  onOpened: () => void;
}

/**
 * Renders one Labs Proactive suggestion inside the Inbox dialog (`InboxDialog.tsx`):
 * - `content`: ready-to-paste deliverable with Copy, Dismiss, and Not helpful.
 * - `delegate`: shows live-capability route preview (provider/auto-team + read-only/worktree)
 *   with one-click Run now, Copy prompt, Dismiss, and Not helpful.
 */
export function ProactiveCard({ item, busy, onDelegate, onFeedback, onOpened }: Props) {
  const t = useT();
  const p = t.labs.proactive;
  const shownAt = useRef(Date.now());
  const [copied, setCopied] = useState(false);

  const dwell = () => Math.max(0, Date.now() - shownAt.current);

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* ignore clipboard refusal */
    }
    setCopied(true);
    onFeedback(item.id, 'copy', dwell());
    setTimeout(() => setCopied(false), 1800);
  };

  const dismiss = () => {
    const ms = dwell();
    onFeedback(item.id, ms < 2500 ? 'quick_dismiss' : 'dismiss', ms);
  };

  const routeLabel = item.route
    ? `${item.route.strategy === 'single' && item.route.provider ? PROVIDER_LABEL[item.route.provider] : p.routeAutoTeam} · ${
        item.route.permission === 'worktree-ask' ? p.routeWorktree : p.routeReadOnly
      }`
    : undefined;

  return (
    <article className="suggestion-card proactive-card">
      <div className="proactive-card-head">
        <span className="proactive-kind-tag">{item.kind === 'content' ? p.kindContent : p.kindDelegate}</span>
        {routeLabel && <span className="proactive-route-tag">{routeLabel}</span>}
        <span className="muted small proactive-time">{relativeTime(item.createdAt, t)}</span>
      </div>
      <h4 className="proactive-title">{item.title}</h4>
      <p className="small muted proactive-evidence">{item.evidence}</p>
      {item.kind === 'content' && item.body && <pre className="proactive-body-preview">{item.body}</pre>}
      {item.kind === 'delegate' && item.route?.cwd && (
        <p className="small muted proactive-cwd" title={item.route.cwd}>
          {item.route.cwd}
        </p>
      )}
      <div className="suggestion-actions">
        {item.conversationId ? (
          <a className="primary button-link" href={hashFor({ page: 'chat', id: item.conversationId })} onClick={onOpened}>
            {p.openChat}
          </a>
        ) : item.kind === 'delegate' ? (
          <button type="button" className="primary" disabled={busy} onClick={() => onDelegate(item.id)}>
            {p.runWithTeam}
          </button>
        ) : (
          <button type="button" className="primary" disabled={busy || !item.body} onClick={() => item.body && void copyText(item.body)}>
            {copied ? p.copied : p.copyContent}
          </button>
        )}
        {item.kind === 'delegate' && item.prompt && (
          <button type="button" className="ghost" disabled={busy} onClick={() => void copyText(item.prompt!)}>
            {copied ? p.copied : p.copyPrompt}
          </button>
        )}
        <button type="button" className="ghost" disabled={busy} onClick={dismiss}>
          {p.dismiss}
        </button>
        <button
          type="button"
          className="ghost"
          disabled={busy}
          aria-label={p.notHelpful}
          title={p.notHelpful}
          onClick={() => onFeedback(item.id, 'thumbs_down', dwell())}
        >
          {p.notHelpful}
        </button>
      </div>
    </article>
  );
}

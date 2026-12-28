import type { ActiveBriefSynthesis, InboxProjectBrief } from '../../shared/types';
import { useT } from '../i18n';
import { LogoSpinner } from './Logo';

interface Props {
  /** Current chat ID when viewing a chat; hidden for that chat because its discovery bar / dialog already shows status. */
  currentChatId?: string;
  /** Unread completed/failed brief synthesis notifications (`InboxSummary.projectBriefs`). */
  notifications?: readonly InboxProjectBrief[];
  /** Currently running background brief syntheses (`InboxSummary.briefSynthesizing`). */
  synthesizing?: readonly ActiveBriefSynthesis[];
  /** Navigate to `#/c/<conversationId>/brief` for ready/failed notifications, or `#/c/<conversationId>` while synthesizing. */
  onOpen: (conversationId: string, notificationId?: string) => void;
  /** Dismiss a ready/failed notification banner (marks it read without discarding the saved draft). */
  onDismiss: (notificationId: string) => void;
}

/**
 * Slim cross-screen status & notification strip pinned above the main view when a project brief
 * synthesis is running in the background or finished/failed while the user is on another screen.
 * Clicking a ready/failed notice opens `#/c/<conversationId>/brief` (`ProjectBriefDialog`); clicking
 * an active background synthesis jumps to `#/c/<conversationId>` where the discovery bar shows live progress.
 */
export function GlobalBriefStrip({ currentChatId, notifications, synthesizing, onOpen, onDismiss }: Props) {
  const d = useT().taskGroup.discovery;
  const notice = notifications?.find((n) => n.conversationId !== currentChatId);
  if (notice) {
    const failed = notice.kind === 'briefError';
    return (
      <div className={`global-brief-strip ${failed ? 'failed' : 'ready'}`} role="status" aria-live="polite">
        <div className="global-brief-left">
          <span className={`brief-strip-dot ${failed ? 'failed' : 'ready'}`} aria-hidden="true" />
          <div className="global-brief-copy">
            <span className="global-brief-title">{failed ? d.stripFailed(notice.title) : d.stripReady(notice.title)}</span>
            {notice.text && <span className="global-brief-snippet muted small">{notice.text}</span>}
          </div>
        </div>
        <div className="global-brief-actions">
          <button type="button" className="primary small-button" onClick={() => onOpen(notice.conversationId, notice.id)}>
            {failed ? d.stripView : d.stripReview}
          </button>
          <button
            type="button"
            className="ghost icon-button global-brief-dismiss"
            aria-label={d.stripDismiss}
            title={d.stripDismiss}
            onClick={() => onDismiss(notice.id)}
          >
            ×
          </button>
        </div>
      </div>
    );
  }

  const active = synthesizing?.find((s) => s.conversationId !== currentChatId);
  if (!active) return null;

  return (
    <div className="global-brief-strip synthesizing" role="status" aria-live="polite">
      <div className="global-brief-left">
        <LogoSpinner size={14} />
        <span className="global-brief-title">{d.stripSynthesizing(active.title)}</span>
      </div>
      <div className="global-brief-actions">
        <button type="button" className="ghost small-button" onClick={() => onOpen(active.conversationId)}>
          {d.stripView}
        </button>
      </div>
    </div>
  );
}

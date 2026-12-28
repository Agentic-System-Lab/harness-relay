import type { InboxSummary } from '../../shared/types';
import { useT } from '../i18n';
import { badgeText, inboxBellTone, inboxCounts } from '../inbox';
import { BellIcon } from './icons';

/**
 * The bell that opens the notification inbox, with the sum of all three tabs (Needs attention +
 * unread Notifications + active Suggestions) and an urgency-tiered badge tone: beside the sidebar's
 * collapse button, and right of the expand button while the sidebar is collapsed.
 */
export function InboxButton({ summary, onOpen }: { summary: InboxSummary; onOpen: () => void }) {
  const t = useT();
  const counts = inboxCounts(summary);
  const badge = badgeText(counts.total);
  const tone = inboxBellTone(counts);
  const label = t.inbox.openSummary(counts);
  return (
    <button
      type="button"
      className={`icon-button inbox-button ${badge ? `has-unread tone-${tone}` : ''}`}
      onClick={onOpen}
      aria-label={label}
      aria-haspopup="dialog"
      title={label}
    >
      <BellIcon />
      {badge && (
        <span className={`inbox-badge tone-${tone}`} data-tone={tone} aria-hidden>
          {badge}
        </span>
      )}
    </button>
  );
}

import { useEffect, useLayoutEffect, useState, type CSSProperties } from 'react';
import type { FirstRunSpotlightStep } from '../../shared/types';
import { spotlightStepNumber } from '../../shared/coaching';
import { spotlightTargetSelector } from '../coaching';
import { useT } from '../i18n';
import { hashFor, settingsHref, type SettingsSection } from '../route';
import { SparkleIcon } from './icons';

interface HoleRect {
  top: number;
  left: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

const PAD = 6;

function measureTarget(selector: string): HoleRect | null {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const top = Math.max(4, Math.floor(r.top - PAD));
  const left = Math.max(4, Math.floor(r.left - PAD));
  const right = Math.min(vw - 4, Math.ceil(r.right + PAD));
  const bottom = Math.min(vh - 4, Math.ceil(r.bottom + PAD));
  if (right <= left || bottom <= top) return null;
  return { top, left, right, bottom, width: right - left, height: bottom - top };
}

/**
 * Light-and-shadow guided spotlight overlay (`src/shared/coaching.ts`, `bend/coaching.bend`).
 * Guides a brand-new user step-by-step from connecting their first AI member to starting and
 * sending their very first conversation:
 * - Four opaque-ish blocker scrim rectangles surround the live target cutout so clicks outside
 *   the illuminated target are blocked while clicks, typing, scrolling, and IME input inside the
 *   cutout pass straight through natively.
 * - A soft light halo highlights the exact next control (`prefers-reduced-motion: reduce` keeps
 *   it static).
 * - A floating step card explains the current step, offers a fallback action link if the target
 *   is off-screen, and always includes a calm "Skip guide" button so nobody is ever trapped.
 */
export function FirstRunSpotlight({
  step,
  settingsSection,
  onDismiss,
}: {
  step: FirstRunSpotlightStep | null;
  settingsSection?: SettingsSection;
  onDismiss: () => void;
}) {
  const t = useT();
  const [hole, setHole] = useState<HoleRect | null>(null);
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));

  const selector = step ? spotlightTargetSelector(step, settingsSection) : '';

  useLayoutEffect(() => {
    if (!step || !selector) {
      setHole(null);
      return;
    }
    const update = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      setHole(measureTarget(selector));
    };
    update();
    // Re-measure across initial mount/lazy Settings load transitions.
    const t1 = window.setTimeout(update, 80);
    const t2 = window.setTimeout(update, 260);
    const t3 = window.setTimeout(update, 600);

    const onResize = () => update();
    const onScroll = () => update();
    window.addEventListener('resize', onResize, { passive: true });
    window.addEventListener('scroll', onScroll, { passive: true, capture: true });

    let ro: ResizeObserver | undefined;
    const target = document.querySelector<HTMLElement>(selector);
    if (target && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(update);
      ro.observe(target);
    }
    const mo = new MutationObserver(update);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'open', 'hidden'] });

    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, { capture: true });
      ro?.disconnect();
      mo.disconnect();
    };
  }, [step, selector]);

  // Keep the highlighted target scrolled into view when a step first opens (only if partially hidden).
  useEffect(() => {
    if (!step || !selector) return;
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (r.top < 0 || r.bottom > window.innerHeight) {
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' as ScrollBehavior });
    }
  }, [step, selector]);

  if (!step) return null;

  const s = t.coaching.spotlight;
  const copy = s.steps[step];
  const stepNum = spotlightStepNumber(step);

  // Fallback direct action when the highlighted control isn't currently mounted (e.g., user is on
  // another Settings card after connecting a member, or navigated to another hash).
  const fallbackAction: { href: string; label: string } | null =
    !hole && (step === 'home-add-member' || step === 'settings-connect-member')
      ? { href: settingsHref('overview'), label: s.goConnect }
      : !hole && (step === 'settings-start-chat' || step === 'home-start-chat')
        ? { href: hashFor({ page: 'new' }), label: s.goNewChat }
        : null;

  // Smart popover placement: below target when room exists, above target when room exists,
  // otherwise docked cleanly at top/bottom edge so it never overlaps the primary submit button.
  const popoverStyle: CSSProperties = (() => {
    const margin = 12;
    const estHeight = 148;
    const isLargeTarget = hole ? hole.height > viewport.h * 0.52 : false;
    if (!hole) {
      return { bottom: margin, left: '50%', transform: 'translateX(-50%)' };
    }
    if (isLargeTarget) {
      // Dock cleanly at the top edge when a tall form (New chat / Settings overview) is illuminated
      // so the primary bottom CTA remains 100% unobstructed.
      return { top: margin, left: '50%', transform: 'translateX(-50%)' };
    }
    const spaceBelow = viewport.h - hole.bottom;
    const spaceAbove = hole.top;
    const centerX = Math.max(margin, Math.min(hole.left + hole.width / 2 - 200, viewport.w - Math.min(400, viewport.w - 24) - margin));
    if (spaceBelow >= estHeight + margin) {
      return { top: hole.bottom + margin, left: centerX };
    }
    if (spaceAbove >= estHeight + margin) {
      return { bottom: viewport.h - hole.top + margin, left: centerX };
    }
    return { bottom: margin, left: '50%', transform: 'translateX(-50%)' };
  })();

  const stop = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div className="spotlight-root" data-spotlight-step={step} aria-label={s.ariaLabel}>
      {hole ? (
        <>
          {/* Four surrounding scrim panels block all pointer interaction outside the illuminated cutout. */}
          <div
            className="spotlight-scrim"
            style={{ top: 0, left: 0, right: 0, height: hole.top }}
            onPointerDown={stop}
            onClick={stop}
            aria-hidden="true"
          />
          <div
            className="spotlight-scrim"
            style={{ top: hole.bottom, left: 0, right: 0, bottom: 0 }}
            onPointerDown={stop}
            onClick={stop}
            aria-hidden="true"
          />
          <div
            className="spotlight-scrim"
            style={{ top: hole.top, left: 0, width: hole.left, height: hole.height }}
            onPointerDown={stop}
            onClick={stop}
            aria-hidden="true"
          />
          <div
            className="spotlight-scrim"
            style={{ top: hole.top, left: hole.right, right: 0, height: hole.height }}
            onPointerDown={stop}
            onClick={stop}
            aria-hidden="true"
          />
          <div
            className="spotlight-ring"
            style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}
            aria-hidden="true"
          />
        </>
      ) : (
        <div className="spotlight-scrim spotlight-scrim-full" onPointerDown={stop} onClick={stop} aria-hidden="true" />
      )}
      <aside className="spotlight-popover" style={popoverStyle} role="region" aria-live="polite" aria-label={copy.title}>
        <div className="spotlight-popover-head">
          <span className="spotlight-step-badge">
            <SparkleIcon size={13} />
            <span>{s.stepBadge(stepNum, 3)}</span>
          </span>
          <button type="button" className="ghost small-button spotlight-skip" onClick={onDismiss}>
            {s.skip}
          </button>
        </div>
        <strong className="spotlight-popover-title">{copy.title}</strong>
        <p className="spotlight-popover-body small muted">{copy.body}</p>
        {fallbackAction && (
          <div className="spotlight-popover-actions">
            <a className="primary small-button button-link" href={fallbackAction.href}>
              {fallbackAction.label}
            </a>
          </div>
        )}
      </aside>
    </div>
  );
}

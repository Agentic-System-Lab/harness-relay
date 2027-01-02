import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { FirstRunSpotlightStep } from '../../shared/types';
import { spotlightStepNumber } from '../../shared/coaching';
import { spotlightTargetSelector } from '../coaching';
import { useT } from '../i18n';
import { hashFor, settingsHref, type SettingsSection } from '../route';
import { scrollInContainer } from '../scroll';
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
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function findTarget(selector: string): HTMLElement | null {
  if (!selector) return null;
  if (selector.startsWith('#') && !/[\s,>+~[:.]/.test(selector.slice(1))) {
    return document.getElementById(selector.slice(1));
  }
  try {
    return document.querySelector<HTMLElement>(selector);
  } catch {
    return null;
  }
}

function measureTarget(el: HTMLElement | null): HoleRect | null {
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

function sameHole(a: HoleRect | null, b: HoleRect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.top === b.top && a.left === b.left && a.right === b.right && a.bottom === b.bottom;
}

/**
 * Light-and-shadow guided spotlight overlay (`src/shared/coaching.ts`, `bend/coaching.bend`).
 * Guides a brand-new user step-by-step from connecting their first AI member to starting and
 * sending their very first conversation:
 * - Four opaque-ish blocker scrim rectangles surround the live target cutout so clicks outside
 *   the illuminated target are blocked while clicks, typing, scrolling, and IME input inside the
 *   cutout pass straight through natively.
 * - Keyboard focus is confined to the illuminated target and the step popover, and Escape
 *   dismisses the guide cleanly.
 * - A soft light halo highlights the exact next control (`prefers-reduced-motion: reduce` keeps
 *   it static).
 * - A floating step card explains the current step, offers a fallback action link if the target
 *   is off-screen, and always includes a calm "Skip guide" button so nobody is ever trapped.
 */
export function FirstRunSpotlight({
  step,
  settingsSection,
  readyCount = 0,
  onConfirmMembers,
  onDismiss,
}: {
  step: FirstRunSpotlightStep | null;
  settingsSection?: SettingsSection;
  /** Number of currently ready AI members (used in Step 1 so users can connect multiple members before advancing). */
  readyCount?: number;
  /** Called when the user finishes connecting one or more members in Step 1 and clicks Next step. */
  onConfirmMembers?: () => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const [hole, setHole] = useState<HoleRect | null>(null);
  const [settled, setSettled] = useState(false);
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const popoverRef = useRef<HTMLElement | null>(null);
  const skipRef = useRef<HTMLButtonElement | null>(null);
  const scrolledKeyRef = useRef('');

  const selector = step ? spotlightTargetSelector(step, settingsSection) : '';

  useLayoutEffect(() => {
    if (!step || !selector) {
      setHole(null);
      setSettled(false);
      scrolledKeyRef.current = '';
      return;
    }
    setSettled(false);
    const stepKey = `${step}:${selector}`;
    let raf = 0;
    let observedTarget: HTMLElement | null = null;
    let ro: ResizeObserver | undefined;

    const syncObserver = (el: HTMLElement | null) => {
      if (el === observedTarget) return;
      ro?.disconnect();
      observedTarget = el;
      if (el && typeof ResizeObserver !== 'undefined') {
        ro = new ResizeObserver(scheduleUpdate);
        ro.observe(el);
      }
    };

    const runUpdate = () => {
      raf = 0;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      setViewport((prev) => (prev.w === vw && prev.h === vh ? prev : { w: vw, h: vh }));
      const el = findTarget(selector);
      syncObserver(el);
      // Scroll a newly mounted target into view inside its own scroll container once per step transition.
      if (el && scrolledKeyRef.current !== stepKey) {
        scrolledKeyRef.current = stepKey;
        const r = el.getBoundingClientRect();
        if (r.top < 0 || r.bottom > vh) {
          scrollInContainer(el, { block: 'nearest' });
        }
      }
      const next = measureTarget(el);
      if (next) setSettled(true);
      setHole((prev) => (sameHole(prev, next) ? prev : next));
    };

    const scheduleUpdate = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(runUpdate);
    };

    runUpdate();
    // Re-measure across lazy route/Settings mount transitions and mark settled once mount has had a moment.
    const t1 = window.setTimeout(scheduleUpdate, 80);
    const t2 = window.setTimeout(() => {
      setSettled(true);
      scheduleUpdate();
    }, 260);
    const t3 = window.setTimeout(scheduleUpdate, 600);

    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('scroll', scheduleUpdate, { passive: true, capture: true });

    const mo = new MutationObserver(scheduleUpdate);
    mo.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'open', 'hidden'] });

    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.clearTimeout(t1);
      window.clearTimeout(t2);
      window.clearTimeout(t3);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('scroll', scheduleUpdate, { capture: true });
      ro?.disconnect();
      mo.disconnect();
    };
  }, [step, selector]);

  // Keyboard confinement & Escape dismissal while spotlight is active.
  useEffect(() => {
    if (!step) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onDismiss();
      }
    };
    const onFocusIn = (e: FocusEvent) => {
      const node = e.target as Node | null;
      if (!node) return;
      if (popoverRef.current?.contains(node)) return;
      const target = findTarget(selector);
      if (target && target.contains(node)) return;
      // Redirect stray keyboard focus back into the illuminated target or the spotlight popover's Skip button.
      const focusTarget = target?.matches(FOCUSABLE) ? target : target?.querySelector<HTMLElement>(FOCUSABLE);
      (focusTarget ?? skipRef.current)?.focus({ preventScroll: true });
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
    };
  }, [step, selector, onDismiss]);

  if (!step) return null;

  const s = t.coaching.spotlight;
  const copy = s.steps[step];
  const stepNum = spotlightStepNumber(step);
  const inSubMemberCard =
    step === 'settings-connect-member' && Boolean(settingsSection && settingsSection !== 'overview' && settingsSection !== 'members');

  // Fallback direct action when the highlighted control isn't currently mounted (e.g., user is on
  // another Settings card after connecting a member, or navigated to another hash).
  const fallbackAction: { href: string; label: string } | null =
    !hole && (step === 'home-add-member' || step === 'settings-connect-member')
      ? { href: settingsHref('overview'), label: s.goConnect }
      : !hole && (step === 'settings-start-chat' || step === 'home-start-chat' || step === 'new-chat-ask')
        ? { href: hashFor({ page: 'new' }), label: s.goNewChat }
        : null;

  // Smart popover placement: prefer clear space above/below the target; on tall cards on wide
  // screens dock at the top-right corner so neither the card's left header nor bottom submit CTA is covered.
  const popoverStyle: CSSProperties = (() => {
    const margin = 12;
    const estHeight = 152;
    if (!hole) {
      return { bottom: margin, left: '50%', transform: 'translateX(-50%)' };
    }
    const spaceBelow = viewport.h - hole.bottom;
    const spaceAbove = hole.top;
    const centerX = Math.max(margin, Math.min(hole.left + hole.width / 2 - 200, viewport.w - Math.min(400, viewport.w - 24) - margin));
    const isLargeTarget = hole.height > viewport.h * 0.52;
    if (!isLargeTarget && spaceBelow >= estHeight + margin) {
      return { top: hole.bottom + margin, left: centerX };
    }
    if (spaceAbove >= estHeight + margin) {
      return { bottom: viewport.h - hole.top + margin, left: centerX };
    }
    if (spaceBelow >= estHeight + margin) {
      return { top: hole.bottom + margin, left: centerX };
    }
    if (isLargeTarget && viewport.w >= 960) {
      return { top: margin, right: margin };
    }
    if (isLargeTarget) {
      return { top: margin, left: '50%', transform: 'translateX(-50%)' };
    }
    return { bottom: margin, left: '50%', transform: 'translateX(-50%)' };
  })();

  const stop = (e: React.SyntheticEvent) => {
    e.preventDefault();
    e.stopPropagation();
  };

  // Forward wheel scrolling over the dimmed scrim to the underlying page scroller so scrolling
  // inside long Settings or New chat pages never freezes even if the pointer rests on the scrim.
  const forwardWheel = (e: React.WheelEvent) => {
    const scroller =
      document.querySelector<HTMLElement>('.settings-page, .creation-page, .page-center') ??
      document.querySelector<HTMLElement>('main.main');
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      scroller.scrollTop += e.deltaY;
    }
  };

  const targetElExists = !hole && Boolean(findTarget(selector));
  const scrollBackToTarget = () => {
    const el = findTarget(selector);
    if (el) scrollInContainer(el, { block: 'center' });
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
            onWheel={forwardWheel}
            aria-hidden="true"
          />
          <div
            className="spotlight-scrim"
            style={{ top: hole.bottom, left: 0, right: 0, bottom: 0 }}
            onPointerDown={stop}
            onClick={stop}
            onWheel={forwardWheel}
            aria-hidden="true"
          />
          <div
            className="spotlight-scrim"
            style={{ top: hole.top, left: 0, width: hole.left, height: hole.height }}
            onPointerDown={stop}
            onClick={stop}
            onWheel={forwardWheel}
            aria-hidden="true"
          />
          <div
            className="spotlight-scrim"
            style={{ top: hole.top, left: hole.right, right: 0, height: hole.height }}
            onPointerDown={stop}
            onClick={stop}
            onWheel={forwardWheel}
            aria-hidden="true"
          />
          <div
            className="spotlight-ring"
            style={{ top: hole.top, left: hole.left, width: hole.width, height: hole.height }}
            aria-hidden="true"
          />
        </>
      ) : settled ? (
        <div
          className="spotlight-scrim spotlight-scrim-full"
          onPointerDown={stop}
          onClick={stop}
          onWheel={forwardWheel}
          aria-hidden="true"
        />
      ) : null}
      <aside ref={popoverRef} className="spotlight-popover" style={popoverStyle} role="region" aria-live="polite" aria-label={copy.title}>
        <div className="spotlight-popover-head">
          <span className="spotlight-step-badge">
            <SparkleIcon size={13} />
            <span>{s.stepBadge(stepNum, 3)}</span>
          </span>
          <button ref={skipRef} type="button" className="ghost small-button spotlight-skip" onClick={onDismiss}>
            {s.skip}
          </button>
        </div>
        <strong className="spotlight-popover-title">{copy.title}</strong>
        <p className="spotlight-popover-body small muted">{copy.body}</p>
        {step === 'settings-connect-member' && (
          <div className="spotlight-popover-actions">
            {readyCount > 0 && <span className="spotlight-ready-count">{s.readyCount(readyCount)}</span>}
            {settled && targetElExists && (
              <button type="button" className="ghost small-button" onClick={scrollBackToTarget}>
                {s.scrollToTarget}
              </button>
            )}
            {inSubMemberCard && (
              <a className="ghost small-button button-link" href={settingsHref('overview')}>
                {s.connectMore}
              </a>
            )}
            <button
              type="button"
              className="primary small-button spotlight-next-step"
              disabled={readyCount === 0}
              onClick={() => onConfirmMembers?.()}
            >
              {s.nextStep}
            </button>
          </div>
        )}
        {step !== 'settings-connect-member' && settled && (targetElExists || fallbackAction) && (
          <div className="spotlight-popover-actions">
            {targetElExists ? (
              <button type="button" className="primary small-button" onClick={scrollBackToTarget}>
                {s.scrollToTarget}
              </button>
            ) : (
              fallbackAction && (
                <a className="primary small-button button-link" href={fallbackAction.href}>
                  {fallbackAction.label}
                </a>
              )
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

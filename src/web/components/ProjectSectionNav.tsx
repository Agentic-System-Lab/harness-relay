import { useEffect, useRef, useState, type RefObject } from 'react';
import { useT } from '../i18n';
import { PROJECT_SECTIONS as sections, type ProjectSection } from '../route';

type Section = (typeof sections)[number];

/**
 * The project page's section shortcuts (a phone's bottom row), marking the section on screen. `start`: the section
 * a link opened the page at (#/task/<id>/board), which it goes to as its shortcut would, on any width.
 */
export function ProjectSectionNav({ id, page, start }: { id: string; page: RefObject<HTMLDivElement | null>; start?: ProjectSection }) {
  const k = useT().taskGroup;
  const labels = { overview: k.overview, pending: k.pendingNav, threads: k.threads, board: k.board, messages: k.messagesNav };
  const nav = useRef<HTMLElement>(null);
  const destination = useRef<number | null>(null);
  /** Stops keeping the page at the section a link opened it at. */
  const unfollow = useRef<() => void>(() => {});
  const [current, setCurrent] = useState<Section>('overview');

  useEffect(() => {
    const scroller = page.current;
    if (!scroller) return;
    const headings = sections.map((section) => ({ section, element: document.getElementById(`${id}-${section}`) }));
    const update = () => {
      if (!nav.current?.offsetHeight) return;
      // Two short sections can share the last scroll position. Keep the one the user chose until they scroll again.
      if (destination.current !== null && Math.abs(destination.current - scroller.scrollTop) <= 1) return;
      destination.current = null;
      const start = scroller.getBoundingClientRect().top + paddingTop(scroller) + 2;
      const atEnd = scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
      const visible = headings.findLast(({ element }) => element && element.getBoundingClientRect().top <= start);
      setCurrent(atEnd ? 'messages' : (visible?.section ?? 'overview'));
    };
    update();
    scroller.addEventListener('scroll', update, { passive: true });
    const resize = new ResizeObserver(update);
    resize.observe(scroller);
    for (const { element } of headings) if (element?.parentElement) resize.observe(element.parentElement);
    return () => {
      scroller.removeEventListener('scroll', update);
      resize.disconnect();
    };
  }, [id, page]);

  // A link that opened the page at a section (a reply's Board): go there, on any width, and keep it there while what
  // comes in later grows the page above it (the tasks, once the chats are listed on a page opened by its link alone),
  // until the user scrolls, touches, clicks or presses a key, takes a shortcut, or for some seconds. Only its first
  // visit takes the focus: a screen reader's place is not moved again.
  useEffect(() => {
    const scroller = page.current;
    if (!start || !scroller) return;
    jump(start);
    const resize = new ResizeObserver(() => {
      align(start);
      destination.current = scroller.scrollTop;
    });
    for (const child of scroller.children) resize.observe(child);
    const events = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    const timer = setTimeout(() => unfollow.current(), 10_000);
    const stop = () => {
      clearTimeout(timer);
      resize.disconnect();
      for (const e of events) scroller.removeEventListener(e, stop);
    };
    for (const e of events) scroller.addEventListener(e, stop, { passive: true });
    unfollow.current = stop;
    return stop;
    // Once for each link that opened the page at a section (jump and align only read refs and the page).
  }, [id, start]);

  /** Scrolls the page so that the section's heading is at its top (below the phone's band). */
  function align(section: Section) {
    const heading = document.getElementById(`${id}-${section}`);
    const scroller = page.current;
    if (!heading || !scroller) return false;
    const offset = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - paddingTop(scroller);
    scroller.scrollTo({ top: section === 'overview' ? 0 : scroller.scrollTop + offset, behavior: 'instant' });
    return true;
  }

  function jump(section: Section) {
    if (!align(section)) return;
    document.getElementById(`${id}-${section}`)?.focus({ preventScroll: true });
    destination.current = page.current?.scrollTop ?? null;
    setCurrent(section);
  }

  return (
    <nav className="task-section-nav" ref={nav} aria-label={k.sectionNav}>
      {sections.map((section) => (
        <button
          key={section}
          type="button"
          aria-current={current === section ? 'location' : undefined}
          onClick={() => {
            unfollow.current();
            jump(section);
          }}
        >
          {labels[section]}
        </button>
      ))}
    </nav>
  );
}

/** The page's scroll padding at its top: set where the phone's band is, `auto` (none) elsewhere. */
function paddingTop(scroller: HTMLElement) {
  return parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0;
}

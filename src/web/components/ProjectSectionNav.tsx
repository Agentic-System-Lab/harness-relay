import { useEffect, useRef, useState, type RefObject } from 'react';
import { useT } from '../i18n';

const sections = ['overview', 'pending', 'board', 'threads', 'messages'] as const;
type Section = (typeof sections)[number];

export function ProjectSectionNav({ id, page }: { id: string; page: RefObject<HTMLDivElement | null> }) {
  const k = useT().taskGroup;
  const labels = { overview: k.overview, pending: k.pendingNav, board: k.board, threads: k.threads, messages: k.messagesNav };
  const nav = useRef<HTMLElement>(null);
  const destination = useRef<number | null>(null);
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
      const start = scroller.getBoundingClientRect().top + parseFloat(getComputedStyle(scroller).scrollPaddingTop) + 2;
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

  function jump(section: Section) {
    const heading = document.getElementById(`${id}-${section}`);
    const scroller = page.current;
    if (!heading || !scroller) return;
    heading.focus({ preventScroll: true });
    const offset =
      heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top - parseFloat(getComputedStyle(scroller).scrollPaddingTop);
    scroller.scrollTo({ top: section === 'overview' ? 0 : scroller.scrollTop + offset, behavior: 'instant' });
    destination.current = scroller.scrollTop;
    setCurrent(section);
  }

  return (
    <nav className="task-section-nav" ref={nav} aria-label={k.sectionNav}>
      {sections.map((section) => (
        <button key={section} type="button" aria-current={current === section ? 'location' : undefined} onClick={() => jump(section)}>
          {labels[section]}
        </button>
      ))}
    </nav>
  );
}

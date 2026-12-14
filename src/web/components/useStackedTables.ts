import { useLayoutEffect, type RefObject } from 'react';

/**
 * In the file browser, nothing scrolls sideways (design language 10.3): a Markdown table whose narrowest layout
 * (no word broken, `width: min-content`) is still wider than its place lays its rows out one under another
 * (`table.stacked`), each cell under its column's name (`rehypeCellLabels()`); one that fits stays a table.
 * Measured when `content` changes, again when what the element holds changes on its own (a formula KaTeX typesets
 * later) or a font it uses finishes loading (KaTeX's own, fetched once a formula is first laid out), and checked
 * again as the element changes width.
 */
export function useStackedTables(root: RefObject<HTMLElement | null>, content: unknown): void {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    let narrowest = new Map<HTMLTableElement, number>();
    const measure = () => {
      narrowest = new Map();
      for (const table of el.querySelectorAll('table')) {
        table.classList.remove('stacked');
        table.style.width = 'min-content';
        narrowest.set(table, table.getBoundingClientRect().width);
        table.style.width = '';
      }
    };
    const fit = () => {
      for (const [table, width] of narrowest) {
        const place = table.parentElement;
        if (!place) continue;
        const style = getComputedStyle(place);
        const room = place.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        table.classList.toggle('stacked', stacksTable(width, room));
      }
    };
    measure();
    fit();
    // What it holds changed (not the classes and sizes set here, which are attributes), or a font loaded: measured
    // again, once a frame.
    let frame = 0;
    const again = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        measure();
        fit();
      });
    };
    const changed = new MutationObserver(again);
    changed.observe(el, { childList: true, subtree: true, characterData: true });
    document.fonts?.addEventListener('loadingdone', again);
    const resized = new ResizeObserver(fit);
    resized.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      changed.disconnect();
      document.fonts?.removeEventListener('loadingdone', again);
      resized.disconnect();
    };
  }, [root, content]);
}

/** Whether a table as narrow as `narrowest` at the least goes in rows one under another in `room` (pixels). */
export function stacksTable(narrowest: number, room: number): boolean {
  return narrowest > room + 0.5;
}

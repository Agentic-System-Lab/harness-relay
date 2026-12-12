import { useLayoutEffect, type RefObject } from 'react';

/**
 * In the file browser, nothing scrolls sideways (design language 11.3): a Markdown table whose narrowest layout
 * (no word broken, `width: min-content`) is still wider than its place lays its rows out one under another
 * (`table.stacked`), each cell under its column's name (`rehypeCellLabels()`); one that fits stays a table.
 * Measured again after each render of the element holding them, and checked again as it changes width.
 */
export function useStackedTables(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const narrowest = new Map<HTMLTableElement, number>();
    for (const table of el.querySelectorAll('table')) {
      table.classList.remove('stacked');
      table.style.width = 'min-content';
      narrowest.set(table, table.getBoundingClientRect().width);
      table.style.width = '';
    }
    if (!narrowest.size) return;
    const fit = () => {
      for (const [table, width] of narrowest) {
        const place = table.parentElement;
        if (!place) continue;
        const style = getComputedStyle(place);
        const room = place.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        table.classList.toggle('stacked', stacksTable(width, room));
      }
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  });
}

/** Whether a table as narrow as `narrowest` at the least goes in rows one under another in `room` (pixels). */
export function stacksTable(narrowest: number, room: number): boolean {
  return narrowest > room + 0.5;
}

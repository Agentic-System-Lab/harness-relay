import { useRef, useState } from 'react';
import type { DelimitedTable } from '../delimited';
import { useT } from '../i18n';
import { useStackedTables } from './useStackedTables';

// Rendering thousands of table rows synchronously would stall the UI; show the first batch and let the user expand.
export const ROWS_PER_BATCH = 100;

/**
 * A CSV or TSV file previewed as a table in the Files panel. Wide tables stack into cards (`useStackedTables`),
 * with each cell labelled by its column header, so nothing scrolls sideways at any width (design language 10.3).
 */
export function DelimitedPreview({ table, name }: { table: DelimitedTable; name: string }) {
  const t = useT();
  const [visible, setVisible] = useState(ROWS_PER_BATCH);
  const root = useRef<HTMLDivElement>(null);
  // Measured again for another table; rows shown later change what the element holds, which its MutationObserver watches.
  useStackedTables(root, table);

  const labels = table.headers.map((header, i) => header.trim() || t.files.tableColumn(i + 1));
  const shown = table.rows.slice(0, visible);
  const remaining = table.rows.length - shown.length;

  return (
    <div className="table-preview" ref={root}>
      <table aria-label={name}>
        <thead>
          <tr>
            {table.headers.map((header, col) => (
              <th key={col} scope="col">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        {shown.length > 0 && (
          <tbody>
            {shown.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {table.headers.map((_, col) => (
                  <td key={col} data-label={labels[col]}>
                    {row[col] ?? ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        )}
      </table>
      {remaining > 0 && (
        <button type="button" className="ghost small-button table-more" onClick={() => setVisible((count) => count + ROWS_PER_BATCH)}>
          {t.files.moreRows(Math.min(ROWS_PER_BATCH, remaining))}
        </button>
      )}
    </div>
  );
}

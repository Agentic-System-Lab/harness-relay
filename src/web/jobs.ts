import type { JobMetric, JobPart } from '../shared/types';

/*
 * A background job's card (`components/JobCard.tsx`): its pure logic. The server keeps the card up to
 * date while the job runs and once it ended (`src/server/jobs.ts`); the page only shows it.
 */

/** How a job's card is toned: running, ended well, stopped by someone, or failed. */
export function jobTone(part: Pick<JobPart, 'status'>): 'busy' | 'ok' | 'warn' | 'bad' {
  switch (part.status) {
    case 'running':
      return 'busy';
    case 'succeeded':
      return 'ok';
    case 'stopped':
    case 'timed-out':
      return 'warn';
    default:
      return 'bad';
  }
}

/** A duration as the card shows it: `1h 5m`, `3m 20s`, `12s`. */
export function jobDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

/** How long it ran (until now while it runs). */
export function jobElapsed(part: Pick<JobPart, 'startedAt' | 'endedAt'>, now: number): number {
  return (part.endedAt ?? now) - part.startedAt;
}

/** Its metrics as rows, in the order its `metrics.json` had them, numbers shown as they came. */
export function metricRows(metrics: Record<string, JobMetric> | undefined): { key: string; value: string }[] {
  return Object.entries(metrics ?? {}).map(([key, v]) => ({ key, value: typeof v === 'string' ? v : String(v) }));
}

/** How many lines its output so far has (its card's folded log's summary). */
export function tailLines(tail: string | undefined): number {
  if (!tail) return 0;
  const lines = tail.split('\n').filter((l, i) => !(i === 0 && l === '…'));
  return lines.length;
}

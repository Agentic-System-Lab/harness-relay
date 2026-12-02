/*
 * A background job's card in the chat (`src/web/jobs.ts`, `components/JobCard.tsx`): its tone, how long it
 * ran, its metrics as rows, its output's lines; and its place among a reply's segments (`segments()`),
 * shown also with a reply that passed.
 */
import { describe, expect, it } from 'vitest';
import type { JobPart } from '../src/shared/types';
import { jobDuration, jobElapsed, jobTone, metricRows, tailLines } from '../src/web/jobs';
import { segments, shownSegments } from '../src/web/chat';

const part: JobPart = {
  type: 'job',
  id: 'job-1',
  name: 'train',
  command: 'python train.py',
  cwd: '/w',
  outDir: '/o',
  logFile: '/l',
  sandboxed: true,
  status: 'running',
  startedAt: 1000,
  timeoutMin: 60,
  wake: true,
};

describe("a background job's card", () => {
  it('is toned by how it stands or ended', () => {
    expect(jobTone({ status: 'running' })).toBe('busy');
    expect(jobTone({ status: 'succeeded' })).toBe('ok');
    expect(jobTone({ status: 'stopped' })).toBe('warn');
    expect(jobTone({ status: 'timed-out' })).toBe('warn');
    expect(jobTone({ status: 'failed' })).toBe('bad');
    expect(jobTone({ status: 'error' })).toBe('bad');
  });

  it('says how long it ran, until now while it runs', () => {
    expect(jobElapsed(part, 61_000)).toBe(60_000);
    expect(jobElapsed({ ...part, endedAt: 4000 }, 99_000)).toBe(3000);
    expect(jobDuration(999)).toBe('0s');
    expect(jobDuration(125_000)).toBe('2m 5s');
    expect(jobDuration(7_260_000)).toBe('2h 1m');
  });

  it('lists its metrics in their order, and counts its output’s lines without the cut mark', () => {
    expect(metricRows({ cv: 0.81, best: false, note: 'fold 3' })).toEqual([
      { key: 'cv', value: '0.81' },
      { key: 'best', value: 'false' },
      { key: 'note', value: 'fold 3' },
    ]);
    expect(metricRows(undefined)).toEqual([]);
    expect(tailLines(undefined)).toBe(0);
    expect(tailLines('a\nb')).toBe(2);
    expect(tailLines('…\na\nb\nc')).toBe(3);
  });

  it('stands in the reply where the turn started it, also in one that passed', () => {
    const segs = segments([{ type: 'text', text: 'Started it.' }, part, { ...part, id: '' }]);
    expect(segs.map((s) => s.kind)).toEqual(['text', 'job']);
    expect(shownSegments(segs, true, false).shown.map((s) => s.kind)).toEqual(['job']);
  });
});

import { readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const EVAL_RESULTS_FINAL_DIR = resolve(import.meta.dirname, 'results', 'final');
export const EVAL_RESULTS_RAW_DIR = resolve(import.meta.dirname, 'results', 'raw');

export interface SavedResultEntry {
  name: string;
  bucket: 'final' | 'raw';
  key: string;
  url: string;
  mtimeMs: number;
  size: number;
}

function scanBucket(dir: string, bucket: 'final' | 'raw', urlPrefix: string): SavedResultEntry[] {
  try {
    return readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        try {
          const st = statSync(join(dir, name));
          return st.isFile()
            ? {
                name,
                bucket,
                key: `${bucket}/${name}`,
                url: `${urlPrefix}/${bucket}/${encodeURIComponent(name)}`,
                mtimeMs: st.mtimeMs,
                size: st.size,
              }
            : null;
        } catch {
          return null;
        }
      })
      .filter((x): x is SavedResultEntry => Boolean(x))
      .sort((a, b) => b.mtimeMs - a.mtimeMs || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** Lists saved eval reports with `final` first, then `raw`. */
export function listSavedResults(
  finalDir = EVAL_RESULTS_FINAL_DIR,
  rawDir = EVAL_RESULTS_RAW_DIR,
  urlPrefix = '/eval/results',
): SavedResultEntry[] {
  return [...scanBucket(finalDir, 'final', urlPrefix), ...scanBucket(rawDir, 'raw', urlPrefix)];
}

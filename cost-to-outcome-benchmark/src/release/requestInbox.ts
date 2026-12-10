/**
 * File-based `bench-request/1` Inbox Processor (Blueprint v1.1 §3.5 Phase 2).
 *
 * Directory layout under `<storeRoot>/requests/`:
 *   - `inbox/*.json`          : Incoming request files dropped by Relay Lead / operators
 *   - `bench_request/<id>.json`: Accepted canonical requests (after schema + forbidden-field check + dedupe)
 *   - `status/<id>.json`      : Latest `BenchRequestStatus` readable by the requester
 *   - `rejected/<file>`       : Malformed or forbidden-field requests moved out of inbox
 */

import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson } from '../contracts/hashing.ts';
import type { BenchRequest, BenchRequestStatus } from '../contracts/types.ts';
import type { BenchmarkCatalog } from '../store/catalog.ts';

export interface InboxDrainItem {
  filename: string;
  request_id: string;
  accepted: boolean;
  status: BenchRequestStatus;
}

export interface InboxDrainReport {
  scanned: number;
  accepted: number;
  rejected: number;
  items: InboxDrainItem[];
}

export interface RequestInboxDirs {
  root: string;
  inbox: string;
  accepted: string;
  status: string;
  rejected: string;
}

export function ensureRequestInboxDirs(storeRoot: string): RequestInboxDirs {
  const root = path.join(storeRoot, 'requests');
  const dirs: RequestInboxDirs = {
    root,
    inbox: path.join(root, 'inbox'),
    accepted: path.join(root, 'bench_request'),
    status: path.join(root, 'status'),
    rejected: path.join(root, 'rejected'),
  };
  for (const dir of Object.values(dirs)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dirs;
}

/** Write a `bench-request/1` JSON file atomically into `<storeRoot>/requests/inbox/`. */
export function enqueueBenchRequestFile(storeRoot: string, request: unknown, filename?: string): string {
  const dirs = ensureRequestInboxDirs(storeRoot);
  const reqId =
    request && typeof request === 'object' && typeof (request as Record<string, unknown>).request_id === 'string'
      ? ((request as Record<string, unknown>).request_id as string)
      : `req-${Date.now()}`;
  const safeName = (filename ?? `${reqId}.json`).replace(/[^a-zA-Z0-9._-]/g, '_');
  const finalPath = path.join(dirs.inbox, safeName.endsWith('.json') ? safeName : `${safeName}.json`);
  const tmpPath = `${finalPath}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(request, null, 2), 'utf8');
  fs.renameSync(tmpPath, finalPath);
  return finalPath;
}

/**
 * Drain all `.json` files from `<storeRoot>/requests/inbox/`, validate & deduplicate via
 * `BenchmarkCatalog.submitBenchRequest()`, archive accepted requests under `bench_request/`,
 * write `status/<request_id>.json`, and quarantine invalid files under `rejected/`.
 */
export function drainRequestInbox(storeRoot: string, catalog: BenchmarkCatalog): InboxDrainReport {
  const dirs = ensureRequestInboxDirs(storeRoot);
  const entries = fs
    .readdirSync(dirs.inbox)
    .filter((f) => f.endsWith('.json') && !f.endsWith('.tmp'))
    .sort();

  const items: InboxDrainItem[] = [];
  let acceptedCount = 0;
  let rejectedCount = 0;

  for (const filename of entries) {
    const srcPath = path.join(dirs.inbox, filename);
    let parsed: unknown;
    try {
      const rawText = fs.readFileSync(srcPath, 'utf8');
      parsed = JSON.parse(rawText);
    } catch (err) {
      const fallbackId = path.basename(filename, '.json').replace(/[^a-zA-Z0-9._-]/g, '_');
      const status: BenchRequestStatus = {
        request_id: fallbackId,
        state: 'rejected',
        action: 'none',
        batch_id: null,
        decline_reason: `Malformed JSON: ${err instanceof Error ? err.message : String(err)}`,
        updated_at: new Date().toISOString(),
      };
      fs.writeFileSync(path.join(dirs.status, `${fallbackId}.json`), canonicalJson(status), 'utf8');
      fs.renameSync(srcPath, path.join(dirs.rejected, filename));
      rejectedCount += 1;
      items.push({ filename, request_id: fallbackId, accepted: false, status });
      continue;
    }

    const result = catalog.submitBenchRequest(parsed);
    const reqId = result.status.request_id.replace(/[^a-zA-Z0-9._-]/g, '_');
    fs.writeFileSync(path.join(dirs.status, `${reqId}.json`), canonicalJson(result.status), 'utf8');

    if (result.accepted && result.request) {
      fs.writeFileSync(path.join(dirs.accepted, `${reqId}.json`), canonicalJson(result.request), 'utf8');
      fs.unlinkSync(srcPath);
      acceptedCount += 1;
      items.push({ filename, request_id: result.request.request_id, accepted: true, status: result.status });
    } else {
      fs.renameSync(srcPath, path.join(dirs.rejected, filename));
      rejectedCount += 1;
      items.push({ filename, request_id: result.status.request_id, accepted: false, status: result.status });
    }
  }

  return {
    scanned: entries.length,
    accepted: acceptedCount,
    rejected: rejectedCount,
    items,
  };
}

/** Read a request's current status file from `<storeRoot>/requests/status/<request_id>.json`. */
export function readBenchRequestStatus(storeRoot: string, requestId: string): BenchRequestStatus | null {
  const dirs = ensureRequestInboxDirs(storeRoot);
  const safeId = requestId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = path.join(dirs.status, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as BenchRequestStatus;
}

/** Read an accepted canonical request from `<storeRoot>/requests/bench_request/<request_id>.json`. */
export function readAcceptedBenchRequest(storeRoot: string, requestId: string): BenchRequest | null {
  const dirs = ensureRequestInboxDirs(storeRoot);
  const safeId = requestId.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = path.join(dirs.accepted, `${safeId}.json`);
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as BenchRequest;
}

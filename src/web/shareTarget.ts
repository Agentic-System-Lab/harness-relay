/**
 * Client-side handoff for files/text shared from a phone into Harness Relay:
 * - Android PWA Web Share Target: `public/sw.js` intercepts `POST /share-target`, stores the payload
 *   in IndexedDB (`relay-share-target`), and redirects to `/?shared=<id>#/new`.
 * - iPhone Apple Shortcut: POSTs to `POST /api/share-intake` with a dedicated revocable Bearer token
 *   and opens `/?intake=<id>#/new`; this page claims it once while signed in via `POST /api/share-intake/:id/claim`.
 *
 * Pure helpers live here so they are unit-tested without a DOM (`test/shareTarget-web.test.ts`).
 */
import { formatSharedPrompt } from '../shared/shareIntake';
import type { ShareIntakePayload } from '../shared/types';
import { isAppWindow } from './update';

export const SHARE_DB_NAME = 'relay-share-target';
export const SHARE_STORE_NAME = 'shares';
export const SHARE_QUERY_PARAMS = ['shared', 'intake', 'share_error'] as const;

export type ShareLaunch = { kind: 'shared'; id: string } | { kind: 'intake'; id: string } | { kind: 'error'; reason: string };

export type StoredBrowserFile = File | { name: string; type?: string; data: ArrayBuffer | Uint8Array };

export interface BrowserShareRecord {
  id: string;
  createdAt: number;
  title?: string;
  text?: string;
  url?: string;
  files?: StoredBrowserFile[];
}

export interface ClaimedShare {
  source: 'android' | 'ios';
  files: File[];
  prompt: string;
}

export type ClaimShareResult =
  { ok: true; data: ClaimedShare } | { ok: false; reason: 'missing' | 'empty' | 'sw' | 'too_large' | 'failed'; message?: string };

/** Extracts a pending share launch from `window.location.search`, or null when none is present. */
export function parseShareLaunchParams(search: string): ShareLaunch | null {
  const params = new URLSearchParams(search);
  const shared = params.get('shared')?.trim();
  if (shared) return { kind: 'shared', id: shared };
  const intake = params.get('intake')?.trim();
  if (intake) return { kind: 'intake', id: intake };
  const err = params.get('share_error')?.trim();
  if (err) return { kind: 'error', reason: err };
  return null;
}

/** Removes share launch query parameters from a URL while preserving hash routes and unrelated params. */
export function stripShareLaunchParams(href: string): string {
  const u = new URL(href);
  let changed = false;
  for (const key of SHARE_QUERY_PARAMS) {
    if (u.searchParams.has(key)) {
      u.searchParams.delete(key);
      changed = true;
    }
  }
  return changed ? u.href : href;
}

/** Decodes a base64 string into a Uint8Array in browsers and Node test environments. */
export function decodeBase64Bytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

/** Converts staged files returned by `POST /api/share-intake/:id/claim` into browser `File` objects. */
export function filesFromIntake(intake: Pick<ShareIntakePayload, 'files'>): File[] {
  return intake.files.map((f) => {
    const bytes = decodeBase64Bytes(f.data);
    return new File([bytes.buffer as ArrayBuffer], f.name, { type: f.mimeType || 'application/octet-stream' });
  });
}

/** Proactively registers `/sw.js` in secure browser contexts so Android PWA `POST /share-target` works before notifications are turned on. */
export async function registerShareServiceWorker(): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  if (!('serviceWorker' in navigator) || !window.isSecureContext || isAppWindow(navigator.userAgent)) return false;
  try {
    await navigator.serviceWorker.register('/sw.js', { scope: '/' });
    return true;
  } catch {
    return false;
  }
}

/** Whether `/sw.js` is currently active and ready to intercept Android PWA shares. */
export async function isShareSwReady(): Promise<boolean> {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  if (!('serviceWorker' in navigator) || !window.isSecureContext || isAppWindow(navigator.userAgent)) return false;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    return Boolean(reg?.active);
  } catch {
    return false;
  }
}

/** Reads and deletes a single-use browser share payload saved by `public/sw.js` in IndexedDB. */
export async function claimBrowserShare(id: string): Promise<BrowserShareRecord | undefined> {
  if (typeof indexedDB === 'undefined') return undefined;
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(SHARE_STORE_NAME)) {
        req.result.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB unavailable'));
  });
  try {
    return await new Promise<BrowserShareRecord | undefined>((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SHARE_STORE_NAME);
      const getReq = store.get(id);
      let record: BrowserShareRecord | undefined;
      getReq.onsuccess = () => {
        record = getReq.result as BrowserShareRecord | undefined;
        if (record) store.delete(id);
      };
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error ?? new Error('Failed to read shared payload'));
      tx.onabort = () => reject(tx.error ?? new Error('Share read aborted'));
    });
  } finally {
    db.close();
  }
}

const inFlightClaims = new Map<string, Promise<ClaimShareResult>>();

/** Clears the in-flight claim deduplication map (tests only). */
export function resetShareClaimCache(): void {
  inFlightClaims.clear();
}

/**
 * Claims an incoming share launch once (deduplicated across React StrictMode double-effects).
 */
export function claimPendingShare(
  launch: ShareLaunch,
  deps: {
    claimIntake: (id: string) => Promise<ShareIntakePayload>;
    claimBrowser?: (id: string) => Promise<BrowserShareRecord | undefined>;
  },
): Promise<ClaimShareResult> {
  if (launch.kind === 'error') {
    if (launch.reason === 'empty') return Promise.resolve({ ok: false, reason: 'empty' });
    if (launch.reason === 'sw') return Promise.resolve({ ok: false, reason: 'sw' });
    if (launch.reason === 'too_large') return Promise.resolve({ ok: false, reason: 'too_large' });
    return Promise.resolve({ ok: false, reason: 'failed' });
  }
  const key = `${launch.kind}:${launch.id}`;
  const existing = inFlightClaims.get(key);
  if (existing) return existing;

  const task = (async (): Promise<ClaimShareResult> => {
    try {
      if (launch.kind === 'shared') {
        const record = await (deps.claimBrowser ?? claimBrowserShare)(launch.id);
        if (!record) return { ok: false, reason: 'missing' };
        const files: File[] = [];
        for (const item of record.files ?? []) {
          if (!item) continue;
          if (typeof File !== 'undefined' && item instanceof File) {
            files.push(item);
          } else if ('data' in item && item.data) {
            const bytes = item.data instanceof Uint8Array ? item.data.slice() : new Uint8Array(item.data);
            files.push(new File([bytes], item.name || 'shared-file', { type: item.type || 'application/octet-stream' }));
          }
        }
        const prompt = formatSharedPrompt({ title: record.title, text: record.text, url: record.url });
        if (!files.length && !prompt) return { ok: false, reason: 'empty' };
        return { ok: true, data: { source: 'android', files, prompt } };
      }
      const intake = await deps.claimIntake(launch.id);
      const files = filesFromIntake(intake);
      const prompt = formatSharedPrompt({ title: intake.title, text: intake.text, url: intake.url });
      if (!files.length && !prompt) return { ok: false, reason: 'empty' };
      return { ok: true, data: { source: 'ios', files, prompt } };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, reason: 'failed', message };
    }
  })();

  inFlightClaims.set(key, task);
  return task;
}

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

/*
 * The service worker (src/web/public/sw.js), run as a browser would load it, with a stand-in `self`:
 * what it shows for a push, and where a click on a notification goes.
 */

const SOURCE = readFileSync(join(__dirname, '..', 'src', 'web', 'public', 'sw.js'), 'utf8');
const ORIGIN = 'https://relay.tail1234.ts.net';

interface FakeClient {
  url: string;
  focused: boolean;
  visibilityState: 'visible' | 'hidden';
  messages: unknown[];
  postMessage(m: unknown): void;
  focus(): Promise<FakeClient>;
  focusedTimes: number;
}

function client(o: Partial<Pick<FakeClient, 'focused' | 'visibilityState'>> = {}): FakeClient {
  const c: FakeClient = {
    url: `${ORIGIN}/`,
    focused: o.focused ?? false,
    visibilityState: o.visibilityState ?? 'hidden',
    messages: [],
    focusedTimes: 0,
    postMessage: (m) => void c.messages.push(m),
    focus: async () => {
      c.focusedTimes++;
      return c;
    },
  };
  return c;
}

function createFakeIndexedDb(initial: Record<string, unknown>[] = []) {
  const rows = new Map<string, Record<string, unknown>>(initial.map((r) => [String(r.id), r]));
  const fakeIndexedDB = {
    open: () => {
      const req: Record<string, unknown> = { result: null };
      queueMicrotask(() => {
        const store = {
          put: (val: Record<string, unknown>) => {
            rows.set(String(val.id), val);
          },
          openCursor: () => {
            const creq: Record<string, unknown> = { result: null };
            const keys = [...rows.keys()];
            let idx = 0;
            const step = () => {
              if (idx >= keys.length) {
                creq.result = null;
                (creq.onsuccess as (() => void) | undefined)?.();
                return;
              }
              const k = keys[idx++]!;
              creq.result = {
                value: rows.get(k),
                delete: () => rows.delete(k),
                continue: () => queueMicrotask(step),
              };
              (creq.onsuccess as (() => void) | undefined)?.();
            };
            queueMicrotask(step);
            return creq;
          },
        };
        const db = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => store,
          transaction: () => {
            const tx: Record<string, unknown> = {
              objectStore: () => store,
            };
            // Wait a couple ticks so cursor pruning + put finish before completing.
            setTimeout(() => (tx.oncomplete as (() => void) | undefined)?.(), 10);
            return tx;
          },
          close: () => undefined,
        };
        req.result = db;
        (req.onupgradeneeded as (() => void) | undefined)?.();
        (req.onsuccess as (() => void) | undefined)?.();
      });
      return req;
    },
  };
  return { rows, fakeIndexedDB };
}

function worker(windows: FakeClient[] = [], initialShares: Record<string, unknown>[] = []) {
  const handlers = new Map<string, (e: unknown) => void>();
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const subscribed: unknown[] = [];
  const idb = createFakeIndexedDb(initialShares);
  const self = {
    location: { origin: ORIGIN },
    crypto: { randomUUID: () => 'sw-share-uuid-1' },
    addEventListener: (type: string, fn: (e: unknown) => void) => void handlers.set(type, fn),
    skipWaiting: () => Promise.resolve(),
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }),
      pushManager: { subscribe: async (options: unknown) => void subscribed.push(options) },
    },
    clients: {
      claim: () => Promise.resolve(),
      matchAll: async () => windows,
      openWindow: async (url: string) => void opened.push(url),
    },
  };
  runInNewContext(SOURCE, { self, URL, Response, indexedDB: idb.fakeIndexedDB });
  /** Fires an event and waits for what it asked to be waited for. */
  const fire = async (type: string, event: Record<string, unknown>) => {
    const waits: Promise<unknown>[] = [];
    handlers.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => void waits.push(p) });
    await Promise.all(waits);
  };
  return { handlers, shown, opened, subscribed, shareRows: idb.rows, fire };
}

const pushEvent = (data: unknown) => ({ data: { json: () => (typeof data === 'string' ? JSON.parse(data) : data) } });

describe('the service worker', () => {
  it('listens for push, notifications, and scoped share-target fetches only', () => {
    expect([...worker().handlers.keys()].sort()).toEqual([
      'activate',
      'fetch',
      'install',
      'notificationclick',
      'push',
      'pushsubscriptionchange',
    ]);
  });

  it('ignores non-share-target and cross-origin fetches without calling respondWith', () => {
    const w = worker();
    const fetchHandler = w.handlers.get('fetch')!;
    const calls: unknown[] = [];
    const respondWith = (p: unknown) => calls.push(p);

    fetchHandler({ request: { method: 'GET', url: `${ORIGIN}/` }, respondWith });
    fetchHandler({ request: { method: 'GET', url: `${ORIGIN}/share-target` }, respondWith });
    fetchHandler({ request: { method: 'POST', url: `${ORIGIN}/api/conversations` }, respondWith });
    fetchHandler({ request: { method: 'POST', url: 'https://evil.example/share-target' }, respondWith });

    expect(calls).toEqual([]);
  });

  it('handles same-origin POST /share-target, prunes stale entries, enforces size limits, and redirects with absolute URLs', async () => {
    const w = worker([], [{ id: 'stale-old', createdAt: Date.now() - 20 * 60 * 1000, files: [] }]);
    const fetchHandler = w.handlers.get('fetch')!;
    const runShare = async (formDataFn: () => Promise<FormData>) => {
      let responsePromise: Promise<Response> | undefined;
      fetchHandler({
        request: { method: 'POST', url: `${ORIGIN}/share-target`, formData: formDataFn },
        respondWith: (p: Promise<Response>) => {
          responsePromise = p;
        },
      });
      expect(responsePromise).toBeDefined();
      return responsePromise!;
    };

    // 1. Happy path: stores portable ArrayBuffer record, prunes stale entry, and redirects 303 with absolute URL.
    const fd = new FormData();
    fd.append('title', 'Field photo');
    fd.append('text', 'Check wiring');
    fd.append('files', new File([new Uint8Array([1, 2, 3, 4])], 'wiring.png', { type: 'image/png' }));
    const okRes = await runShare(async () => fd);
    expect(okRes.status).toBe(303);
    expect(okRes.headers.get('location')).toBe(`${ORIGIN}/?shared=sw-share-uuid-1#/new`);
    expect(w.shareRows.has('stale-old')).toBe(false);
    const saved = w.shareRows.get('sw-share-uuid-1') as {
      title: string;
      text: string;
      files: { name: string; type: string; data: ArrayBuffer }[];
    };
    expect(saved.title).toBe('Field photo');
    expect(saved.text).toBe('Check wiring');
    expect(saved.files).toHaveLength(1);
    expect(saved.files[0]!.name).toBe('wiring.png');
    expect(new Uint8Array(saved.files[0]!.data)).toEqual(new Uint8Array([1, 2, 3, 4]));

    // 2. Empty share redirects to share_error=empty.
    const emptyRes = await runShare(async () => new FormData());
    expect(emptyRes.status).toBe(303);
    expect(emptyRes.headers.get('location')).toBe(`${ORIGIN}/?share_error=empty#/new`);

    // 3. Oversized file (> 20 MB) is rejected BEFORE calling arrayBuffer() and redirects to share_error=too_large.
    let arrayBufferCalled = false;
    const fakeBigFile = {
      name: 'huge.mov',
      type: 'video/quicktime',
      size: 25 * 1024 * 1024,
      arrayBuffer: async () => {
        arrayBufferCalled = true;
        return new ArrayBuffer(0);
      },
    };
    const bigRes = await runShare(
      async () =>
        ({
          get: () => null,
          getAll: () => [fakeBigFile],
        }) as unknown as FormData,
    );
    expect(bigRes.status).toBe(303);
    expect(bigRes.headers.get('location')).toBe(`${ORIGIN}/?share_error=too_large#/new`);
    expect(arrayBufferCalled).toBe(false);

    // 4. FormData parse failure redirects to share_error=failed.
    const failRes = await runShare(async () => {
      throw new Error('corrupt multipart');
    });
    expect(failRes.status).toBe(303);
    expect(failRes.headers.get('location')).toBe(`${ORIGIN}/?share_error=failed#/new`);
  });

  it('shows every push as the server wrote it, with its tag, sound and link', async () => {
    const w = worker();
    await w.fire(
      'push',
      pushEvent({ title: 'Fix login', body: 'Claude finished replying', tag: 'relay-c1', url: '/#/c/c1', silent: true }),
    );
    expect(w.shown).toEqual([
      {
        title: 'Fix login',
        options: {
          body: 'Claude finished replying',
          tag: 'relay-c1',
          renotify: true,
          silent: true,
          icon: '/icons/icon-192.png',
          data: { url: `${ORIGIN}/#/c/c1` },
        },
      },
    ]);
  });

  it('shows a notification also for a push it cannot read, and links only to its own site', async () => {
    const w = worker();
    await w.fire('push', { data: { json: () => JSON.parse('not json') } });
    await w.fire('push', { data: null });
    await w.fire('push', pushEvent({ title: 42, url: 'https://evil.example/' }));
    expect(w.shown.map((n) => [n.title, n.options.body, n.options.tag, (n.options.data as { url: string }).url])).toEqual([
      ['Harness Relay', '', undefined, `${ORIGIN}/`],
      ['Harness Relay', '', undefined, `${ORIGIN}/`],
      ['Harness Relay', '', undefined, `${ORIGIN}/`],
    ]);
  });

  it('opens the chat of a clicked notification in a window it has, the focused one first, or in a new one', async () => {
    const close = () => undefined;
    const notification = { close, data: { url: `${ORIGIN}/#/c/c1` } };
    const hidden = client();
    const focused = client({ focused: true, visibilityState: 'visible' });
    const w = worker([hidden, focused]);
    await w.fire('notificationclick', { notification });
    expect(focused.messages).toEqual([{ type: 'relay:open', url: `${ORIGIN}/#/c/c1` }]);
    expect(focused.focusedTimes).toBe(1);
    expect(hidden.messages).toEqual([]);

    const none = worker([]);
    await none.fire('notificationclick', { notification: { close, data: { url: 'https://evil.example/' } } });
    expect(none.opened).toEqual([`${ORIGIN}/`]);
  });

  it('subscribes again with the same key when the push service replaced the subscription', async () => {
    const w = worker();
    const options = { userVisibleOnly: true, applicationServerKey: new Uint8Array([4, 1, 2]) };
    await w.fire('pushsubscriptionchange', { oldSubscription: { options } });
    await w.fire('pushsubscriptionchange', {});
    expect(w.subscribed).toEqual([options]);
  });
});

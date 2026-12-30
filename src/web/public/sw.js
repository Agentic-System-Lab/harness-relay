// Harness Relay's service worker:
// 1. Shows push notifications the server sends when agents finish or need the user
//    (src/server/push.ts, src/server/alerts.ts), and opens the chat when one is clicked.
// 2. Intercepts Android / Chromium PWA Web Share Target POSTs to `/share-target`, stores the
//    shared files and text temporarily in IndexedDB (`relay-share-target`), and redirects to
//    `/?shared=<id>#/new` so the signed-in page attaches them to New chat without touching the server.
// Every other page and API request passes straight through to the server untouched (nothing cached offline).
// Written by hand, not built: copied into the build as-is, like the rest of public/.

const SHARE_DB = 'relay-share-target';
const SHARE_STORE = 'shares';
const SHARE_TTL_MS = 15 * 60 * 1000;
const SHARE_MAX_FILES = 10;
const SHARE_MAX_FILE_BYTES = 20 * 1024 * 1024;
const SHARE_MAX_TOTAL_BYTES = 50 * 1024 * 1024;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

/** A link to this site only (the chat's route), else its start page. */
function sameSite(url) {
  try {
    const u = new URL(typeof url === 'string' ? url : '/', self.location.origin);
    return u.origin === self.location.origin ? u.href : self.location.origin + '/';
  } catch {
    return self.location.origin + '/';
  }
}

function shareRedirect(path) {
  return Response.redirect(new URL(path, self.location.origin).href, 303);
}

function openShareDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE)) {
        db.createObjectStore(SHARE_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
  });
}

async function storeSharedPayload(record) {
  const db = await openShareDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE, 'readwrite');
      const store = tx.objectStore(SHARE_STORE);
      const cutoff = Date.now() - SHARE_TTL_MS;
      const cursorReq = store.openCursor();
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          const val = cursor.value;
          if (!val || typeof val.createdAt !== 'number' || val.createdAt < cutoff) {
            cursor.delete();
          }
          cursor.continue();
        }
      };
      store.put(record);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to save share'));
      tx.onabort = () => reject(tx.error || new Error('Share transaction aborted'));
    });
  } finally {
    db.close();
  }
}

function makeShareId() {
  if (self.crypto && typeof self.crypto.randomUUID === 'function') return self.crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

async function handleShareTarget(request) {
  try {
    const formData = await request.formData();
    const asText = (key) => {
      const v = formData.get(key);
      return typeof v === 'string' ? v.trim() : '';
    };
    const title = asText('title');
    const text = asText('text');
    const url = asText('url');
    const rawFiles = formData.getAll('files');
    const files = [];
    let totalBytes = 0;
    for (const item of rawFiles) {
      if (item && typeof item === 'object' && typeof item.arrayBuffer === 'function' && item.size > 0) {
        if (item.size > SHARE_MAX_FILE_BYTES) {
          return shareRedirect('/?share_error=too_large#/new');
        }
        if (totalBytes + item.size > SHARE_MAX_TOTAL_BYTES) {
          return shareRedirect('/?share_error=too_large#/new');
        }
        const data = await item.arrayBuffer();
        if (data.byteLength > SHARE_MAX_FILE_BYTES || totalBytes + data.byteLength > SHARE_MAX_TOTAL_BYTES) {
          return shareRedirect('/?share_error=too_large#/new');
        }
        totalBytes += data.byteLength;
        files.push({
          name: typeof item.name === 'string' && item.name ? item.name : 'shared-file',
          type: typeof item.type === 'string' && item.type ? item.type : 'application/octet-stream',
          data,
        });
        if (files.length >= SHARE_MAX_FILES) break;
      }
    }
    if (!files.length && !title && !text && !url) {
      return shareRedirect('/?share_error=empty#/new');
    }
    const id = makeShareId();
    await storeSharedPayload({
      id,
      createdAt: Date.now(),
      title,
      text,
      url,
      files,
    });
    return shareRedirect(`/?shared=${encodeURIComponent(id)}#/new`);
  } catch {
    return shareRedirect('/?share_error=failed#/new');
  }
}

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'POST') return;
  let u;
  try {
    u = new URL(event.request.url);
  } catch {
    return;
  }
  if (u.origin !== self.location.origin || u.pathname !== '/share-target') return;
  event.respondWith(handleShareTarget(event.request));
});

// Every push shows a notification, right away: Safari takes a subscription away whose pushes show
// none. The server sends none to a browser whose Harness Relay page is in front: that page tells it.
self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  const text = (v) => (typeof v === 'string' ? v : '');
  const tag = text(data.tag);
  event.waitUntil(
    self.registration.showNotification(text(data.title) || 'Harness Relay', {
      body: text(data.body),
      ...(tag ? { tag, renotify: true } : {}),
      silent: data.silent === true,
      icon: '/icons/icon-192.png',
      data: { url: sameSite(data.url) },
    }),
  );
});

// Clicked: a window of Harness Relay comes forward and opens the chat (the page follows the message),
// or a new one opens on it.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = sameSite(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      const client = windows.find((c) => c.focused) || windows.find((c) => c.visibilityState === 'visible') || windows[0];
      if (!client) return self.clients.openWindow(url);
      client.postMessage({ type: 'relay:open', url });
      return client.focus();
    })(),
  );
});

// The push service replaced the subscription (Firefox does now and then): subscribed again with the
// same key. The page gives the server the new one when it is next opened (it checks at each start).
self.addEventListener('pushsubscriptionchange', (event) => {
  const options = event.oldSubscription && event.oldSubscription.options;
  if (!options) return;
  event.waitUntil(self.registration.pushManager.subscribe(options).catch(() => undefined));
});

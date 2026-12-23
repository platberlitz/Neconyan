const NN_CACHE_PREFIX = 'neconyan-cache-';
// Style changes need no edit here: the server labels each file and removeOlderCopies() drops the copy it replaces.
// Change this name only when the way entries are stored changes.
const NN_STATIC_CACHE = `${NN_CACHE_PREFIX}20261223-automatic-labels-static`;
const NN_FRONTEND_ASSET_PREFIX = '/frontend-assets/';
const NN_NOTIFICATION_STATE_CACHE = 'neconyan-notification-preferences';

async function notificationPreferences() {
    const cache = await caches.open(NN_NOTIFICATION_STATE_CACHE);
    const response = await cache.match('/__neconyan_notification_preferences');
    return response ? response.json() : {};
}

self.addEventListener('push', event => {
    event.waitUntil((async () => {
        let message;
        try { message = event.data?.json(); } catch { return; }
        const preferences = await notificationPreferences();
        if (!preferences.enabled || preferences.owner !== message?.owner || preferences.device !== message?.device) return;
        await self.registration.showNotification(String(message.title || 'Neconyan').slice(0, 80), {
            body: String(message.body || '').slice(0, 240), tag: String(message.id || '').slice(0, 128),
            icon: '/img/neconyan-icon-192.png', data: { owner: message.owner, device: message.device },
        });
    })());
});

self.addEventListener('notificationclick', event => {
    event.notification.close();
    event.waitUntil((async () => {
        const preferences = await notificationPreferences();
        if (!preferences.enabled || preferences.owner !== event.notification.data?.owner || preferences.device !== event.notification.data?.device) return;
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        const existing = windows.find(client => new URL(client.url).origin === self.location.origin);
        if (existing) await existing.focus();
        else await self.clients.openWindow('/');
    })());
});
const NN_HASHED_FRONTEND_ASSET_RE = /-[a-f0-9]{8,}\.[a-z0-9]+$/i;

const NN_STALE_WHILE_REVALIDATE_PREFIXES = Object.freeze([
    '/lib/',
    '/css/',
    '/img/',
    '/webfonts/',
]);

function isSameOrigin(url) {
    return url.origin === self.location.origin;
}

function shouldStaleWhileRevalidate(url) {
    // Unlabelled files keep the same URL across updates. Let the HTTP cache
    // revalidate them before use instead of serving a previous APK's copy once.
    return url.searchParams.has('v') && NN_STALE_WHILE_REVALIDATE_PREFIXES.some(prefix => url.pathname.startsWith(prefix));
}

function shouldCacheFirstVersioned(url) {
    // Stylesheets and libraries carry a fresh ?v= label whenever their contents
    // change, so their cached copy needs no revalidation on every page load.
    // Images and fonts keep the safer stale-while-revalidate path.
    return url.searchParams.has('v')
        && (url.pathname.startsWith('/lib/') || url.pathname.startsWith('/css/'));
}

function isFrontendAsset(url) {
    return url.pathname.startsWith(NN_FRONTEND_ASSET_PREFIX);
}

function shouldCacheFirst(url) {
    return isFrontendAsset(url) && NN_HASHED_FRONTEND_ASSET_RE.test(url.pathname);
}

function isCacheableResponse(response) {
    return response && response.ok && response.type === 'basic';
}

async function putCache(cache, request, response) {
    // Never cache responses that followed a redirect (e.g. a sign-in page that
    // landed under another URL) or that the server marked as non-storable.
    if (!isCacheableResponse(response) || response.redirected || (response.headers.get('Cache-Control') || '').includes('no-store')) {
        return;
    }

    await cache.put(request, response.clone());
}

async function staleWhileRevalidate(request) {
    const cache = await caches.open(NN_STATIC_CACHE);
    const cachedResponse = await cache.match(request);
    const freshResponse = fetch(request)
        .then((response) => {
            // Revalidated files often come back as 304s with the same ETag. Rewriting
            // the cache entry then costs a write per stylesheet on every reload.
            const etag = response.headers.get('ETag');
            const cachedEtag = cachedResponse?.headers?.get?.('ETag');
            if (!etag || etag !== cachedEtag) {
                putCache(cache, request, response).catch((error) => {
                    console.debug('Neconyan service worker skipped static cache update.', error);
                });
            }

            return response;
        })
        .catch((error) => {
            if (cachedResponse) {
                return cachedResponse;
            }

            throw error;
        });

    return cachedResponse || freshResponse;
}

async function cacheFirst(request) {
    const cache = await caches.open(NN_STATIC_CACHE);
    const cachedResponse = await cache.match(request);

    if (cachedResponse) {
        return cachedResponse;
    }

    const response = await fetch(request);
    await putCache(cache, request, response).catch((error) => {
        console.debug('Neconyan service worker skipped immutable cache update.', error);
    });
    // Not awaited, so tidying never holds up the page.
    removeOlderCopies(cache, request).catch((error) => {
        console.debug('Neconyan service worker kept an older cached copy.', error);
    });
    return response;
}

function getAssetName(url) {
    const { pathname } = new URL(url);
    return pathname.startsWith(NN_FRONTEND_ASSET_PREFIX) ? pathname.replace(/-[a-f0-9]{8,}(\.[a-z0-9]+)$/i, '$1') : pathname;
}

async function removeOlderCopies(cache, request) {
    const name = getAssetName(request.url);
    const older = (await cache.keys()).filter(entry => entry.url !== request.url && getAssetName(entry.url) === name);
    await Promise.all(older.map(entry => cache.delete(entry)));
}

self.addEventListener('install', () => {
    self.skipWaiting();
});

// Neconyan: iOS WebKit keeps the current page controlled by this service worker until the
// page unloads, even after registration.unregister(). Without this the SW would re-populate
// its caches during the pre-reload window and the reload navigation itself, undoing a cache
// clear. The page posts { type: 'NN_CLEAR_CACHES' } and waits for the matching reply before
// reloading.
async function deleteNeconyanCaches() {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames
        .filter(cacheName => cacheName.startsWith(NN_CACHE_PREFIX))
        .map(cacheName => caches.delete(cacheName)));
}

self.addEventListener('message', (event) => {
    const messageType = event.data?.type;
    if (messageType !== 'NN_CLEAR_CACHES') {
        return;
    }

    event.waitUntil((async () => {
        let ok = true;
        try {
            await deleteNeconyanCaches();
        } catch (error) {
            console.error('Neconyan service worker failed to clear caches on request.', error);
            ok = false;
        }

        const port = event.ports?.[0];
        if (port) {
            port.postMessage({ type: 'NN_CLEAR_CACHES_DONE', ok });
        }
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const cacheNames = await caches.keys();
        await Promise.all(cacheNames
            .filter(cacheName => cacheName.startsWith(NN_CACHE_PREFIX) && cacheName !== NN_STATIC_CACHE)
            .map(cacheName => caches.delete(cacheName)));
        await self.clients.claim();
    })());
});

self.addEventListener('fetch', (event) => {
    const { request } = event;

    if (request.method !== 'GET') {
        return;
    }

    const url = new URL(request.url);
    // Security policy must come from a fresh server response, never an offline or reconstructed response.
    if (url.pathname === '/sandbox/card-script' || url.pathname.startsWith('/sandbox/card-script/')) return;

    // Documents must reach the server so an offline cache cannot undo logout.
    if (request.mode === 'navigate' || url.pathname === '/' || url.pathname.endsWith('.html')) return;

    if (!isSameOrigin(url)) {
        return;
    }

    if (isFrontendAsset(url) && !shouldCacheFirst(url)) {
        return;
    }

    if (shouldCacheFirst(url) || shouldCacheFirstVersioned(url)) {
        event.respondWith(cacheFirst(request));
        return;
    }

    if (shouldStaleWhileRevalidate(url)) {
        event.respondWith(staleWhileRevalidate(request));
    }
    // Everything else, including unhashed application .js/.mjs modules and unversioned
    // stylesheets, is left to the browser HTTP cache, which revalidates them with the
    // server, so the service worker does not rewrite a cache entry on every reload.
});

const SHELL_CACHE = 'songbird-shell-v__SW_VERSION__'
// Artwork seen while browsing: capped, oldest first out. Same names as
// app/lib/artwork.ts (BROWSE_ARTWORK_CACHE, OFFLINE_ARTWORK_CACHE).
const ARTWORK_CACHE = 'songbird-artwork-v1'
// Artwork stored on purpose for offline songs: never trimmed here.
const SAVED_ARTWORK_CACHE = 'songbird-artwork-saved-v1'
// Newest entries win: cache.keys() lists oldest first, so the front is trimmed.
const ARTWORK_MAX_ENTRIES = 2000
// cache.keys() is O(n), so trim once per this many puts, not on every one.
const ARTWORK_TRIM_EVERY = 25
let artworkPuts = 0
async function trimCache(cache, max) {
    const keys = await cache.keys()
    await Promise.all(keys.slice(0, Math.max(0, keys.length - max)).map(k => cache.delete(k)))
}
// Art is a whole picture or nothing: a partial (206) or an empty answer is never stored
// and never served, because an <img> given one shows a white square, not the stand-in.
function usableArt(response) {
    return !!response && response.ok && response.status !== 206 && response.headers.get('content-length') !== '0'
}
function storeArtwork(cache, request, response) {
    if (!usableArt(response)) return Promise.resolve()
    return cache.put(request, response).then(() => {
        const href = new URL(request.url || request, self.location.origin)
        const m = STEM_RE.exec(href.pathname)
        if (m) stemIndex.get(ARTWORK_CACHE)?.stems.set(m[1], href.href)
        artworkPuts += 1
        if (artworkPuts % ARTWORK_TRIM_EVERY === 0) {
            stemIndex.delete(ARTWORK_CACHE)
            return trimCache(cache, ARTWORK_MAX_ENTRIES)
        }
    })
}
// Saved copies win over browsed ones.
async function matchArtwork(request) {
    const saved = await caches.open(SAVED_ARTWORK_CACHE)
    const hit = await saved.match(request)
    if (usableArt(hit)) return hit
    const browse = await caches.open(ARTWORK_CACHE)
    const browsed = await browse.match(request)
    return usableArt(browsed) ? browsed : undefined
}
// The same song's art of the same size at any version, for when the asked-for version
// is not stored and cannot be fetched (offline, or the server down). Art saved before
// versions existed has no version in its url; older versions stay until the page
// replaces them. Saved copies first, then the newest browsed one.
// Listing a cache's keys is O(entries), so each cache is indexed once (stem -> newest key)
// and kept while the worker lives. A copy the page stored after that is missing, so a miss
// rebuilds the index, at most once per REINDEX_MS. Mirrors app/lib/offline.ts.
const REINDEX_MS = 5000
const stemIndex = new Map()
const STEM_RE = /^(\/v1\/songs\/[^/]+\/artwork\/[^/]+)(\/[^/]+)?$/
async function buildIndex(name) {
    const cache = await caches.open(name)
    const stems = new Map()
    // keys() lists oldest first, so a later key of the same stem is the newer version.
    for (const key of await cache.keys()) {
        const m = STEM_RE.exec(new URL(key.url, self.location.origin).pathname)
        if (m) stems.set(m[1], key.url)
    }
    const index = { built: Date.now(), stems }
    stemIndex.set(name, index)
    return index
}
async function indexedKey(name, stem) {
    let index = stemIndex.get(name) || await buildIndex(name)
    const hit = index.stems.get(stem)
    if (hit) return hit
    if (Date.now() - index.built < REINDEX_MS) return undefined
    index = await buildIndex(name)
    return index.stems.get(stem)
}
async function matchArtworkAnyVersion(request) {
    const m = STEM_RE.exec(new URL(request.url).pathname)
    if (!m) return undefined
    for (const name of [SAVED_ARTWORK_CACHE, ARTWORK_CACHE]) {
        const key = await indexedKey(name, m[1])
        if (!key) continue
        const found = await (await caches.open(name)).match(key)
        if (usableArt(found)) return found
        stemIndex.get(name)?.stems.delete(m[1]) // trimmed or replaced since it was indexed
    }
}
// Unlike the shell cache, this name is not versioned with the app. Rename it when
// copies already stored under the old name must go: activate deletes every cache
// that is not in its keep list.
const API_CACHE = 'songbird-api-v2'
const CACHED_API_PATHS = ['/v1/player/state', '/v1/songs/library', '/v1/library']
const SHELL_PAGES = ['/offline', '/', '/library']
// How long a page navigation waits for the network before a stored copy is shown.
const NAV_PATIENCE_MS = 3000

// Every library tab is the one /library page; the tab lives in the query
// (?view=albums). Offline, a tab address with no stored copy of its own is
// answered with the stored /library, which reads the tab from the address.
function libraryShellFor(request) {
    const url = new URL(request.url)
    return url.pathname === '/library' ? caches.match('/library') : Promise.resolve(undefined)
}
// Stored with the pages: the lock screen's music note for a song with no stored art, offline.
const SHELL_ASSETS = ['/icon-no-art.png']
const ART_CHECK_HEADER = 'x-songbird-art-check'

// Stores each shell page on its own. A page the server answers with a redirect
// (signed out, /library goes to the sign-in page) or an error is skipped, not
// stored under the wrong URL: addAll would store the sign-in page as /library, which
// a later offline launch then cannot use. Only /offline is required. It is the
// fallback for every page that is not stored, and activating without it would delete
// the previous version's copy and leave nothing to show, so an install that cannot
// get it fails and the previous version stays.
async function precacheShell() {
    const cache = await caches.open(SHELL_CACHE)
    const offline = await fetch('/offline')
    if (!storable(offline)) throw new Error('/offline could not be stored')
    await cache.put('/offline', offline)
    await Promise.all([...SHELL_PAGES.filter(path => path !== '/offline'), ...SHELL_ASSETS].map(async path => {
        try {
            const r = await fetch(path)
            if (storable(r)) await cache.put(path, r)
        } catch { /* stored on its first online visit instead */ }
    }))
}

// A success that did not come by redirect: a redirected answer is the sign-in page,
// not the page that was asked for.
function storable(r) {
    return r.ok && !r.redirected
}

self.addEventListener('install', event => {
    event.waitUntil(precacheShell())
    self.skipWaiting()
})

self.addEventListener('activate', event => {
    const keep = new Set([SHELL_CACHE, ARTWORK_CACHE, SAVED_ARTWORK_CACHE, API_CACHE])
    event.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => !keep.has(k)).map(k => caches.delete(k)))
        )
    )
    self.clients.claim()
})

self.addEventListener('fetch', event => {
    const url = new URL(event.request.url)

    // The player checking whether the server still has a song's art, as the lock screen will
    // ask for it: the OS's own fetch never reaches this worker, so a stored copy must not answer.
    if (event.request.headers?.get?.(ART_CHECK_HEADER)) {
        event.respondWith(fetch(event.request))
        return
    }

    // Artwork: check cache first, fall back to network, store on success
    // For /_next/image requests, also check the raw URL we pre-cached
    if (url.pathname.startsWith('/_next/image')) {
        event.respondWith(
            caches.open(ARTWORK_CACHE).then(async cache => {
                const cached = await matchArtwork(event.request)
                if (cached) return cached

                const rawUrl = url.searchParams.get('url')
                if (rawUrl) {
                    const rawCached = await matchArtwork(rawUrl)
                    if (rawCached) return rawCached
                }

                return fetch(event.request).then(r => {
                    if (r.ok) storeArtwork(cache, event.request, r.clone())
                    return r
                }).catch(async () => {
                    if (rawUrl) {
                        const rawCached = await matchArtwork(rawUrl)
                        if (rawCached) return rawCached
                    }
                    return Response.error()
                })
            })
        )
        return
    }

    // Local artwork API: cache-first, store on network success
    if (url.pathname.match(/^\/v1\/songs\/[^/]+\/artwork\//)) {
        event.respondWith(
            caches.open(ARTWORK_CACHE).then(async cache => {
                const cached = await matchArtwork(event.request)
                if (cached) return cached
                return fetch(event.request).then(async r => {
                    if (usableArt(r)) {
                        storeArtwork(cache, event.request, r.clone())
                        return r
                    }
                    return (await matchArtworkAnyVersion(event.request)) ?? (r.ok ? Response.error() : r)
                }).catch(async () => (await matchArtworkAnyVersion(event.request)) ?? Response.error())
            })
        )
        return
    }

    // Static JS/CSS chunks: cache-first (content-addressed in prod, safe to cache forever).
    // The shell's own files too: an install that could not fetch the no-art note stores it on
    // its first online request instead.
    if (url.pathname.startsWith('/_next/static/') || (url.origin === self.location.origin && SHELL_ASSETS.includes(url.pathname))) {
        event.respondWith(
            caches.open(SHELL_CACHE).then(async cache => {
                const cached = await cache.match(event.request)
                if (cached) return cached
                return fetch(event.request).then(r => {
                    if (r.ok) cache.put(event.request, r.clone())
                    return r
                }).catch(() => Response.error())
            })
        )
        return
    }

    // API data: network-first, serve stale when API is unreachable (502) or browser offline
    if (event.request.method === 'GET' && url.origin === self.location.origin && CACHED_API_PATHS.includes(url.pathname)) {
        event.respondWith(
            caches.open(API_CACHE).then(async cache => {
                try {
                    const r = await fetch(event.request)
                    if (storable(r)) {
                        cache.put(url.pathname, r.clone())
                        return r
                    }
                    if (r.status === 502) {
                        const c = await cache.match(url.pathname)
                        if (c) return new Response(c.body, { status: c.status, statusText: c.statusText, headers: [...c.headers.entries(), ['X-SW-Stale', '1']] })
                    }
                    return r
                } catch {
                    const c = await cache.match(url.pathname)
                    if (c) return new Response(c.body, { status: c.status, statusText: c.statusText, headers: [...c.headers.entries(), ['X-SW-Stale', '1']] })
                    return Response.error()
                }
            })
        )
        return
    }

    // Page navigations: network first, cache only on 200. On a weak signal the network can
    // take many seconds to answer, or never answer at all; the app stood blank all that
    // time. So a page this device has stored is shown if the network has not answered
    // within NAV_PATIENCE_MS, and the network's answer, when it comes, is stored for next
    // time. A page with no stored copy still waits for the network; one that fails falls
    // back to the stored copy or the offline page.
    if (event.request.mode === 'navigate') {
        let storing = Promise.resolve()
        const network = fetch(event.request).then(r => {
            if (storable(r)) {
                // Copied now, before the page starts reading the answer: a copy
                // made after the open below finds the body already in use, throws,
                // and nothing is stored.
                const copy = r.clone()
                storing = caches.open(SHELL_CACHE).then(cache => cache.put(event.request, copy)).catch(() => {})
            }
            return r
        })
        const stored = () => caches.match(event.request).then(c => c ?? libraryShellFor(event.request))
        const late = new Promise(resolve => setTimeout(resolve, NAV_PATIENCE_MS)).then(stored)
        // Kept alive until the network's answer is stored, even after a stored copy was shown.
        event.waitUntil(network.then(() => storing, () => {}))
        event.respondWith(
            Promise.race([network, late.then(c => c ?? network)])
                .catch(() => stored().then(c => c ?? caches.match('/offline')))
        )
        return
    }
})

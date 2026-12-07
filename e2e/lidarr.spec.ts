import type { Page, Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD, login } from './helpers'
import { routes } from './routes'

// The CI API runs without Lidarr, so these specs answer /v1/lidarr/* in the
// browser: a small fake that keeps requests between calls, like the API does.

const REQUEST_ROUTE = '/download/request'

type Req = Record<string, unknown> & { id: string; status: string; foreign_album_id: string }

function album(n: number, extra: Record<string, unknown> = {}) {
    return {
        foreign_album_id: `00000000-0000-0000-0000-00000000000${n}`,
        title: `Album ${n}`,
        artist: `Artist ${n}`,
        year: 1982,
        track_count: 9,
        cover_url: null,
        album_type: 'Album',
        request: null,
        in_songbird: null,
        ...extra,
    }
}

function request(id: string, extra: Record<string, unknown> = {}): Req {
    return {
        id,
        foreign_album_id: `mbid-${id}`,
        title: `Requested ${id}`,
        artist: 'Someone',
        year: 1982,
        cover_url: null,
        status: 'searching',
        reason: null,
        requested_by: 'me',
        from_lidarr: false,
        detail: {},
        album_id: null,
        tracks_total: 9,
        tracks_imported: 0,
        tracks_existing: 0,
        tracks_private: 0,
        last_search_at: null,
        last_check_at: null,
        created_at: '2026-12-06T10:00:00Z',
        updated_at: '2026-12-06T10:00:00Z',
        events: [
            { at: '2026-12-06T10:00:00Z', kind: 'requested', message: 'requested', data: {} },
            { at: '2026-12-06T10:00:01Z', kind: 'searched', message: 'searching the indexers', data: {} },
        ],
        ...extra,
    }
}

class FakeLidarr {
    enabled = true
    results: ReturnType<typeof album>[] = []
    requests: Req[] = []
    searchStatus = 200
    calls: string[] = []

    async install(page: Page) {
        await page.route('**/v1/lidarr/**', route => this.handle(route))
    }

    private json(route: Route, body: unknown, status = 200) {
        return route.fulfill({ status, json: body })
    }

    private async handle(route: Route) {
        const req = route.request()
        const url = new URL(req.url())
        const path = url.pathname.replace(/^.*\/v1\/lidarr/, '')
        const method = req.method()
        this.calls.push(`${method} ${path}`)
        if (path === '/enabled') return this.json(route, { enabled: this.enabled })
        if (!this.enabled) return this.json(route, { detail: 'not found' }, 404)
        if (path === '/search') {
            if (this.searchStatus !== 200) return this.json(route, { detail: 'busy' }, this.searchStatus)
            return this.json(route, { items: this.results })
        }
        if (path === '/requests' && method === 'GET') {
            return this.json(route, { total: this.requests.length, items: this.requests })
        }
        if (path === '/requests' && method === 'POST') {
            const { foreign_album_id } = req.postDataJSON()
            const made = request(`r${this.requests.length + 1}`, { foreign_album_id })
            this.requests.unshift(made)
            return this.json(route, made, 201)
        }
        const m = path.match(/^\/requests\/([^/]+)(\/(retry|check))?$/)
        const found = m && this.requests.find(r => r.id === m[1])
        if (!found) return this.json(route, { detail: 'request not found' }, 404)
        if (m![3] === 'retry') {
            Object.assign(found, { status: 'searching', reason: null, last_search_at: new Date().toISOString() })
            return this.json(route, found)
        }
        if (m![3] === 'check') {
            Object.assign(found, {
                status: 'failed',
                reason: 'all_rejected',
                last_check_at: new Date().toISOString(),
                detail: { releases_found: 4, rejections: [{ reason: 'too few seeders', count: 4 }], problem: '4 releases found, none usable: too few seeders (4)' },
            })
            return this.json(route, found)
        }
        return this.json(route, found)
    }
}

async function openRequestMode(page: Page) {
    await page.goto(REQUEST_ROUTE)
    await expect(page.getByTestId('download-search')).toHaveAttribute('data-mode', 'request', { timeout: 10000 })
}

async function searchFor(page: Page, words: string) {
    await page.getByTestId('download-search').fill(words)
    await page.getByRole('button', { name: 'search', exact: true }).click()
}

test.describe('lidarr album requests', () => {
    test.use({ authUser: 'download-user' })

    let fake: FakeLidarr
    test.beforeEach(async ({ page }) => {
        fake = new FakeLidarr()
        await fake.install(page)
        await login(page, DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
    })

    test('request mode is hidden when the API has no Lidarr', async ({ page }) => {
        fake.enabled = false
        await page.goto(routes.download)
        await expect(page.getByRole('button', { name: 'album', exact: true })).toBeVisible({ timeout: 10000 })
        await expect(page.getByRole('button', { name: 'request', exact: true })).toHaveCount(0)
    })

    test('request mode shows up and lists no requests yet', async ({ page }) => {
        await page.goto(routes.download)
        await page.getByRole('button', { name: 'request', exact: true }).click()
        await expect(page).toHaveURL(/\/download\/request/)
        await expect(page.getByTestId('lidarr-no-requests')).toBeVisible()
    })

    test('search shows albums with what songbird already has, and requesting one shows its status', async ({ page }) => {
        fake.results = [
            album(1),
            album(2, { request: { id: 'old', status: 'downloading' } }),
            album(3, { in_songbird: { album_id: 'a3', songs: 4 } }),
        ]
        await openRequestMode(page)
        await searchFor(page, 'thriller')
        const rows = page.getByTestId('lidarr-result')
        await expect(rows).toHaveCount(3)
        await expect(rows.nth(0)).toContainText('Album 1')
        await expect(rows.nth(0)).toContainText('1982 · Album · 9 tracks')
        await expect(rows.nth(1).getByTestId('lidarr-status')).toHaveText('downloading')
        await expect(rows.nth(2).getByTestId('lidarr-in-songbird')).toHaveText('4 songs on songbird')
        await rows.nth(0).getByTestId('lidarr-request').click()
        await expect(rows.nth(0).getByTestId('lidarr-status')).toHaveText('searching')
        expect(fake.calls).toContain('POST /requests')
    })

    test('a busy music search says so in plain words', async ({ page }) => {
        fake.searchStatus = 503
        await openRequestMode(page)
        await searchFor(page, 'thriller')
        await expect(page.getByTestId('lidarr-search-error')).toContainText('busy')
    })

    test('a download shows progress, speed, peers and problems', async ({ page }) => {
        fake.requests = [request('d1', {
            status: 'downloading',
            detail: {
                progress: 42, speed_bps: 2.5 * 1024 * 1024, peers: 5, seeders: 12, eta_s: 330,
                stalled: false, release: { title: 'Thriller.1982.FLAC', indexer: 'Knaben', size: 734003200 },
            },
        })]
        await openRequestMode(page)
        const card = page.getByTestId('lidarr-request-card')
        await expect(card.getByTestId('lidarr-progress')).toContainText('42%')
        await expect(card.getByTestId('lidarr-live')).toHaveText('2.5 MB/s · 5 peers · 12 seeders · 6 min left')
        await card.getByRole('button').first().click()
        await expect(card.getByTestId('lidarr-release')).toHaveText('Thriller.1982.FLAC · Knaben · 700 MB')
    })

    test('a partial album Lidarr would upgrade says why it is not searched', async ({ page }) => {
        fake.requests = [request('b1', {
            status: 'imported', album_id: 'alb-2', tracks_total: 12, tracks_imported: 3,
            detail: { partial: { have: 3, of: 12 }, search_blocked: 'searching could make Lidarr replace the tracks it has' },
        })]
        await openRequestMode(page)
        const card = page.getByTestId('lidarr-request-card')
        await card.getByRole('button').first().click()
        await expect(card.getByTestId('lidarr-search-blocked')).toContainText('replace the tracks it has')
        await expect(card.getByTestId('lidarr-retry')).toHaveCount(0)
        await expect(card.getByTestId('lidarr-open-album')).toBeVisible()
    })

    test('a stalled download explains why', async ({ page }) => {
        fake.requests = [request('s1', {
            status: 'downloading',
            detail: { progress: 10, peers: 0, stalled: true, problem: 'no peers to download from (0 seeders reported)' },
        })]
        await openRequestMode(page)
        await expect(page.getByTestId('lidarr-problem')).toHaveText('no peers to download from (0 seeders reported)')
    })

    test('a failed request gives its reason, its timeline, and a check that explains', async ({ page }) => {
        fake.requests = [request('f1', { status: 'failed', reason: 'no_releases', last_search_at: new Date().toISOString() })]
        await openRequestMode(page)
        const card = page.getByTestId('lidarr-request-card')
        await expect(card.getByTestId('lidarr-reason')).toContainText('No torrents found')
        await card.getByRole('button').first().click()
        await expect(card.getByTestId('lidarr-timeline').locator('li')).toHaveText([/requested/, /searching the indexers/])
        // searched moments ago: retry waits out the 30 minutes
        await expect(card.getByTestId('lidarr-retry')).toBeDisabled()
        await expect(card.getByTestId('lidarr-retry')).toHaveText(/retry in (29|30) min/)
        await card.getByTestId('lidarr-check').click()
        await expect(card.getByTestId('lidarr-rejections')).toContainText('4 × too few seeders')
        await expect(card.getByTestId('lidarr-check')).toBeDisabled()
    })

    test('retry searches again', async ({ page }) => {
        fake.requests = [request('f2', { status: 'failed', reason: 'download_failed' })]
        await openRequestMode(page)
        const card = page.getByTestId('lidarr-request-card')
        await card.getByRole('button').first().click()
        await card.getByTestId('lidarr-retry').click()
        await expect(card.getByTestId('lidarr-detail').getByTestId('lidarr-retry')).toHaveText(/retry in/)
        expect(fake.calls).toContain('POST /requests/f2/retry')
        await expect(card.getByTestId('lidarr-status')).toHaveText('searching')
    })

    test('an imported album counts its tracks and opens on songbird', async ({ page }) => {
        fake.requests = [request('i1', {
            status: 'imported', album_id: 'alb-1', tracks_imported: 8, tracks_existing: 1, tracks_private: 0,
        })]
        await openRequestMode(page)
        const card = page.getByTestId('lidarr-request-card')
        await expect(card.getByTestId('lidarr-tracks')).toHaveText('8 added, 1 already on songbird')
        await card.getByRole('button').first().click()
        await expect(card.getByTestId('lidarr-open-album')).toHaveAttribute('href', /album=alb-1/)
        await expect(card.getByTestId('lidarr-retry')).toHaveCount(0)
    })

    test('an open request refreshes on its own', async ({ page }) => {
        fake.requests = [request('p1')]
        await openRequestMode(page)
        await expect(page.getByTestId('lidarr-status')).toHaveText('searching')
        Object.assign(fake.requests[0], { status: 'downloading', detail: { progress: 30 } })
        await expect(page.getByTestId('lidarr-status')).toHaveText('downloading', { timeout: 12000 })
        await expect(page.getByTestId('lidarr-progress')).toContainText('30%')
    })

    test('someone else\'s request has no actions', async ({ page }) => {
        // the API hides who asked from everyone but the requester and admins
        fake.requests = [request('o1', { status: 'failed', reason: 'no_releases', requested_by: null })]
        await openRequestMode(page)
        const card = page.getByTestId('lidarr-request-card')
        await card.getByRole('button').first().click()
        await expect(card.getByTestId('lidarr-timeline')).toBeVisible()
        await expect(card.getByTestId('lidarr-retry')).toHaveCount(0)
        await expect(card.getByTestId('lidarr-check')).toHaveCount(0)
    })

    test('a regular user sees no all-requests switch', async ({ page }) => {
        await openRequestMode(page)
        await expect(page.getByTestId('lidarr-requests')).toBeVisible()
        await expect(page.getByTestId('lidarr-scope-all')).toHaveCount(0)
    })
})

test.describe('lidarr album requests, admin', () => {
    test('admin switches to all requests and sees who asked', async ({ page }) => {
        const fake = new FakeLidarr()
        fake.requests = [request('a1', { requested_by: 'alice' }), request('a2', { requested_by: null, from_lidarr: true })]
        await fake.install(page)
        await login(page)
        await openRequestMode(page)
        await page.getByTestId('lidarr-scope-all').click()
        const cards = page.getByTestId('lidarr-request-card')
        await expect(cards.nth(0)).toContainText('alice')
        await expect(cards.nth(1)).toContainText('added in Lidarr')
        expect(fake.calls).toContain('GET /requests')
    })
})

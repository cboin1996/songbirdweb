import { routes, downloadSongQuery, downloadAlbumQuery, downloadUrlQuery } from './routes'
import { test, expect, Page } from './fixtures/test'
import { DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD, login, ignoreError, apiLoginAs, API_V1 } from './helpers'
import { DownloadPage, PlayerBar } from './pages'


test.describe('download page', () => {
    test.describe.configure({ mode: 'serial' })
    test.use({ authUser: 'download-user' })

    test.beforeEach(async ({ page }) => {
        await login(page, DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
    })

    test('unauthenticated user is redirected to root', async ({ page }) => {
        await page.context().clearCookies()
        await page.goto(routes.download)
        await expect(page).toHaveURL('/')
    })

    test('download page shows song, album, URL options', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.goto()
        await expect(dl.songBtn).toBeVisible({ timeout: 5000 })
        await expect(dl.albumBtn).toBeVisible()
        await expect(dl.urlBtn).toBeVisible()
    })

    test('Song button switches to /download/song', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.goto()
        await dl.songBtn.click()
        await expect(page).toHaveURL(/\/download\/song/)
    })

    test('Album button switches to /download/album', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.goto()
        await dl.albumBtn.click()
        await expect(page).toHaveURL(/\/download\/album/)
    })

    test('URL button switches to /download/url', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.goto()
        await dl.urlBtn.click()
        await expect(page).toHaveURL(/\/download\/url/)
    })

    // --- song search sub-page ---

    test('song search: results appear for "jolene"', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('jolene')
        const card = dl.songCards.filter({ hasText: /jolene/i }).first()
        await expect(card).toBeVisible({ timeout: 15000 })
    })

    test('song search: kebab menu opens on hover', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('sound of silence')
        const card = dl.songCards.first()
        await expect(card).toBeVisible({ timeout: 15000 })
        await card.hover()
        await expect(dl.kebab(card)).toBeVisible({ timeout: 3000 })
    })

    test('song search: kebab menu shows expected actions', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('sound of silence')
        const card = dl.songCards.first()
        await expect(card).toBeVisible({ timeout: 15000 })
        await card.hover()
        await dl.kebab(card).click()
        const menu = dl.kebabMenu()
        await expect(menu).toBeVisible({ timeout: 3000 })
        await expect(menu.getByRole('button', { name: /download/i })).toBeVisible()
        await expect(menu.getByRole('button', { name: /play next/i })).toBeVisible()
        await expect(menu.getByRole('button', { name: /edit/i })).toBeVisible()
        await page.keyboard.press('Escape')
    })

    test('song search: clicking card starts player', async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', err => { if (!ignoreError(err.message)) errors.push(err.message) })

        const dl = new DownloadPage(page)
        const player = new PlayerBar(page)
        await dl.gotoSongSearch('sound of silence')
        const card = dl.songCards.first()
        await expect(card).toBeVisible({ timeout: 15000 })
        await card.click()
        await player.waitForBar()
        await expect(player.trackName).toBeVisible()

        expect(errors).toHaveLength(0)
    })

    test('song search: library bookmark button visible on card', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('sound of silence')
        const card = dl.songCards.first()
        await expect(card).toBeVisible({ timeout: 15000 })
        await expect(dl.libraryToggle(card)).toBeVisible()
    })

    // --- URL download sub-page ---

    test('URL sub-page: status message is present', async ({ page }) => {
        await page.goto(routes.downloadUrl)
        await expect(page.getByText('no url provided')).toBeVisible({ timeout: 5000 })
    })

    test('no console errors on download page', async ({ page }) => {
        const errors: string[] = []
        page.on('console', msg => { if (msg.type() === 'error' && !ignoreError(msg.text())) errors.push(msg.text()) })
        page.on('pageerror', err => { if (!ignoreError(err.message)) errors.push(err.message) })

        const dl = new DownloadPage(page)
        await dl.goto()
        await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {})
        expect(errors, `Console errors: ${errors.join('\n')}`).toHaveLength(0)
    })

    test('a download answered "already in the library" is not tagged again', async ({ page }) => {
        const songId = '00000000-0000-4000-8000-0000000000aa'
        const props = {
            trackName: 'Already Here', artistName: 'Someone', collectionName: 'An Album', artworkUrl100: '',
            primaryGenreName: 'Pop', trackNumber: 1, trackCount: 1, collectionId: 1, discNumber: 1, discCount: 1,
            releaseDate: '2020-01-01T00:00:00Z', releaseDateKey: '2020-01-01',
        }
        const tagRequests: string[] = []
        await page.route('**/v1/properties/itunes*', route => route.fulfill({ json: [props] }))
        await page.route('**/v1/properties', route => {
            tagRequests.push(route.request().method())
            return route.fulfill({ json: { song_id: songId } })
        })
        await page.route('**/v1/download', route => route.request().method() === 'POST'
            ? route.fulfill({ json: { song_ids: [songId], cached: true, properties: props, artwork_cached: false } })
            : route.continue())

        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('already here')
        await expect(dl.songCards.first()).toBeVisible({ timeout: 15000 })
        await dl.songCards.first().click()
        await dl.urlInput().fill('https://example.com/already-here.mp3')
        await page.getByRole('button', { name: /^download$/i }).click()

        await expect(page.getByRole('button', { name: 'add to library', exact: true })).toBeVisible({ timeout: 15000 })
        expect(tagRequests).toEqual([])
    })

    test('song search and album downloads ask for m4a', async ({ page }) => {
        const props = {
            trackName: 'Format Check', artistName: 'Someone', collectionName: 'An Album', artworkUrl100: '',
            primaryGenreName: 'Pop', trackNumber: 1, trackCount: 1, collectionId: 1, discNumber: 1, discCount: 1,
            releaseDate: '2020-01-01T00:00:00Z', releaseDateKey: '2020-01-01',
        }
        const bodies: any[] = []
        await page.route('**/v1/properties/itunes*', route => route.fulfill({ json: [props] }))
        await page.route('**/v1/download', route => {
            if (route.request().method() !== 'POST') return route.continue()
            bodies.push(route.request().postDataJSON())
            return route.fulfill({ json: { song_ids: ['00000000-0000-4000-8000-0000000000bb'], cached: true, properties: props, artwork_cached: false } })
        })

        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('format check')
        await expect(dl.songCards.first()).toBeVisible({ timeout: 15000 })
        await dl.songCards.first().click()
        await dl.urlInput().fill('https://example.com/format-check.mp3')
        await page.getByRole('button', { name: /^download$/i }).click()
        await expect.poll(() => bodies.length, { timeout: 15000 }).toBe(1)
        expect(bodies[0].file_format).toBe('m4a')
    })

    test('an album track download asks for m4a', async ({ page }) => {
        const props = {
            trackName: 'Album Track', artistName: 'Someone', collectionName: 'An Album', artworkUrl100: '',
            primaryGenreName: 'Pop', trackNumber: 1, trackCount: 1, collectionId: 1, discNumber: 1, discCount: 1,
            releaseDate: '2020-01-01T00:00:00Z', releaseDateKey: '2020-01-01',
        }
        const bodies: any[] = []
        await page.route('**/v1/properties/itunes*', route => {
            const mode = new URL(route.request().url()).searchParams.get('mode')
            return route.fulfill({ json: mode === 'album'
                ? [{ artistName: 'Someone', collectionName: 'An Album', trackCount: 1, collectionId: 1 }]
                : [props] })
        })
        await page.route('**/v1/download', route => {
            if (route.request().method() !== 'POST') return route.continue()
            bodies.push(route.request().postDataJSON())
            return route.fulfill({ json: { song_ids: ['00000000-0000-4000-8000-0000000000cc'], cached: true, properties: props, artwork_cached: false } })
        })

        const dl = new DownloadPage(page)
        await dl.gotoAlbumSearch('an album')
        await page.getByRole('button').filter({ hasText: /an album/i }).first().click()
        await expect(page).toHaveURL(/\/download\/song\?.*lookup=true/, { timeout: 10000 })
        await expect(dl.songCards.first()).toBeVisible({ timeout: 15000 })
        await dl.songCards.first().click()
        await dl.urlInput().fill('https://example.com/album-track.mp3')
        await page.getByRole('button', { name: /^download$/i }).click()
        await expect.poll(() => bodies.length, { timeout: 15000 }).toBe(1)
        expect(bodies[0].file_format).toBe('m4a')
    })

    test('search results whose art cannot be fetched show the stand-in, not an empty box', async ({ page }) => {
        const props = {
            trackName: 'No Art Offline', artistName: 'Someone', collectionName: 'An Album',
            artworkUrl100: 'https://is1-ssl.mzstatic.com/image/thumb/Music/x/100x100bb.jpg',
            primaryGenreName: 'Pop', trackNumber: 1, trackCount: 1, collectionId: 1, discNumber: 1, discCount: 1,
            releaseDate: '2020-01-01T00:00:00Z', releaseDateKey: '2020-01-01',
        }
        await page.route('**/v1/properties/itunes*', route => route.fulfill({ json: [props] }))
        // What a phone with no signal and nothing stored sees: the optimizer cannot be reached.
        await page.route('**/_next/image*', route => route.abort('internetdisconnected'))

        const dl = new DownloadPage(page)
        await dl.gotoSongSearch('no art offline')
        const card = dl.songCards.first()
        await expect(card).toBeVisible({ timeout: 15000 })
        await expect(card.getByText('🎵')).toBeVisible({ timeout: 10000 })
        await expect(card.locator('img')).toHaveCount(0)
    })

    // --- real flow tests (hit yt-dlp + iTunes; local only) ---

    test('/download/song flow downloads first iTunes result', async ({ page }) => {
        test.skip(!!process.env.CI, 'requires yt-dlp + network — local only')
        test.slow()

        const dl = new DownloadPage(page)
        const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
        let songUuid: string | null = null

        try {
            await dl.gotoSongSearch('jolene')

            const itunesCard = dl.songCards
                .filter({ hasNot: page.getByTestId('song-kebab') })
                .first()
            await expect(itunesCard).toBeVisible({ timeout: 15000 })

            await itunesCard.click()
            await expect(dl.urlInput()).toBeVisible({ timeout: 5000 })

            await dl.urlInput().fill('https://archive.org/download/testmp3testfile/mpthreetest.mp3')

            await page.getByRole('button', { name: /^download$/i }).click()

            await page.getByRole('button', { name: 'add to library', exact: true }).click({ timeout: 90000 })

            let found = false
            for (let i = 0; i < 30; i++) {
                const res = await api.get(`/v1/songs/library`)
                if (res.ok()) {
                    const songs = await res.json()
                    const song = songs.find((s: any) => s.properties?.trackName?.toLowerCase().includes('jolene'))
                    if (song) { songUuid = song.uuid; found = true; break }
                }
                await page.waitForTimeout(1000)
            }
            expect(found, 'Song did not appear in library within 30s').toBe(true)
        } finally {
            if (songUuid) await api.delete(`/v1/library/${songUuid}`)
            await api.dispose()
        }
    })

    test('/download/album flow finds tracks then downloads one', async ({ page }) => {
        test.skip(!!process.env.CI, 'requires yt-dlp + network — local only')
        test.slow()

        const dl = new DownloadPage(page)
        const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
        let songUuid: string | null = null

        // An earlier run's download may have put Rumours on songbird; this test
        // covers the iTunes lookup path, the matched path has its own test.
        await page.route('**/v1/albums/match', route => route.fulfill({ json: { matches: [] } }))
        try {
            await dl.gotoAlbumSearch('rumours')

            const album = page.getByRole('button').filter({ hasText: /rumours/i }).first()
            await expect(album).toBeVisible({ timeout: 15000 })
            await album.click()

            await expect(page).toHaveURL(/\/download\/song\?.*lookup=true/, { timeout: 10000 })

            const itunesCard = dl.songCards
                .filter({ hasNot: page.getByTestId('song-kebab') })
                .first()
            await expect(itunesCard).toBeVisible({ timeout: 15000 })
            await itunesCard.click()

            await expect(dl.urlInput()).toBeVisible({ timeout: 5000 })
            await dl.urlInput().fill('https://archive.org/download/testmp3testfile/mpthreetest.mp3')
            await page.getByRole('button', { name: /^download$/i }).click()
            await page.getByRole('button', { name: /add to library/i }).click({ timeout: 90000 })

            let found = false
            for (let i = 0; i < 30; i++) {
                const res = await api.get(`/v1/songs/library`)
                if (res.ok()) {
                    const songs = await res.json()
                    const recent = songs.find((s: any) => s?.url?.includes('archive.org'))
                    if (recent) { songUuid = recent.uuid; found = true; break }
                }
                await page.waitForTimeout(1000)
            }
            expect(found, 'Album track did not appear in library within 30s').toBe(true)
        } finally {
            if (songUuid) {
                await api.delete(`/v1/library/${songUuid}`)
                await api.delete(`/v1/download/${songUuid}`)
            }
            await api.dispose()
        }
    })

    test('/download/url flow downloads from youtube/audio URL', async ({ page }) => {
        test.skip(!!process.env.CI, 'requires yt-dlp + network — local only')
        test.slow()

        const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
        let songUuid: string | null = null

        try {
            const url = 'https://archive.org/download/testmp3testfile/mpthreetest.mp3'
            await page.goto(downloadUrlQuery(url))

            await page.getByRole('button', { name: 'add to library', exact: true }).click({ timeout: 90000 })

            let found = false
            for (let i = 0; i < 30; i++) {
                const res = await api.get(`/v1/songs/library`)
                if (res.ok()) {
                    const songs = await res.json()
                    const recent = songs.find((s: any) => s?.url?.includes('archive.org'))
                    if (recent) { songUuid = recent.uuid; found = true; break }
                }
                await page.waitForTimeout(1000)
            }
            expect(found, 'URL download did not appear in library within 30s').toBe(true)
        } finally {
            if (songUuid) {
                await api.delete(`/v1/library/${songUuid}`)
            }
            await api.dispose()
        }
    })

    // --- format-specific download + tag tests (local only) ---

    for (const format of ['m4a'] as const) {
        test(`download + tag as ${format}`, async ({ page }) => {
            test.skip(!!process.env.CI, 'requires yt-dlp + network — local only')
            test.slow()

            const dl = new DownloadPage(page)
            const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
            let songUuid: string | null = null

            try {
                await dl.gotoSongSearch('jolene')

                const itunesCard = dl.songCards
                    .filter({ hasNot: page.getByTestId('song-kebab') })
                    .first()
                await expect(itunesCard).toBeVisible({ timeout: 15000 })

                await itunesCard.click()
                await expect(dl.urlInput()).toBeVisible({ timeout: 5000 })

                await dl.urlInput().fill('https://archive.org/download/testmp3testfile/mpthreetest.mp3')
                await page.getByRole('button', { name: /^download$/i }).click()

                await page.getByRole('button', { name: 'add to library', exact: true }).click({ timeout: 90000 })

                let found = false
                for (let i = 0; i < 30; i++) {
                    const res = await api.get('/v1/songs/library')
                    if (res.ok()) {
                        const songs = await res.json()
                        const song = songs.find((s: any) => s.properties?.trackName?.toLowerCase().includes('jolene'))
                        if (song) { songUuid = song.uuid; found = true; break }
                    }
                    await page.waitForTimeout(1000)
                }
                expect(found, `${format} song did not appear in library within 30s`).toBe(true)

                const fileRes = await api.get(`/v1/download/${songUuid}`)
                expect(fileRes.ok()).toBe(true)
                const contentType = fileRes.headers()['content-type']
                if (format === 'm4a') {
                    expect(contentType).toContain('audio/mp4')
                } else {
                    expect(contentType).toContain('audio/mpeg')
                }
            } finally {
                if (songUuid) {
                    await api.delete(`/v1/library/${songUuid}`)
                    await api.delete(`/v1/download/${songUuid}`)
                }
                await api.dispose()
            }
        })
    }

    // --- album search: the server's albums first, then iTunes ---

    test('album results: show more asks for ten more, and a new search starts at ten', async ({ page }) => {
        const asked: string[] = []
        await page.route(/\/v1\/albums\?/, route => {
            const params = new URL(route.request().url()).searchParams
            const limit = Number(params.get('limit'))
            asked.push(`${params.get('q')}:${limit}`)
            return route.fulfill({
                json: {
                    items: Array.from({ length: limit }, (_, i) => ({
                        id: `album-${i}`, name: `Album ${i}`, artist: 'Someone', track_count: null, in_library_count: 0, song_count: 1,
                    })),
                    has_more: true,
                },
                headers: { 'Access-Control-Allow-Origin': new URL(page.url()).origin, 'Access-Control-Allow-Credentials': 'true' },
            })
        })
        const dl = new DownloadPage(page)
        await page.goto(routes.download)
        await dl.albumBtn.click()
        await page.getByTestId('download-search').fill('first')
        const results = page.getByTestId('server-albums').locator('[data-server-album]')
        await expect(results).toHaveCount(10)
        await page.getByTestId('album-results').getByTestId('show-more').click()
        await expect(results).toHaveCount(20)

        await page.getByTestId('download-search').fill('second')
        await expect(results).toHaveCount(10)
        expect(asked.filter(a => a.startsWith('second:'))).toEqual(['second:10'])
    })

    test('album search lists a server album with its count, opens it, and adds it to the library', async ({ page }) => {
        const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
        let removed: string | null = null
        try {
            const lib = await (await api.get(`${API_V1}/songs/library`)).json()
            // A public seed song on an album: out of the library, its album stays visible.
            const song = lib.find((s: any) => s.album && !s.owner_id)
            expect(song, 'a public seed song on an album').toBeTruthy()
            const album = song.album
            const onAlbum = lib.filter((s: any) => s.album_id === album.id).length
            for (const s of lib.filter((s: any) => s.album_id === album.id)) {
                expect((await api.delete(`${API_V1}/library/${s.uuid}`)).ok()).toBe(true)
            }
            removed = song.uuid

            const dl = new DownloadPage(page)
            await dl.goto()
            await dl.albumBtn.click()
            await page.getByTestId('download-search').fill(album.name)
            const result = page.locator(`[data-server-album="${album.id}"]`)
            await expect(result).toBeVisible({ timeout: 10000 })
            const before = album.track_count ? `in library 0 of ${album.track_count}` : `${onAlbum} ${onAlbum === 1 ? 'song' : 'songs'}`
            await expect(result.getByTestId('album-count')).toHaveText(before)
            // iTunes follows.
            await expect(page.getByRole('button', { name: `search iTunes for "${album.name}" →` })).toBeVisible()

            await result.click()
            await expect(page).toHaveURL(new RegExp(`album=${album.id}`))
            const catalog = page.getByTestId('album-catalog')
            await expect(catalog).toBeVisible()
            await expect(catalog.getByTestId('song-card').first()).toBeVisible()
            await catalog.getByTestId('album-add-to-library').click()
            await expect(catalog.getByTestId('album-add-to-library')).toHaveCount(0)
            if (album.track_count) await expect(catalog.getByTestId('album-count')).toHaveText(`in library ${onAlbum} of ${album.track_count}`)
            const after = await (await api.get(`${API_V1}/songs/library`)).json()
            expect(after.some((s: any) => s.uuid === song.uuid)).toBe(true)
            removed = null
        } finally {
            if (removed) await api.post(`${API_V1}/library/${removed}`)
            await api.dispose()
        }
    })

    test('show more: server song results grow by 10, iTunes results by 10', async ({ page }) => {
        const dl = new DownloadPage(page)
        await dl.goto()
        await page.getByTestId('download-search').fill('e')
        const instant = page.getByTestId('instant-results').getByTestId('song-card')
        await expect(instant).toHaveCount(6, { timeout: 10000 })
        await page.getByTestId('instant-results').getByTestId('show-more').click()
        await expect.poll(() => instant.count(), { timeout: 10000 }).toBeGreaterThan(6)

        await dl.gotoSongSearch('love')
        const itunes = page.getByTestId('itunes-results')
        await expect(itunes.getByTestId('song-card')).toHaveCount(10, { timeout: 15000 })
        await itunes.getByTestId('show-more').click()
        await expect(page).toHaveURL(/limit=20/)
        // iTunes may drop a row it can't use, so "about 20".
        await expect.poll(() => itunes.getByTestId('song-card').count(), { timeout: 15000 }).toBeGreaterThan(15)
    })

    // --- missing tracks: iTunes is stubbed at the web's API boundary (the API's own
    // lookup is covered by its integration tests) ---

    test('an iTunes album lists its missing tracks, each opening the per-song download flow; a failed check says so', async ({ page }) => {
        const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
        const lib = await (await api.get(`${API_V1}/songs/library`)).json()
        await api.dispose()
        const song = lib.find((s: any) => s.album)
        expect(song, 'a seed song on an album').toBeTruthy()
        const albumId = song.album_id

        // Mark it as an iTunes album, whatever the seed's tags say.
        await page.route(`**/v1/albums/${albumId}`, async route => {
            const res = await route.fetch()
            const body = await res.json()
            body.album.provider = 'itunes'
            await route.fulfill({ response: res, json: body })
        })
        let failCheck = false
        await page.route(`**/v1/albums/${albumId}/missing*`, async route => {
            const ghost = {
                trackName: 'Ghost Track', artistName: 'Band', collectionName: song.album.name,
                artworkUrl100: '', primaryGenreName: 'Rock', trackNumber: 99, trackCount: 99,
                collectionId: 123, discNumber: 1, discCount: 1, releaseDate: '2001',
            }
            await route.fulfill({ json: {
                album: { id: albumId, name: song.album.name, artist: song.album.artist, track_count: 99, in_library_count: 1, song_count: 1, provider: 'itunes' },
                songs: [], missing: failCheck ? null : [ghost], error: failCheck,
                match: failCheck ? null : { provider_id: '123', name: song.album.name, artist: song.album.artist, track_count: 99 },
            } })
        })

        await page.goto(`${routes.downloadAlbum}?album=${albumId}`)
        const ghostRow = page.getByTestId('album-track').filter({ hasText: 'Ghost Track' })
        await expect(ghostRow.getByTestId('track-tag')).toHaveText('missing', { timeout: 10000 })
        await expect(page.getByTestId('album-count')).toHaveText('in library 1 of 99')
        await expect(page.getByTestId('album-match')).toHaveText(`1 missing · iTunes: “${song.album.name}”`)
        await ghostRow.getByTestId('song-card').click()
        await expect(page.getByPlaceholder('paste audio url…')).toBeVisible()

        failCheck = true
        await page.reload()
        await expect(page.getByTestId('album-match').getByText("couldn't check iTunes")).toBeVisible({ timeout: 10000 })
        await expect(page.getByTestId('album-catalog').getByTestId('song-card').first()).toBeVisible()
    })

    test('an iTunes album with songs on songbird says so and opens the album page', async ({ page }) => {
        const api = await apiLoginAs(DOWNLOAD_USERNAME, DOWNLOAD_PASSWORD)
        const lib = await (await api.get(`${API_V1}/songs/library`)).json()
        await api.dispose()
        const song = lib.find((s: any) => s.album)
        expect(song, 'a seed song on an album').toBeTruthy()
        const store = { artistName: 'Band', collectionName: 'Store Album', trackCount: 12, collectionId: 4242 }
        await page.route('**/v1/properties/itunes*', route => route.fulfill({ json: [store] }))
        let answer: () => void = () => {}
        const answered = new Promise<void>(resolve => { answer = resolve })
        await page.route('**/v1/albums/match', async route => {
            await answered
            await route.fulfill({ json: { matches: [{ provider_id: '4242', album_id: song.album_id, song_count: 3, in_library_count: 1 }] } })
        })

        const dl = new DownloadPage(page)
        await dl.gotoAlbumSearch('store album')
        const card = page.getByTestId('itunes-results').getByRole('button').filter({ hasText: 'Store Album' })
        await expect(card).toBeVisible({ timeout: 10000 })
        // Picked before the match answers: it waits, then opens the album page.
        await card.click()
        await page.waitForTimeout(500)
        expect(page.url()).not.toContain('lookup=true')
        answer()
        await expect(page).toHaveURL(new RegExp(`album=${song.album_id}.*itunes=4242|itunes=4242.*album=${song.album_id}`), { timeout: 10000 })
        await expect(page.getByTestId('album-catalog')).toBeVisible()
        await page.goBack()
        await expect(page.getByTestId('download-search')).toHaveValue('store album')
        await expect(card.getByTestId('album-on-songbird')).toHaveText('on songbird: 3 of 12', { timeout: 10000 })
    })
})

import { sharePath, routes } from './routes'
import { test, expect } from './fixtures/test'
import { login, apiLogin, apiLoginAs, API_V1, uniq, publicAlbumSong, isAudioPlaying, SHARE_VISITOR_USERNAME, OFFLINE_PASSWORD } from './helpers'

test.describe('collection share links', () => {
    // Album and playlist links: made from the collection menus, shown signed out
    // with artwork and a download per song.
    test.describe('signed out and sharing', () => {
        test.describe.configure({ mode: 'serial' })

        test.beforeEach(async ({ page }) => {
            await login(page)
        })

        test('"Copy share link" from an album card and a playlist card menu', async ({ page }) => {
            await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
            const api = await apiLogin()
            const name = uniq('e2e-share')
            let playlistId: string | null = null
            try {
                const song = await publicAlbumSong(api)
                test.skip(!song, 'need a public song on an album')

                await page.goto(routes.libraryAlbums)
                await page.locator(`[data-album-id="${song.album_id}"]`).first().click({ button: 'right' })
                const menu = page.getByTestId('collection-menu')
                await menu.getByRole('button', { name: /Copy share link/ }).click()
                await expect(page.getByText('share link copied')).toBeVisible({ timeout: 10000 })
                const copied = await page.evaluate(() => navigator.clipboard.readText())
                expect(copied).toMatch(/\/share\/[0-9a-f-]{36}$/)

                const pl = await (await api.post(`${API_V1}/playlists`, { data: { name, icon: 'music' } })).json()
                playlistId = pl.id
                // A playlist with nothing public is refused a link, so it gets the public song.
                await api.post(`${API_V1}/playlists/${pl.id}/songs`, { data: { song_uuid: song!.uuid } })
                await page.goto(routes.libraryPlaylists)
                const tile = page.locator('button').filter({ hasText: name }).first()
                await tile.click({ button: 'right' })
                await menu.getByRole('button', { name: /Copy share link/ }).click()
                await expect.poll(() => page.evaluate(() => navigator.clipboard.readText()), { timeout: 10000 }).not.toBe(copied)
            } finally {
                if (playlistId) await api.delete(`${API_V1}/playlists/${playlistId}`)
                await api.dispose()
            }
        })

        test('signed out: an album link lists its songs with artwork and downloads one', async ({ page, browser }) => {
            const api = await apiLogin()
            try {
                const song = await publicAlbumSong(api)
                test.skip(!song, 'need a public song on an album')
                const { token } = await (await api.post(`${API_V1}/share/albums/${song.album_id}`)).json()

                const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } })
                const visitor = await anon.newPage()
                try {
                    await visitor.goto(sharePath(token))
                    const row = visitor.locator(`[data-testid="share-song-row"][data-song-id="${song.uuid}"]`)
                    await expect(row).toBeVisible({ timeout: 10000 })
                    await expect(row).toContainText(song.properties.trackName)
                    await expect(row.locator(`img[src*="/v1/share/${token}/songs/${song.uuid}/artwork/thumb/"]`)).toHaveCount(1)
                    const thumb = await visitor.request.get(`/v1/share/${token}/songs/${song.uuid}/artwork/thumb/0`, { maxRedirects: 0 })
                    expect([200, 302]).toContain(thumb.status())

                    const [download] = await Promise.all([
                        visitor.waitForEvent('download'),
                        row.getByTestId('share-song-download').click(),
                    ])
                    expect(download.suggestedFilename()).toMatch(/\.(m4a|mp3)$/)
                } finally {
                    await anon.close()
                }
            } finally {
                await api.dispose()
            }
        })

        test('signed out: "Download all" saves a zip, and says why when it is refused', async ({ browser }) => {
            const api = await apiLogin()
            try {
                const song = await publicAlbumSong(api)
                test.skip(!song, 'need a public song on an album')
                const { token } = await (await api.post(`${API_V1}/share/albums/${song.album_id}`)).json()

                const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } })
                const visitor = await anon.newPage()
                try {
                    await visitor.goto(sharePath(token))
                    const [download] = await Promise.all([
                        visitor.waitForEvent('download'),
                        visitor.getByTestId('share-download-all').click(),
                    ])
                    expect(download.suggestedFilename()).toMatch(/\.zip$/)
                    expect(await download.failure()).toBeNull()

                    // Streamed as it is built: no length is known up front.
                    const zip = await visitor.request.get(`/v1/share/${token}/zip`)
                    expect(zip.ok()).toBe(true)
                    expect(zip.headers()['content-length']).toBeUndefined()

                    for (const [status, text] of [[413, 'too large, download per song'], [429, 'busy, try again in a minute']] as const) {
                        await visitor.route(`**/v1/share/${token}/zip/check`, r => r.fulfill({ status, body: '{}' }))
                        await visitor.getByTestId('share-download-all').click()
                        await expect(visitor.getByTestId('share-download-all-message')).toHaveText(text)
                        await visitor.unroute(`**/v1/share/${token}/zip/check`)
                    }

                    // The API sends a browser whose zip it refused back here.
                    for (const [param, text] of [['busy', 'busy, try again in a minute'], ['too-large', 'too large, download per song']] as const) {
                        await visitor.goto(`${sharePath(token)}?zip=${param}`)
                        await expect(visitor.getByTestId('share-download-all-message')).toHaveText(text)
                    }
                } finally {
                    await anon.close()
                }
            } finally {
                await api.dispose()
            }
        })

        test('a playlist link with no public songs left says the link expired', async ({ browser }) => {
            const api = await apiLogin()
            let playlistId: string | null = null
            try {
                const song = await publicAlbumSong(api)
                test.skip(!song, 'need a public song')
                const pl = await (await api.post(`${API_V1}/playlists`, { data: { name: uniq('e2e-share'), icon: 'music' } })).json()
                playlistId = pl.id
                await api.post(`${API_V1}/playlists/${pl.id}/songs`, { data: { song_uuid: song.uuid } })
                const { token } = await (await api.post(`${API_V1}/share/playlists/${pl.id}`)).json()
                await api.delete(`${API_V1}/playlists/${pl.id}/songs/${song.uuid}`)

                const anon = await browser.newContext({ storageState: { cookies: [], origins: [] } })
                const visitor = await anon.newPage()
                await visitor.goto(sharePath(token))
                await expect(visitor.getByText('Link expired')).toBeVisible({ timeout: 10000 })
                await anon.close()
            } finally {
                if (playlistId) await api.delete(`${API_V1}/playlists/${playlistId}`)
                await api.dispose()
            }
        })
    })

    // A signed-in visitor gets the library's pop-up: play, add the songs, and copy
    // a playlist. Its own user: adding from a link changes the library.
    test.describe('signed in', () => {
        test.describe.configure({ mode: 'serial' })
        test.use({ authUser: 'share-visitor-user' })

        test('play, add all to library, and save as my playlist', async ({ page }) => {
            test.setTimeout(90000)
            const owner = await apiLogin()
            const visitor = await apiLoginAs(SHARE_VISITOR_USERNAME, OFFLINE_PASSWORD)
            let playlistId: string | null = null
            try {
                const library = await (await owner.get(`${API_V1}/songs/library`)).json()
                const picks = library.filter((s: any) => !s.owner_id && s.properties?.trackName).slice(0, 2)
                test.skip(picks.length < 2, 'need two public songs')
                const name = uniq('e2e-shared-mix')
                const pl = await (await owner.post(`${API_V1}/playlists`, { data: { name, icon: 'music' } })).json()
                playlistId = pl.id
                await owner.post(`${API_V1}/playlists/${pl.id}/songs/bulk`, { data: { song_uuids: picks.map((s: any) => s.uuid) } })
                const { token } = await (await owner.post(`${API_V1}/share/playlists/${pl.id}`)).json()
                // The visitor starts without them.
                const removed = await visitor.delete(`${API_V1}/library/bulk`, { data: { song_ids: picks.map((s: any) => s.uuid) } })
                expect(removed.ok(), `library remove returned ${removed.status()}`).toBe(true)
                const before = (await (await visitor.get(`${API_V1}/songs/library`)).json()).map((s: any) => s.uuid)
                expect(before).not.toEqual(expect.arrayContaining([picks[0].uuid]))

                await page.goto(sharePath(token))
                const modal = page.getByTestId('share-collection-modal')
                await expect(modal).toBeVisible({ timeout: 15000 })
                await expect(modal.getByText(picks[0].properties.trackName).first()).toBeVisible()
                await expect(modal.getByTestId('share-add-to-library')).toBeVisible()

                await modal.getByTestId('collection-play').click()
                await expect.poll(() => isAudioPlaying(page), { timeout: 15000 }).toBe(true)

                // Not theirs yet: the row's menu offers no editing.
                const row = modal.locator(`[data-song-id="${picks[1].uuid}"]`).first()
                const edit = page.getByTestId('song-kebab-menu').getByRole('button', { name: 'Edit' })
                await row.getByTestId('song-kebab').click()
                await expect(page.getByTestId('song-kebab-menu')).toBeVisible()
                await expect(edit).toHaveCount(0)
                await page.mouse.click(5, 5)
                await expect(page.getByTestId('song-kebab-menu')).toHaveCount(0)

                await modal.getByTestId('share-add-to-library').click()
                await expect(page.getByText('added 2 songs to your library')).toBeVisible({ timeout: 10000 })
                await expect(modal.getByTestId('share-add-to-library')).toHaveCount(0)
                const lib = (await (await visitor.get(`${API_V1}/songs/library`)).json()).map((s: any) => s.uuid)
                expect(lib).toEqual(expect.arrayContaining(picks.map((s: any) => s.uuid)))

                await row.getByTestId('song-kebab').click()
                await expect(edit).toBeVisible()
                await page.mouse.click(5, 5)
                await expect(page.getByTestId('song-kebab-menu')).toHaveCount(0)

                await modal.getByTestId('share-save-playlist').click()
                await expect(page.getByText(`saved as "${name}"`)).toBeVisible({ timeout: 10000 })
                await expect(modal.getByTestId('share-save-playlist')).toBeDisabled()
                const mine = (await (await visitor.get(`${API_V1}/playlists`)).json()).find((p: any) => p.name === name)
                expect(mine).toBeTruthy()
                const order = (await (await visitor.get(`${API_V1}/playlists/${mine.id}/songs`)).json()).map((s: any) => s.uuid)
                expect(order).toEqual(picks.map((s: any) => s.uuid))
            } finally {
                if (playlistId) await owner.delete(`${API_V1}/playlists/${playlistId}`)
                await owner.dispose()
                await visitor.dispose()
            }
        })
    })
})

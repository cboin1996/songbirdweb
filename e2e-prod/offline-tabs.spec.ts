import { test, expect, APIRequestContext } from '@playwright/test'
import { login, apiLoginAs, uniq, libraryIds, saveSongOffline, isAudioPlaying, API_V1, OFFLINE_TABS_USERNAME, OFFLINE_PASSWORD } from '../e2e/helpers'
import { LibraryPage, CommonPage, PlayerBar } from '../e2e/pages'

// Every library tab opens offline, from what the device has, and switching tabs
// never stops the song that's playing. Its own user: saving writes the account's
// server-side offline list.
test.describe('Library tabs offline', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeEach(async ({ page }) => {
    await login(page, OFFLINE_TABS_USERNAME, OFFLINE_PASSWORD)
  })

  let api: APIRequestContext
  let playlist: { id: string; name: string }
  test.beforeAll(async () => {
    api = await apiLoginAs(OFFLINE_TABS_USERNAME, OFFLINE_PASSWORD)
    const name = uniq('e2e-offline-tabs')
    const created = await (await api.post(`${API_V1}/playlists`, { data: { name, icon: 'music' } })).json()
    playlist = { id: created.id, name }
  })
  test.afterAll(async () => {
    await api.delete(`${API_V1}/playlists/${playlist.id}`)
    await api.dispose()
  })

  test('switching to each tab offline renders it and the song keeps playing', async ({ page }) => {
    test.setTimeout(120000)
    const lib = new LibraryPage(page)
    const common = new CommonPage(page)
    const player = new PlayerBar(page)

    await lib.goto()
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await lib.waitForSongs()
    const [savedId] = await libraryIds(page)
    await saveSongOffline(page, savedId)

    await lib.playAllBtn.click()  // starts on the first song, the saved one
    await player.waitForBar()
    await expect.poll(() => isAudioPlaying(page), { timeout: 10000 }).toBe(true)
    const track = await player.getTrackName()

    await common.goOffline()
    for (const view of ['artists', 'albums', 'genres', 'playlists', 'songs'] as const) {
      await lib.tab(view).click()
      await expect(page).toHaveURL(view === 'songs' ? /view=songs/ : new RegExp(`view=${view}`))
      await expect(page.getByText('you’re offline', { exact: true })).toHaveCount(0)
      if (view === 'albums') await expect(page.locator('[data-album-id]').first()).toBeVisible()
      else if (view === 'playlists') await expect(page.getByText(playlist.name)).toBeVisible()
      else await expect(lib.songById(savedId).first()).toBeVisible()
      expect(await isAudioPlaying(page), `still playing on ${view}`).toBe(true)
      expect(await player.getTrackName()).toBe(track)
    }

    await common.goOnline()
  })

  test('offline, an unsaved song in an album pop-up is dimmed and says so', async ({ page }) => {
    test.setTimeout(90000)
    const lib = new LibraryPage(page)
    const common = new CommonPage(page)

    await lib.goto()
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await lib.waitForSongs()
    const [savedId] = await libraryIds(page)
    await saveSongOffline(page, savedId)
    const songs: { uuid: string; album_id?: string }[] = await (await api.get(`${API_V1}/songs/library`)).json()
    const unsaved = songs.find((s) => s.uuid !== savedId && s.album_id)!
    expect(unsaved, 'an unsaved seed song on an album').toBeTruthy()

    // Opened online: an album opened offline lists only what is saved.
    await lib.tab('albums').click()
    await lib.albumById(unsaved.album_id!).first().click()
    await expect(lib.albumModal()).toBeVisible()
    await common.goOffline()
    const row = lib.albumModal().locator(`[data-song-id="${unsaved.uuid}"][data-unsaved="true"], [data-song-id="${unsaved.uuid}"] [data-unsaved="true"]`).first()
    await expect(row).toBeVisible()
    await row.getByTestId('song-track-name').first().click()
    await expect(page.getByText('not saved offline', { exact: true })).toBeVisible()

    await common.goOnline()
  })

  test('reloading the albums tab offline renders it from the stored library page', async ({ page }) => {
    test.setTimeout(90000)
    const lib = new LibraryPage(page)
    const common = new CommonPage(page)

    await lib.goto()
    await page.evaluate(() => navigator.serviceWorker.ready)
    await page.reload()
    await lib.waitForSongs()
    const [savedId] = await libraryIds(page)
    await saveSongOffline(page, savedId)

    await lib.tab('albums').click()
    await expect(page).toHaveURL(/view=albums/)
    await common.goOffline()
    await page.reload()

    await expect(page.getByText('you’re offline', { exact: true })).toHaveCount(0)
    await expect(page.locator('[data-album-id]').first()).toBeVisible({ timeout: 15000 })
    await expect(lib.tab('albums')).toHaveClass(/bg-sky-500/)

    await common.goOnline()
  })
})

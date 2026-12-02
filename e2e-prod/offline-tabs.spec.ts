import { test, expect, Page } from '@playwright/test'
import { login, libraryIds, saveSongOffline, OFFLINE_TABS_USERNAME, OFFLINE_PASSWORD } from '../e2e/helpers'
import { LibraryPage, CommonPage, PlayerBar } from '../e2e/pages'

// Every library tab opens offline, from what the device has, and switching tabs
// never stops the song that's playing. Its own user: saving writes the account's
// server-side offline list.
test.describe('Library tabs offline', () => {
  test.describe.configure({ mode: 'serial' })

  test.beforeEach(async ({ page }) => {
    await login(page, OFFLINE_TABS_USERNAME, OFFLINE_PASSWORD)
  })

  const playing = (page: Page) => page.evaluate(() => [...document.querySelectorAll('audio')].some(a => !a.paused))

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
    await expect.poll(() => playing(page), { timeout: 10000 }).toBe(true)
    const track = await player.getTrackName()

    await common.goOffline()
    for (const view of ['artists', 'albums', 'genres', 'playlists', 'songs'] as const) {
      await lib.tab(view).click()
      await expect(page).toHaveURL(view === 'songs' ? /view=songs/ : new RegExp(`view=${view}`))
      await expect(page.getByText('you’re offline', { exact: true })).toHaveCount(0)
      if (view === 'albums') await expect(page.locator('[data-album-id]').first()).toBeVisible()
      else if (view === 'playlists') await expect(page.getByText('no playlists yet')).toBeVisible()
      else await expect(lib.songById(savedId).first()).toBeVisible()
      expect(await playing(page), `still playing on ${view}`).toBe(true)
      expect(await player.getTrackName()).toBe(track)
    }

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

import { test, expect } from '../e2e/fixtures/test'
import { login, apiLogin, uniq, API_V1 } from '../e2e/helpers'
import { routes } from '../e2e/routes'

test.describe('collection menus on a phone', () => {
    // On a phone, a long press on an album card opens its menu (and does not also
    // open the album), and the album pop-up's header has the same menu.
    test('album card long-press menu and pop-up header menu on a phone', async ({ page }) => {
      await login(page)
      await page.goto(routes.libraryAlbums)
      const card = page.locator('[data-album-id] button').first()
      await expect(card).toBeVisible({ timeout: 10000 })

      const box = (await card.boundingBox())!
      const at = { x: box.x + box.width / 3, y: box.y + box.height / 2 }
      const modal = page.getByTestId('album-modal')

      await card.dispatchEvent('touchstart', { touches: [{ identifier: 1, clientX: at.x, clientY: at.y }] })
      // Held until the long press opens the menu.
      const menu = page.getByTestId('collection-menu')
      await expect(menu).toBeVisible()
      await card.dispatchEvent('touchend', { touches: [] })
      await expect(menu).toBeVisible()
      for (const item of ['Open', 'Play next', 'Play last']) await expect(menu.getByRole('button', { name: item })).toBeVisible()
      await expect(modal).toHaveCount(0)

      await menu.getByRole('button', { name: 'Open' }).click()
      await expect(modal).toBeVisible()
      // It opens below the navbar, which stays whole.
      const nav = (await page.locator('[data-app-nav]').boundingBox())!
      const panel = (await modal.locator('> div').nth(1).boundingBox())!
      expect(panel.y).toBeGreaterThanOrEqual(nav.y + nav.height - 1)
      await modal.getByTestId('collection-menu-button').tap()
      await expect(menu).toBeVisible()
      await expect(menu.getByRole('button', { name: 'Play next' })).toBeVisible()
      // On screen, within the phone's width.
      const m = (await menu.boundingBox())!
      expect(m.x).toBeGreaterThanOrEqual(0)
      expect(m.x + m.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    })

    test('playlist rename fits the phone: name, icons and save all on screen', async ({ page }) => {
      await login(page)
      const api = await apiLogin()
      const name = uniq('e2e-rename')
      const pl = await (await api.post(`${API_V1}/playlists`, { data: { name, icon: 'music' } })).json()
      try {
        await page.goto(routes.libraryPlaylists)
        await page.locator('button').filter({ hasText: name }).first().click()
        await page.getByTestId('collection-menu-button').tap()
        await page.getByTestId('collection-menu').getByRole('button', { name: 'Rename', exact: true }).click()
        const form = page.getByTestId('playlist-rename')
        const width = page.viewportSize()!.width
        for (const el of [form.locator('input'), form.getByRole('button', { name: 'save', exact: true }), form.locator('button').nth(9)]) {
          const b = (await el.boundingBox())!
          expect(b.x).toBeGreaterThanOrEqual(0)
          expect(b.x + b.width).toBeLessThanOrEqual(width)
        }
        await form.locator('input').fill(`${name}-2`)
        await form.getByRole('button', { name: 'save', exact: true }).tap()
        await expect(form).toHaveCount(0)
      } finally {
        await api.delete(`${API_V1}/playlists/${pl.id}`)
        await api.dispose()
      }
    })
})

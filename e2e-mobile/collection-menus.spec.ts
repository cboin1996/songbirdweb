import { test, expect } from '../e2e/fixtures/test'
import { login } from '../e2e/helpers'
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
      await modal.getByTestId('collection-menu-button').tap()
      await expect(menu).toBeVisible()
      await expect(menu.getByRole('button', { name: 'Play next' })).toBeVisible()
      // On screen, within the phone's width.
      const m = (await menu.boundingBox())!
      expect(m.x).toBeGreaterThanOrEqual(0)
      expect(m.x + m.width).toBeLessThanOrEqual(page.viewportSize()!.width)
    })
})

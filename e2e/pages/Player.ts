import { Page, Locator, expect } from '@playwright/test'

export class PlayerBar {
    readonly page: Page
    readonly bar: Locator
    readonly trackName: Locator
    readonly playPause: Locator
    readonly shuffle: Locator
    readonly repeat: Locator
    readonly next: Locator
    readonly prev: Locator
    readonly progress: Locator
    readonly queueToggle: Locator
    readonly queuePanel: Locator
    readonly queueSearch: Locator
    readonly queueSearchClear: Locator
    readonly queueSearchEmpty: Locator

    constructor(page: Page) {
        this.page = page
        this.bar = page.getByTestId('player-bar')
        this.trackName = page.getByTestId('player-track-name').first()
        this.playPause = page.getByTestId('player-play-pause')
        this.shuffle = page.getByTestId('player-shuffle').filter({ visible: true }).first()
        this.repeat = page.getByTestId('player-repeat').filter({ visible: true }).first()
        this.next = page.getByTestId('player-next').first()
        this.prev = page.getByTestId('player-prev').first()
        this.progress = page.getByTestId('player-progress')
        this.queueToggle = page.getByTestId('player-queue-toggle')
        this.queuePanel = page.getByTestId('player-queue-panel')
        this.queueSearch = page.getByTestId('queue-search')
        this.queueSearchClear = page.getByTestId('queue-search-clear')
        this.queueSearchEmpty = page.getByTestId('queue-search-empty')
    }

    async waitForBar(timeout = 5000) {
        await expect(this.bar).toBeVisible({ timeout })
    }

    async waitForTrackName(timeout = 5000) {
        await expect(this.trackName).not.toBeEmpty({ timeout })
    }

    /** Turn shuffle off if a saved state left it on (play-everything then starts on the first song). */
    async ensureShuffleOff() {
        if (await this.shuffle.getAttribute('aria-pressed') === 'true') await this.shuffle.click()
        await expect(this.shuffle).toHaveAttribute('aria-pressed', 'false')
    }

    async getTrackName() {
        return (await this.trackName.textContent())?.trim() ?? ''
    }

    async openQueue() {
        await this.queueToggle.click()
        await expect(this.queuePanel).toBeVisible({ timeout: 3000 })
    }

    async closeQueue() {
        await this.queueToggle.click()
    }

    queueRows() {
        return this.page.locator('[data-qi]')
    }

    /** The queue panel's songs, top to bottom as shown. */
    async queueSongIds() {
        const rows = await this.page.locator('[data-queue-song]').evaluateAll(els =>
            els.map(el => [Number(el.getAttribute('data-dpos')), el.getAttribute('data-queue-song')!] as const))
        return rows.sort((a, b) => a[0] - b[0]).map(r => r[1])
    }

    queueDragHandle(row: Locator) {
        return row.getByTestId('queue-drag-handle')
    }

    queueRemoveBtn(row: Locator) {
        return row.getByTestId('queue-remove')
    }

    contextLink(pattern: RegExp | string) {
        return typeof pattern === 'string'
            ? this.page.getByText(pattern)
            : this.page.getByText(pattern)
    }

    async getProgressSeconds(): Promise<number> {
        const text = await this.progress.textContent()
        const match = text?.match(/(\d+):(\d{2})/)
        if (!match) return 0
        return parseInt(match[1]) * 60 + parseInt(match[2])
    }
}

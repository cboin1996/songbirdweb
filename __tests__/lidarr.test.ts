import {
    statusLabel, reasonText, formatSpeed, formatEta, formatSize, cooldownMinutes,
    trackSummary, isOpen, errorText, searchErrorText,
} from '../app/lib/lidarr'

describe('lidarr status words', () => {
    it('names every status', () => {
        expect(statusLabel('searching')).toBe('searching')
        expect(statusLabel('downloading')).toBe('downloading')
        expect(statusLabel('importing')).toBe('adding to songbird')
        expect(statusLabel('imported')).toBe('on songbird')
        expect(statusLabel('failed')).toBe('failed')
    })

    it('explains each failure reason in plain words', () => {
        expect(reasonText('no_releases')).toMatch(/no torrents/i)
        expect(reasonText('all_rejected')).toMatch(/none usable/i)
        expect(reasonText('download_failed')).toMatch(/download failed/i)
        expect(reasonText('import_failed')).toMatch(/couldn't be added/i)
        expect(reasonText('lidarr_error')).toMatch(/lidarr/i)
        expect(reasonText(null)).toBe('')
    })

    it('open means still moving', () => {
        expect(isOpen('searching')).toBe(true)
        expect(isOpen('downloading')).toBe(true)
        expect(isOpen('importing')).toBe(true)
        expect(isOpen('imported')).toBe(false)
        expect(isOpen('failed')).toBe(false)
    })
})

describe('lidarr numbers', () => {
    it('formats speed', () => {
        expect(formatSpeed(null)).toBe('')
        expect(formatSpeed(0)).toBe('0 KB/s')
        expect(formatSpeed(1536)).toBe('1.5 KB/s')
        expect(formatSpeed(2.5 * 1024 * 1024)).toBe('2.5 MB/s')
    })

    it('formats time left', () => {
        expect(formatEta(null)).toBe('')
        expect(formatEta(45)).toBe('under a minute')
        expect(formatEta(330)).toBe('6 min')
        expect(formatEta(93600)).toBe('26 h')
    })

    it('formats sizes', () => {
        expect(formatSize(null)).toBe('')
        expect(formatSize(734003200)).toBe('700 MB')
        expect(formatSize(2 * 1024 ** 3)).toBe('2.0 GB')
    })

    it('says how long until retry or check opens again', () => {
        const now = Date.parse('2026-12-06T12:00:00Z')
        expect(cooldownMinutes(null, now)).toBe(0)
        expect(cooldownMinutes('2026-12-06T11:20:00Z', now)).toBe(0)
        expect(cooldownMinutes('2026-12-06T11:50:00Z', now)).toBe(20)
        expect(cooldownMinutes('2026-12-06T11:59:30Z', now)).toBe(30)
    })

    it('sums up the tracks', () => {
        expect(trackSummary({ tracks_total: 11, tracks_imported: 0, tracks_existing: 0, tracks_private: 0 })).toBe('11 tracks')
        expect(trackSummary({ tracks_total: 11, tracks_imported: 8, tracks_existing: 3, tracks_private: 1 }))
            .toBe('8 added, 3 already on songbird, 1 needs tags')
        expect(trackSummary({ tracks_total: 11, tracks_imported: 3, tracks_existing: 0, tracks_private: 0, partial: { have: 3, of: 11 } }))
            .toBe('3 added · 3 of 11 tracks')
    })
})

describe('lidarr errors', () => {
    it('turns status codes into words', () => {
        expect(errorText(503)).toMatch(/busy/i)
    })

    it('a failed search suggests other words or an album link', () => {
        expect(searchErrorText(503)).toMatch(/busy/i)
        expect(searchErrorText(503)).toMatch(/MusicBrainz/)
        expect(searchErrorText(429)).toBe(errorText(429))
        expect(errorText(429)).toMatch(/recently/i)
        expect(errorText(409)).toMatch(/already/i)
        expect(errorText(403)).toMatch(/requester/i)
        expect(errorText(500)).toMatch(/went wrong/i)
    })
})

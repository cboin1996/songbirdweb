import { nextLimit, canShowMore, canShowMoreItunes, albumCountLabel, SHOW_MORE_STEP, ITUNES_MAX } from '../app/lib/show-more'

describe('show more', () => {
    it('raises the limit by 10 per tap', () => {
        expect(SHOW_MORE_STEP).toBe(10)
        expect(nextLimit(10, 200)).toBe(20)
        expect(nextLimit(6, 200)).toBe(16)
    })

    it('stops at the maximum (iTunes: 200)', () => {
        expect(ITUNES_MAX).toBe(200)
        expect(nextLimit(195, 200)).toBe(200)
        expect(nextLimit(200, 200)).toBe(200)
    })

    it('offers more only when a full page came back and the cap is not reached', () => {
        expect(canShowMore(10, 10, 200)).toBe(true)
        expect(canShowMore(7, 10, 200)).toBe(false)
        expect(canShowMore(200, 200, 200)).toBe(false)
        expect(canShowMore(0, 10, 200)).toBe(false)
    })
})

describe('iTunes show more', () => {
    // iTunes drops a few non-song rows from a page, so a short page still had more.
    it('stays while the last step added rows', () => {
        expect(canShowMoreItunes(10, 10, 200)).toBe(true)
        expect(canShowMoreItunes(19, 20, 200)).toBe(true)
        expect(canShowMoreItunes(10, 20, 200)).toBe(false)
        expect(canShowMoreItunes(0, 10, 200)).toBe(false)
        expect(canShowMoreItunes(198, 200, 200)).toBe(false)
    })
})

describe('album count label', () => {
    it('is "in library X of Y" with a track count', () => {
        expect(albumCountLabel({ track_count: 17, in_library_count: 2, song_count: 3 })).toBe('in library 2 of 17')
    })

    it('is "N songs" without one', () => {
        expect(albumCountLabel({ track_count: null, in_library_count: 1, song_count: 4 })).toBe('4 songs')
        expect(albumCountLabel({ track_count: null, in_library_count: 1, song_count: 1 })).toBe('1 song')
    })
})

import { albumDetail } from '../app/components/album-picker'
import type { AlbumResult } from '../app/lib/data'

const album = (song_count: number, provider: string | null): AlbumResult =>
    ({ id: 'a', name: 'The Dark Side of the Moon', artist: 'Pink Floyd', track_count: 10, in_library_count: 0, song_count, provider })

test('same-named albums show their artist, song count and whether they came from iTunes', () => {
    expect(albumDetail(album(8, 'itunes'))).toBe('Pink Floyd · 8 songs · iTunes')
    expect(albumDetail(album(1, null))).toBe('Pink Floyd · 1 song')
})

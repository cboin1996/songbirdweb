import { filterSongs } from '../app/lib/use-filtered-songs'

const songs = [
    { id: 'tagged', properties: { trackName: 'Lucky', artistName: 'Radiohead', collectionName: 'OK Computer' } },
    { id: 'server', properties: { trackName: 'Alt', artistName: 'Someone', collectionName: 'old tag' }, album: { name: 'The Bends' } },
    { id: 'bare', properties: { trackName: 'Loose', artistName: 'Nobody' } },
    { id: 'none', properties: null },
]
const ids = (q: string) => filterSongs(songs, q).map(s => s.id)

describe('library search', () => {
    it('matches the album name', () => {
        expect(ids('ok computer')).toEqual(['tagged'])
    })

    it('matches the album name the albums tab shows, over the tag', () => {
        expect(ids('bends')).toEqual(['server'])
        expect(ids('old tag')).toEqual([])
    })

    it('still matches title and artist', () => {
        expect(ids('loose')).toEqual(['bare'])
        expect(ids('radiohead')).toEqual(['tagged'])
    })
})

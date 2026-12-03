import { mergeAlbumTracks, songSearchText, trackKey } from '../app/lib/album-tracks'
import type { DownloadedSong } from '../app/lib/data'

const song = (trackName: string, trackNumber: number, discNumber = 1, songId?: string) =>
    ({ songId, properties: { trackName, trackNumber, discNumber } }) as DownloadedSong

const names = (list: DownloadedSong[]) => list.map(s => s.properties.trackName)

test('songs on songbird and missing tracks run in disc, then track order', () => {
    const have = [song('Two', 2, 1, 'a'), song('Encore', 1, 2, 'b')]
    const missing = [song('Three', 3), song('One', 1)]
    expect(names(mergeAlbumTracks(have, missing))).toEqual(['One', 'Two', 'Three', 'Encore'])
})

test('tracks with no number go last on their disc, by name', () => {
    const have = [song('Zed', 0, 1, 'a'), song('Amp', 0, 1, 'b')]
    expect(names(mergeAlbumTracks(have, [song('One', 1)]))).toEqual(['One', 'Amp', 'Zed'])
})

test('a track key is the song id, else disc, number and name', () => {
    expect(trackKey(song('One', 1, 1, 'a'))).toBe('a')
    expect(trackKey(song('One', 1, 2))).toBe('missing:2:1:One')
})

test('a song search for an album leaves out edition words and a trailing year', () => {
    expect(songSearchText('OK Computer (Deluxe Edition) 2009', 'Radiohead')).toBe('OK Computer Radiohead')
    expect(songSearchText('Live [Remastered]', 'Band')).toBe('Live Band')
    expect(songSearchText('(Untitled)', 'Band')).toBe('(Untitled) Band')
})

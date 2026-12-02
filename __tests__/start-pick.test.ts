import { pickStartSong } from '../app/lib/start-pick'

const songs = ['a', 'b', 'c', 'd'].map(uuid => ({ uuid }))

describe('pickStartSong', () => {
    it('starts at the first song with shuffle off', () => {
        expect(pickStartSong(songs, { shuffle: false, savedIds: null, random: () => 0.99 })).toEqual({ song: { uuid: 'a' } })
    })

    it('starts on the song the random number lands on with shuffle on', () => {
        expect(pickStartSong(songs, { shuffle: true, savedIds: null, random: () => 0 })).toEqual({ song: { uuid: 'a' } })
        expect(pickStartSong(songs, { shuffle: true, savedIds: null, random: () => 0.5 })).toEqual({ song: { uuid: 'c' } })
        expect(pickStartSong(songs, { shuffle: true, savedIds: null, random: () => 0.9999 })).toEqual({ song: { uuid: 'd' } })
    })

    it('reaches every song over many picks with shuffle on', () => {
        const seen = new Set<string>()
        for (let i = 0; i < 4; i++) {
            const pick = pickStartSong(songs, { shuffle: true, savedIds: null, random: () => i / 4 })
            if (pick && 'song' in pick) seen.add(pick.song.uuid)
        }
        expect([...seen].sort()).toEqual(['a', 'b', 'c', 'd'])
    })

    it('offline, starts only on a saved song', () => {
        const saved = new Set(['c'])
        expect(pickStartSong(songs, { shuffle: true, savedIds: saved, random: () => 0 })).toEqual({ song: { uuid: 'c' } })
        expect(pickStartSong(songs, { shuffle: false, savedIds: new Set(['b', 'd']), random: () => 0 })).toEqual({ song: { uuid: 'b' } })
    })

    it('offline with nothing saved, says so instead of starting', () => {
        expect(pickStartSong(songs, { shuffle: true, savedIds: new Set(), random: () => 0 })).toEqual({ nothingSaved: true })
    })

    it('with the saved set unknown, any song may start', () => {
        expect(pickStartSong(songs, { shuffle: true, savedIds: null, random: () => 0.75 })).toEqual({ song: { uuid: 'd' } })
    })

    it('has nothing to start for an empty collection', () => {
        expect(pickStartSong([], { shuffle: true, savedIds: null })).toBeNull()
    })
})

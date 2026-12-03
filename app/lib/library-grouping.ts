import { routes } from './routes'
// Sorting and grouping of the library for each view, as pure functions. One
// locale collator does every comparison; building it once is much cheaper than
// calling localeCompare (which makes a collator per call) across a long list.
import type { LibrarySong } from './data'

export const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ#'.split('')

export interface LibraryAlbum {
    /** The server's album id; the old tag key for a list stored before albums existed. */
    id: string
    name: string
    artistName: string
    artworkUrl100: string | undefined
    songs: LibrarySong[]
    /** Keys older links and saved queue sources used for this album (iTunes ID, name::artist). */
    legacyKeys: string[]
}

export const UNKNOWN_ALBUM_ID = 'unknown'

const collator = new Intl.Collator(undefined)
// Trimmed, to agree with letterKey: a title with leading spaces sorts by its first letter.
const compare = (a: string, b: string) => collator.compare(a.trim(), b.trim())

export function letterKey(str: string): string {
    const first = str?.trim()[0]?.toUpperCase() ?? '#'
    return /[A-Z]/.test(first) ? first : '#'
}

// '#' sorts after every letter.
function byLetterThen(ka: string, kb: string): number {
    if (ka === '#' && kb !== '#') return 1
    if (kb === '#' && ka !== '#') return -1
    return 0
}

/** Songs (by title) or artists (by artist, then title) grouped under their first letter. */
export function groupSongsByLetter(songs: LibrarySong[], mode: 'songs' | 'artists'): Map<string, LibrarySong[]> {
    const nameOf = (s: LibrarySong) => mode === 'songs' ? s.properties!.trackName : s.properties!.artistName
    const sorted = songs.filter(s => s.properties).sort((a, b) => {
        const pa = a.properties!, pb = b.properties!
        const k = byLetterThen(letterKey(nameOf(a)), letterKey(nameOf(b)))
        if (k) return k
        if (mode === 'songs') return compare(pa.trackName, pb.trackName)
        return compare(pa.artistName, pb.artistName) || compare(pa.trackName, pb.trackName)
    })
    const map = new Map<string, LibrarySong[]>()
    for (const song of sorted) {
        const key = letterKey(nameOf(song))
        if (!map.has(key)) map.set(key, [])
        map.get(key)!.push(song)
    }
    return map
}

/** Songs grouped by full genre name, genre then title; 'Unknown' last. */
export function groupSongsByGenre(songs: LibrarySong[]): Map<string, LibrarySong[]> {
    const genreOf = (s: LibrarySong) => s.properties?.primaryGenreName?.trim() || 'Unknown'
    const sorted = songs.filter(s => s.properties).sort((a, b) => {
        const ga = genreOf(a), gb = genreOf(b)
        if (ga === 'Unknown' && gb !== 'Unknown') return 1
        if (gb === 'Unknown' && ga !== 'Unknown') return -1
        return compare(ga, gb) || compare(a.properties!.trackName, b.properties!.trackName)
    })
    const map = new Map<string, LibrarySong[]>()
    for (const song of sorted) {
        const genre = genreOf(song)
        if (!map.has(genre)) map.set(genre, [])
        map.get(genre)!.push(song)
    }
    return map
}

/** What the player is playing from when it plays an album. */
export function albumContext(album: Pick<LibraryAlbum, 'id' | 'name'>) {
    return { label: album.name, href: `${routes.library}?view=albums&album=${album.id}`, id: `album:${album.id}` }
}

// The key albums had before the server assigned them: iTunes ID, else name::artist.
function legacyKey(p: NonNullable<LibrarySong['properties']>): string {
    const artist = p.collectionArtistName || p.artistName || ''
    return p.collectionId || `${p.collectionName ?? ''}::${artist}`
}

// Disc first; within a disc by track, then the tracks with no number by title.
function trackOrder(a: LibrarySong, b: LibrarySong): number {
    const pa = a.properties, pb = b.properties
    const disc = (pa?.discNumber || 1) - (pb?.discNumber || 1)
    if (disc) return disc
    const ta = pa?.trackNumber || 0, tb = pb?.trackNumber || 0
    if (!ta !== !tb) return ta ? -1 : 1
    if (!ta) return compare(pa?.trackName ?? '', pb?.trackName ?? '')
    return ta - tb
}

export interface DiscHeading {
    /** "Disc 2", or null for an album with one disc. */
    disc: string | null
    /** "6 of 12 tracks" when the tags give a larger total than we hold, else "6 tracks". */
    count: string
}

type TrackTags = { trackNumber?: number; discNumber?: number; trackCount?: number; discCount?: number }

/**
 * An album pop-up's row numbers and disc headings, for songs already in disc and
 * track order. A heading sits above the first song of each disc. A song with no
 * track number gets '', which keeps its place in the column.
 */
export function albumSections(songs: { uuid: string; properties?: TrackTags | null }[]) {
    const numbers = new Map<string, string>()
    const discs = new Map<number, { first: string; held: number; total: number }>()
    let multiDisc = false
    for (const { uuid, properties: p } of songs) {
        numbers.set(uuid, p?.trackNumber ? `${p.trackNumber}` : '')
        const n = p?.discNumber || 1
        if (n > 1 || (p?.discCount ?? 0) > 1) multiDisc = true
        const disc = discs.get(n) ?? { first: uuid, held: 0, total: 0 }
        disc.held++
        disc.total = Math.max(disc.total, p?.trackCount || 0)
        discs.set(n, disc)
    }
    const headings = new Map<string, DiscHeading>([...discs].map(([n, { first, held, total }]) => [first, {
        disc: multiDisc ? `Disc ${n}` : null,
        count: total > held ? `${held} of ${total} tracks` : `${held} track${held === 1 ? '' : 's'}`,
    }]))
    return { numbers, headings }
}

/**
 * Albums by name under their first letter; tracks in disc and track order.
 * Songs group by the server's album_id. A song with album_id null has no album
 * name and joins the one "Unknown album". A list stored on the device before
 * the server had albums (no album_id field at all) groups by the old tag key
 * until the next online load replaces it.
 */
export function groupAlbumsByLetter(songs: LibrarySong[]): Map<string, LibraryAlbum[]> {
    const albumMap = new Map<string, LibraryAlbum>()
    for (const song of songs) {
        const p = song.properties
        if (!p) continue
        const serverAlbum = song.album_id !== undefined
        const key = serverAlbum ? (song.album_id ?? UNKNOWN_ALBUM_ID) : legacyKey(p)
        let album = albumMap.get(key)
        if (!album) {
            const summary = song.album
            album = {
                id: key,
                name: serverAlbum
                    ? (summary?.name ?? 'Unknown album')
                    : p.collectionName,
                artistName: serverAlbum
                    ? (summary?.artist ?? '')
                    : (p.collectionArtistName || p.artistName || ''),
                artworkUrl100: p.artworkUrl100,
                songs: [],
                legacyKeys: [],
            }
            albumMap.set(key, album)
        }
        album.songs.push(song)
        const old = legacyKey(p)
        if (old !== key && !album.legacyKeys.includes(old)) album.legacyKeys.push(old)
    }
    for (const album of albumMap.values()) {
        album.songs.sort(trackOrder)
        album.artworkUrl100 = album.songs[0]?.properties?.artworkUrl100
    }
    const albums = [...albumMap.values()].sort((a, b) =>
        byLetterThen(letterKey(a.name), letterKey(b.name)) || compare(a.name, b.name))
    const grouped = new Map<string, LibraryAlbum[]>()
    for (const album of albums) {
        const key = letterKey(album.name)
        if (!grouped.has(key)) grouped.set(key, [])
        grouped.get(key)!.push(album)
    }
    return grouped
}

/** True when the key (an album id, or an old link's iTunes ID or name::artist) names this album. */
export function albumMatchesKey(album: LibraryAlbum, key: string | null | undefined): boolean {
    if (!key) return false
    return album.id === key || album.legacyKeys.includes(key)
}

/** The album a link's ?album= key names, old keys included; null if none. */
export function resolveAlbumKey(albums: LibraryAlbum[], key: string | null | undefined): LibraryAlbum | null {
    if (!key) return null
    return albums.find(a => a.id === key) ?? albums.find(a => albumMatchesKey(a, key)) ?? null
}

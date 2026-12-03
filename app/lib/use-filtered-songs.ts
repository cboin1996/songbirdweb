import { useMemo } from 'react'

interface Searchable {
    properties?: { trackName: string; artistName: string; collectionName?: string } | null
    album?: { name: string } | null
}

export function filterSongs<T extends Searchable>(
    songs: T[],
    query: string,
): T[] {
    const q = query.trim().toLowerCase()
    if (!q) return songs
    return songs.filter(s => {
        const p = s.properties
        if (!p) return false
        // The server's album name is the one the albums tab shows; the tag stands in without it.
        const album = s.album?.name ?? p.collectionName ?? ''
        return [p.trackName, p.artistName, album].some(field => field.toLowerCase().includes(q))
    })
}

export function useFilteredSongs<T extends Searchable>(
    songs: T[],
    query: string,
): T[] {
    return useMemo(() => filterSongs(songs, query), [songs, query])
}

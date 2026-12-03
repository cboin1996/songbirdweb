import type { DownloadedSong } from './data'

/** A row's identity in an album's track list: its song, else the missing track. */
export function trackKey(s: DownloadedSong): string {
    const p = s.properties
    return s.songId ?? `missing:${p.discNumber || 1}:${p.trackNumber || 0}:${p.trackName}`
}

/** Songs on songbird and missing tracks as one list: disc, then track, unnumbered last by name. */
export function mergeAlbumTracks(have: DownloadedSong[], missing: DownloadedSong[]): DownloadedSong[] {
    const disc = (s: DownloadedSong) => s.properties.discNumber || 1
    const track = (s: DownloadedSong) => s.properties.trackNumber || Number.MAX_SAFE_INTEGER
    return [...have, ...missing].sort((a, b) =>
        disc(a) - disc(b) || track(a) - track(b) || a.properties.trackName.localeCompare(b.properties.trackName))
}

/** "Show more" on search results: each tap asks for 10 more. */
export const SHOW_MORE_STEP = 10
/** iTunes has no offset, only a larger limit, up to 200. */
export const ITUNES_MAX = 200
/** The server's song and album searches take the same cap. */
export const SERVER_MAX = 200

export function nextLimit(limit: number, max: number): number {
    return Math.min(limit + SHOW_MORE_STEP, max)
}

/** A full page came back, so there may be more, unless the cap is reached. */
export function canShowMore(count: number, limit: number, max: number): boolean {
    return count > 0 && count >= limit && limit < max
}

/**
 * iTunes drops a few rows it can't use from a page, so a page a little short of
 * the limit may still have more: offer more while the last step added rows.
 */
export function canShowMoreItunes(count: number, limit: number, max: number): boolean {
    return limit < max && count > limit - SHOW_MORE_STEP
}

export interface AlbumCounts {
    track_count: number | null
    in_library_count: number
    song_count: number
}

/** "in library X of Y" when the album's track count is known, else "N songs". */
export function albumCountLabel(a: AlbumCounts): string {
    if (a.track_count) return `in library ${a.in_library_count} of ${a.track_count}`
    return `${a.song_count} ${a.song_count === 1 ? 'song' : 'songs'}`
}

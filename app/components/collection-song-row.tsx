'use client'
import { useRef } from 'react'
import type { Properties } from '../lib/data'
import { usePlayerActions, usePlayerSelector } from './player'
import { isCurrentSelector, type PlayContext } from '../lib/player-store'
import { useToast } from './toast'
import Song from './song'

export interface CollectionSong {
    uuid: string
    properties: Properties | null
    artwork_cached?: boolean
    artwork_updated_at?: number | null
    owner_id?: string | null
    parent_song_id?: string | null
    root_song_id?: string | null
}

/** A pop-up row's height: a queue row, with room for its border. */
export const COLLECTION_ROW_H = 56

export type CollectionSource = PlayContext

/**
 * A song row in an album or playlist pop-up: drawn like a queue row, played the
 * library's way. Tap plays it now (next in the queue, then skip) without
 * touching the rest of the queue; tapping the playing song pauses or resumes;
 * offline, a song not saved on this device is dimmed and says so.
 */
export default function CollectionSongRow({
    song, source, trackLabel, inLibrary, cached, online, playlists, onPlaylistAdd, onCacheChange, onRemove,
}: {
    song: CollectionSong
    source: CollectionSource
    /** The track number, in an album pop-up. */
    trackLabel?: string
    inLibrary: boolean
    cached: boolean
    online: boolean
    playlists?: { id: string; name: string }[]
    onPlaylistAdd?: () => void
    onCacheChange?: (songId: string, cached: boolean) => void
    onRemove?: () => void
}) {
    const { playNow } = usePlayerActions()
    const { showToast } = useToast()
    const isCurrent = usePlayerSelector(isCurrentSelector(song.uuid))
    // Song is memoised without its handler; read the latest values at tap time.
    const latest = useRef({ song, source, cached, online })
    latest.current = { song, source, cached, online }
    const onClick = useRef(() => {
        const { song, source, cached, online } = latest.current
        if (!song.properties) return
        if (!online && !cached) { showToast('not saved offline'); return }
        playNow({
            uuid: song.uuid, properties: song.properties,
            artwork_cached: song.artwork_cached, artwork_updated_at: song.artwork_updated_at,
            source,
        })
    }).current

    if (!song.properties) return null
    return (
        <Song
            song={{ songId: song.uuid, properties: song.properties, artworkCached: song.artwork_cached, artworkUpdatedAt: song.artwork_updated_at ?? undefined, parentSongId: song.parent_song_id ?? undefined, rootSongId: song.root_song_id ?? undefined }}
            selected={isCurrent}
            onClick={onClick}
            inLibrary={inLibrary}
            cachedOffline={cached}
            unsavedOffline={!online && !cached}
            onCacheChange={onCacheChange}
            onRemove={onRemove}
            compact
            queueStyle
            rank={trackLabel}
            isPrivate={!!song.owner_id || !!song.parent_song_id}
            playlists={playlists}
            onPlaylistAdd={onPlaylistAdd}
        />
    )
}

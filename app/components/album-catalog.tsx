'use client'
import { useMemo } from 'react'
import Link from 'next/link'
import { FaPlay } from 'react-icons/fa'
import { useStartSong } from './use-start-song'
import { usePlayer } from './player'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { addAlbumToLibrary, fetchAlbum, fetchMissingTracks, toPlayableSong, type CatalogSong, type DownloadedSong } from '../lib/data'
import { mergeAlbumTracks, songSearchText } from '../lib/album-tracks'
import { albumCountLabel } from '../lib/show-more'
import { queryKeys } from '../lib/query-keys'
import { routes } from '../lib/routes'
import { useToast } from './toast'
import { SongRowsSkeleton } from './skeletons'
import QueryError from './query-error'
import SongsSelector from './songs'

function asDownloaded(s: CatalogSong): DownloadedSong {
    return {
        songId: s.uuid,
        properties: s.properties!,
        owner_id: s.owner_id,
        source: s.source,
        artworkCached: s.artwork_cached,
        artworkUpdatedAt: s.artwork_updated_at,
    }
}

/**
 * An album's page, however it was reached: its tracks in order, missing ones
 * with the per-song download. Missing tracks come from the album's iTunes album;
 * with no iTunes ID, only from one with exactly its name and artist (`itunesId`
 * says which when several have them).
 */
export default function AlbumCatalog({ albumId, itunesId }: { albumId: string; itunesId?: string }) {
    const queryClient = useQueryClient()
    const { showToast } = useToast()
    const { play } = usePlayer()
    const startSong = useStartSong()
    const key = ['album-catalog', albumId]

    const { data, error, refetch, isLoading } = useQuery({
        queryKey: key,
        queryFn: () => fetchAlbum(albumId),
        retry: false,
    })

    const add = useMutation({
        mutationFn: () => addAlbumToLibrary(albumId),
        onSuccess: added => {
            showToast(added === 1 ? 'added 1 song to your library' : `added ${added} songs to your library`)
            queryClient.invalidateQueries({ queryKey: key })
            queryClient.invalidateQueries({ queryKey: queryKeys.library })
            queryClient.invalidateQueries({ queryKey: queryKeys.librarySongs })
            queryClient.invalidateQueries({ queryKey: ['album-server-search'] })
        },
    })

    const missingQuery = useQuery({
        queryKey: ['album-missing', albumId, itunesId ?? ''],
        queryFn: () => fetchMissingTracks(albumId, itunesId),
        enabled: !!data,
        retry: false,
    })
    const found = missingQuery.data
    const itunesFailed = missingQuery.isError || !!found?.error
    const match = found?.match
    // The lookup refreshes the album's own track count; a name match's count
    // shows here only.
    const album = found?.album ?? data?.album

    const songs = useMemo(() => (data?.songs ?? []).filter(s => s.properties), [data])
    const notMine = songs.filter(s => !s.in_library).length
    const source = useMemo(() => ({
        label: data?.album.name ?? 'Album',
        href: `${routes.downloadAlbum}?album=${encodeURIComponent(albumId)}`,
        id: `catalog:${albumId}`,
    }), [data, albumId])
    const tracks = useMemo(
        () => mergeAlbumTracks(songs.map(asDownloaded), (found?.missing ?? []).map(properties => ({ properties }))),
        [songs, found],
    )

    if (isLoading) return <SongRowsSkeleton testId="download-skeleton" />
    if (error) return <div className="p-4"><QueryError error={error} retry={refetch} context="album" /></div>
    if (!data || !album) return <p className="p-4 text-gray-400 text-sm">album not found</p>

    const songSearch = `${routes.downloadSong}?${new URLSearchParams({ query: songSearchText(data.album.name, data.album.artist), mode: 'song', limit: '10' })}`

    /** The songs the album has here, as a new queue; missing tracks are skipped. */
    function playAll() {
        const queue = tracks.filter(s => s.songId).map(s => toPlayableSong(s, source))
        const first = startSong(queue)
        if (first) play(first, queue, source)
    }

    return (
        <section data-testid="album-catalog" className="px-2 py-3">
            <div className="flex items-end justify-between gap-3 pb-1">
                <div className="min-w-0">
                    <h2 className="text-lg font-medium truncate">{data.album.name}</h2>
                    <p className="text-sky-500 font-medium truncate">{data.album.artist}</p>
                    <p className="text-sm text-gray-500" data-testid="album-count">
                        {albumCountLabel(match ? { ...album, track_count: Math.max(match.track_count ?? 0, tracks.length) } : album)}
                    </p>
                </div>
                <div className="shrink-0 flex items-center gap-2">
                {songs.length > 0 && (
                    <button
                        type="button"
                        data-testid="album-play-all"
                        onClick={playAll}
                        className="flex items-center gap-1.5 px-3 py-1.5 bg-sky-500 hover:bg-sky-400 text-white rounded-lg text-sm transition-colors touch-manipulation"
                    >
                        <FaPlay size={9} />
                        play all
                    </button>
                )}
                {notMine > 0 && (
                    <button
                        type="button"
                        data-testid="album-add-to-library"
                        onClick={() => add.mutate()}
                        disabled={add.isPending}
                        className="px-3 py-1.5 rounded-lg text-sm border border-gray-200 dark:border-gray-700 hover:border-sky-500 hover:text-sky-500 disabled:opacity-40"
                    >
                        {add.isPending ? 'adding…' : 'add to library'}
                    </button>
                )}
                </div>
            </div>
            <p data-testid="album-match" className="text-xs text-gray-400 pb-1">
                {missingQuery.isLoading ? (
                    'checking iTunes for missing tracks…'
                ) : itunesFailed ? (
                    "couldn't check iTunes"
                ) : match ? (
                    `${found?.missing?.length ? `${found.missing.length} missing` : 'no missing tracks'} · iTunes: “${match.name}”`
                ) : (
                    <>
                        {'no matching iTunes album. '}
                        <Link href={songSearch} className="text-sky-500 hover:text-sky-400">search songs instead →</Link>
                    </>
                )}
            </p>
            <SongsSelector songs={tracks} label="Tracks" trackList source={source} />
        </section>
    )
}

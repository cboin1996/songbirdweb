'use client'
import { useCallback, useMemo } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { addAlbumToLibrary, fetchAlbum, fetchMissingTracks, toPlayableSong, type CatalogSong, type DownloadedSong } from '../lib/data'
import { albumCountLabel } from '../lib/show-more'
import { queryKeys } from '../lib/query-keys'
import { routes } from '../lib/routes'
import { useIsDesktop } from '../lib/use-is-desktop'
import { usePlayer } from './player'
import { useToast } from './toast'
import { SongRowsSkeleton } from './skeletons'
import QueryError from './query-error'
import Song from './song'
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
 * An album opened from album search: the catalog list (your songs on it, then
 * public ones you don't have) and "add to library" for the ones you don't.
 */
export default function AlbumCatalog({ albumId }: { albumId: string }) {
    const isDesktop = useIsDesktop()
    const queryClient = useQueryClient()
    const { playNow, current } = usePlayer()
    const { showToast } = useToast()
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

    const hasProvider = !!data?.album.provider
    const missingQuery = useQuery({
        queryKey: ['album-missing', albumId],
        queryFn: () => fetchMissingTracks(albumId),
        enabled: hasProvider,
        retry: false,
    })
    const missingTracks = useMemo(
        () => (missingQuery.data?.missing ?? []).map(properties => ({ properties })),
        [missingQuery.data],
    )
    const itunesFailed = missingQuery.isError || !!missingQuery.data?.error
    // The lookup refreshes the album's track count from iTunes.
    const album = missingQuery.data?.album ?? data?.album

    const songs = useMemo(() => (data?.songs ?? []).filter(s => s.properties), [data])
    const missing = songs.filter(s => !s.in_library).length
    const source = useMemo(() => ({
        label: data?.album.name ?? 'Album',
        href: `${routes.downloadAlbum}?album=${encodeURIComponent(albumId)}`,
        id: `catalog:${albumId}`,
    }), [data, albumId])
    const play = useCallback((s: CatalogSong) => playNow(toPlayableSong(asDownloaded(s), source)), [playNow, source])

    if (isLoading) return <SongRowsSkeleton testId="download-skeleton" />
    if (error) return <div className="p-4"><QueryError error={error} retry={refetch} context="album" /></div>
    if (!data) return <p className="p-4 text-gray-400 text-sm">album not found</p>

    return (
        <section data-testid="album-catalog" className="px-2 py-3">
            <div className="flex items-end justify-between gap-3 pb-3">
                <div className="min-w-0">
                    <h2 className="text-lg font-medium truncate">{data.album.name}</h2>
                    <p className="text-sky-500 font-medium truncate">{data.album.artist}</p>
                    <p className="text-sm text-gray-500" data-testid="album-count">{albumCountLabel(album ?? data.album)}</p>
                </div>
                {missing > 0 && (
                    <button
                        type="button"
                        data-testid="album-add-to-library"
                        onClick={() => add.mutate()}
                        disabled={add.isPending}
                        className="shrink-0 px-3 py-1.5 rounded-lg text-sm bg-sky-500 text-white disabled:opacity-40 hover:bg-sky-600"
                    >
                        {add.isPending ? 'adding…' : 'add to library'}
                    </button>
                )}
            </div>
            <div className={isDesktop ? 'grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-6' : 'flex flex-col'}>
                {songs.map(s => (
                    <Song
                        key={s.uuid}
                        song={asDownloaded(s)}
                        selected={current?.uuid === s.uuid}
                        onClick={() => play(s)}
                        inLibrary={s.in_library}
                        isPrivate={!!s.owner_id}
                        showSource={true}
                        compact={!isDesktop}
                    />
                ))}
            </div>
            {hasProvider && (
                <div data-testid="album-missing" className="pt-4">
                    {missingQuery.isLoading ? (
                        <p className="text-gray-400 text-sm">checking iTunes for missing tracks…</p>
                    ) : itunesFailed ? (
                        <p className="text-gray-400 text-sm">{"couldn't check iTunes"}</p>
                    ) : missingTracks.length > 0 ? (
                        <SongsSelector songs={missingTracks} label="Missing from Songbird" />
                    ) : (
                        <p className="text-gray-400 text-sm">no missing tracks</p>
                    )}
                </div>
            )}
        </section>
    )
}

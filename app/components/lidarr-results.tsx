'use client'
import Link from 'next/link'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createLidarrRequest, searchLidarr, FetchError, type LidarrAlbum } from '../lib/data'
import { errorText, searchErrorText, statusLabel } from '../lib/lidarr'
import { queryKeys } from '../lib/query-keys'
import { routes } from '../lib/routes'
import { SongRowsSkeleton } from './skeletons'
import LidarrCover from './lidarr-cover'
import { StatusPill } from './lidarr-request-card'
import { buttonClass } from './button'

/** Lidarr's albums for a search, each with a Request button. */
export default function LidarrResults({ query }: { query: string }) {
    const { data: albums, error, isLoading, refetch } = useQuery({
        queryKey: ['lidarr-search', query],
        queryFn: () => searchLidarr(query),
        retry: false,
        staleTime: 60_000,
    })
    if (isLoading) return <SongRowsSkeleton testId="lidarr-skeleton" />
    if (error) {
        const status = error instanceof FetchError ? error.status ?? 0 : 0
        return (
            <div className="p-2" data-testid="lidarr-search-error">
                <p className="text-sm text-red-500">{searchErrorText(status)}</p>
                <button type="button" className={`${buttonClass()} mt-2`} onClick={() => refetch()}>try again</button>
            </div>
        )
    }
    if (!albums?.length) return <p className="text-gray-400 text-sm p-2">no albums found</p>
    return (
        <ul data-testid="lidarr-results" className="grid grid-cols-1 lg:grid-cols-2 2xl:grid-cols-3 gap-2 py-2">
            {albums.map(a => <ResultRow key={a.foreign_album_id} album={a} query={query} />)}
        </ul>
    )
}

function ResultRow({ album, query }: { album: LidarrAlbum; query: string }) {
    const queryClient = useQueryClient()
    const [error, setError] = useState('')
    const request = useMutation({
        mutationFn: () => createLidarrRequest(album.foreign_album_id),
        onSuccess: req => {
            setError('')
            if (!req) return
            queryClient.setQueryData<LidarrAlbum[]>(['lidarr-search', query], old =>
                old?.map(a => a.foreign_album_id === album.foreign_album_id ? { ...a, request: { id: req.id, status: req.status } } : a))
            queryClient.invalidateQueries({ queryKey: queryKeys.lidarrRequests })
        },
        onError: e => setError(errorText(e instanceof FetchError ? e.status ?? 0 : 0)),
    })
    const meta = [album.year, album.album_type, album.track_count != null && `${album.track_count} tracks`].filter(Boolean).join(' · ')
    return (
        <li data-testid="lidarr-result" data-album={album.foreign_album_id} className="flex items-center gap-3 rounded-md p-2 hover:bg-gray-100 dark:hover:bg-gray-900">
            <LidarrCover url={album.cover_url} />
            <div className="flex flex-col min-w-0 flex-1">
                <span className="font-medium truncate">{album.title}</span>
                <span className="font-medium text-sky-500 truncate">{album.artist}</span>
                <span className="text-sm text-gray-500 truncate">{meta}</span>
                {album.in_songbird && (
                    <span className="text-xs text-emerald-600 dark:text-emerald-400" data-testid="lidarr-in-songbird">
                        {`${album.in_songbird.songs} ${album.in_songbird.songs === 1 ? 'song' : 'songs'} on songbird`}
                    </span>
                )}
                {error && <span className="text-xs text-red-500" data-testid="lidarr-request-error">{error}</span>}
            </div>
            {album.request ? (
                <Link href={`${routes.downloadRequest}?open=${album.request.id}`} className="shrink-0" aria-label={`request ${statusLabel(album.request.status)}`}>
                    <StatusPill status={album.request.status} />
                </Link>
            ) : (
                <button
                    type="button"
                    data-testid="lidarr-request"
                    disabled={request.isPending}
                    onClick={() => request.mutate()}
                    className={`${buttonClass('primary')} shrink-0`}
                >
                    {request.isPending ? 'requesting…' : 'request'}
                </button>
            )}
        </li>
    )
}

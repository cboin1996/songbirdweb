'use client'
import { useRouter, useSearchParams } from "next/navigation"
import { useQuery, keepPreviousData } from "@tanstack/react-query"
import { fetchAlbumFromItunes } from "../../../lib/data"
import Albums from "@/app/components/albums"
import AlbumCatalog from "@/app/components/album-catalog"
import { ShowMore } from "@/app/components/server-albums"
import { SongRowsSkeleton } from "../../../components/skeletons"
import QueryError from "../../../components/query-error"
import { ITUNES_MAX, SHOW_MORE_STEP, canShowMoreItunes, nextLimit } from "../../../lib/show-more"
import { routes } from "../../../lib/routes"

export default function Page() {
    const searchParams = useSearchParams()
    const router = useRouter()
    const query = searchParams.get('query') || ''
    const albumId = searchParams.get('album') || ''
    const limit = Math.min(Number(searchParams.get('limit')) || SHOW_MORE_STEP, ITUNES_MAX)

    const { data: albums, error, refetch, isLoading, isFetching } = useQuery({
        queryKey: ['album-search', query, limit],
        queryFn: () => fetchAlbumFromItunes(query, false, limit),
        enabled: query !== '' && !albumId,
        placeholderData: keepPreviousData,
        retry: false,
    })

    const itunesId = searchParams.get('itunes') || undefined
    if (albumId) return <main><AlbumCatalog key={`${albumId}:${itunesId}`} albumId={albumId} itunesId={itunesId} /></main>
    if (!query) return null
    if (isLoading) return <main><SongRowsSkeleton testId="download-skeleton" /></main>
    if (error) return <main className="p-4"><QueryError error={error} retry={refetch} context="search results" /></main>

    function showMore() {
        const params = new URLSearchParams(searchParams)
        params.set('limit', String(nextLimit(limit, ITUNES_MAX)))
        router.replace(`${routes.downloadAlbum}?${params.toString()}`, { scroll: false })
    }

    return (
        <main className="px-2" data-testid="itunes-results">
            <p className="text-gray-400 text-sm pt-2">iTunes</p>
            <Albums albums={albums ?? []} />
            {canShowMoreItunes(albums?.length ?? 0, limit, ITUNES_MAX) && <ShowMore loading={isFetching} onClick={showMore} />}
        </main>
    )
}

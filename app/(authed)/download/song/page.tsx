'use client'
import { useRouter, useSearchParams } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { fetchPropertiesFromItunes } from "../../../lib/data"
import SongsSelector from "../../../components/songs"
import { ShowMore } from "../../../components/server-albums"
import { SongRowsSkeleton } from "../../../components/skeletons"
import QueryError from "../../../components/query-error"
import { ITUNES_MAX, canShowMoreItunes, nextLimit } from "../../../lib/show-more"
import { routes } from "../../../lib/routes"

export default function Page() {
    const searchParams = useSearchParams()
    const router = useRouter()
    const query = searchParams.get('query') || ''
    const lookup = searchParams.get('lookup') === 'true'
    const limit = Math.min(Number(searchParams.get('limit')) || 10, ITUNES_MAX)

    const { data: songs, error, refetch, isLoading, isFetching } = useQuery({
        queryKey: ['itunes-search', query, lookup, limit],
        queryFn: () => fetchPropertiesFromItunes(query, lookup, limit),
        enabled: query !== '',
        // Keep the shown rows only while "show more" grows the same search.
        placeholderData: (previous, previousQuery) =>
            previousQuery?.queryKey[1] === query && previousQuery.queryKey[2] === lookup ? previous : undefined,
        retry: false,
    })

    if (!query) return null
    if (isLoading) return <main><SongRowsSkeleton testId="download-skeleton" /></main>
    if (error) return <main className="p-4"><QueryError error={error} retry={refetch} context="search results" /></main>
    if (!songs || songs.length === 0) return <main className="p-4"><p className="text-gray-400 text-sm">no iTunes matches</p></main>

    function showMore() {
        const params = new URLSearchParams(searchParams)
        params.set('limit', String(nextLimit(limit, ITUNES_MAX)))
        router.replace(`${routes.downloadSong}?${params.toString()}`, { scroll: false })
    }

    return (
        <main data-testid="itunes-results">
            <SongsSelector key={`${lookup}:${query}`} songs={songs} label="iTunes" />
            {/* An album's track lookup already asks for every track. */}
            {!lookup && canShowMoreItunes(songs.length, limit, ITUNES_MAX) && (
                <div className="px-2 pb-3"><ShowMore loading={isFetching} onClick={showMore} /></div>
            )}
        </main>
    )
}

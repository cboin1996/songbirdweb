'use client'
import { useSearchParams } from "next/navigation"
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { fetchLidarrRequests } from "../../../lib/data"
import { isOpen } from "../../../lib/lidarr"
import { queryKeys } from "../../../lib/query-keys"
import { useUser } from "../../../lib/user-context"
import LidarrResults from "../../../components/lidarr-results"
import LidarrRequestCard from "../../../components/lidarr-request-card"
import { SongRowsSkeleton } from "../../../components/skeletons"
import QueryError from "../../../components/query-error"

const POLL_MS = 5_000

export default function Page() {
    const searchParams = useSearchParams()
    const query = searchParams.get('query') || ''
    if (query) return <main className="px-2"><LidarrResults query={query} /></main>
    return <main className="px-2"><Requests openId={searchParams.get('open')} /></main>
}

function Requests({ openId }: { openId: string | null }) {
    const { isAdmin } = useUser()
    const [scope, setScope] = useState<'mine' | 'all'>('mine')
    const { data: requests, error, isLoading, refetch } = useQuery({
        queryKey: [...queryKeys.lidarrRequests, scope],
        queryFn: () => fetchLidarrRequests(scope),
        // Something is still moving: keep the list current.
        refetchInterval: q => (q.state.data?.some(r => isOpen(r.status)) ? POLL_MS : false),
    })
    return (
        <section data-testid="lidarr-requests" className="py-2 flex flex-col gap-2">
            <div className="flex items-center gap-2">
                <p className="text-gray-400 text-sm flex-1">{scope === 'all' ? 'all requests' : 'your requests'}</p>
                {isAdmin && (
                    <div className="flex gap-1 text-sm" role="tablist">
                        {(['mine', 'all'] as const).map(s => (
                            <button
                                key={s}
                                type="button"
                                role="tab"
                                aria-selected={scope === s}
                                data-testid={`lidarr-scope-${s}`}
                                onClick={() => setScope(s)}
                                className={`px-3 py-1 rounded-full transition-colors ${scope === s ? 'bg-sky-500 text-white' : 'text-gray-400 hover:text-sky-500'}`}
                            >
                                {s}
                            </button>
                        ))}
                    </div>
                )}
            </div>
            {isLoading ? <SongRowsSkeleton testId="lidarr-requests-skeleton" /> :
                error ? <QueryError error={error} retry={refetch} context="requests" /> :
                !requests?.length ? (
                    <p className="text-gray-400 text-sm" data-testid="lidarr-no-requests">
                        no requests yet: search for an album above and request it
                    </p>
                ) : (
                    <ul className="flex flex-col gap-2">
                        {requests.map(r => (
                            <LidarrRequestCard key={r.id} request={r} defaultOpen={r.id === openId} showRequester={scope === 'all'} />
                        ))}
                    </ul>
                )}
        </section>
    )
}
